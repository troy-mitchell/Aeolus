// Daemon-owned inactivity checks for architect steps and delegated jobs.
// The dispatcher arms jobs at launch, reports progress and calls
// tick after reconciling every running attempt. Inspections run outside
// transactions and apply at most one decision to the claim that asked.
import {
  activityLabel,
  displayTool,
  emptyActivity,
  type AttemptActivity,
} from "../../contracts/activity.ts";
import { retireWait, waitSource } from "./wait.ts";
import { Directions } from "./direction.ts";
import { createHash } from "node:crypto";
import { id } from "../../core/config.ts";
import type { Run, Store } from "../../core/db.ts";
import {
  architectNotice,
  linkReview,
  publish,
  withdraw,
  type Notice,
} from "../../core/inbox.ts";
import { record } from "../sessions/work.ts";
import {
  architectIdle,
  defaults,
  minute,
  type Decision,
  type Policy,
} from "../../contracts/supervision.ts";
import {
  abandon,
  answered,
  arm,
  claim,
  current,
  decide,
  due,
  quietStep,
  resumeLegacy,
  progress,
  unavailable,
  type Supervision,
} from "./schedule.ts";

type ArchitectAttempt = {
  started: number;
  id: string;
  generation?: string;
  run: string;
  architectIdleMs?: number;
  activity?: AttemptActivity;
};

export type InspectionRequest = {
  child: Run;
  parent: Run;
  supervision: Supervision;
  signal: AbortSignal;
  processes?: {
    worker: boolean;
    group: boolean;
    searchScope?: "virtual-filesystem";
  };
};
// Returns a validated decision, or throws when no inspection was possible.
export type Inspector = (request: InspectionRequest) => Promise<Decision>;

const concurrency = 2;
const unsupported = "Restricted inspection is not available";

export class Supervisor {
  // Claims carry the daemon process that made them, so a restart can
  // release claims it can no longer finish.
  readonly owner = id();
  // Re-read pending worker evidence before a claim or a decision. The
  // dispatcher owns the read and settlement, outside our transaction.
  reconcile?: (child: Run) => false | void;
  processes?: (child: Run) => InspectionRequest["processes"];
  inspect?: Inspector;
  readonly directions: Directions;
  private next: number | undefined;
  private dirty = true;
  private running = new Map<string, AbortController>();
  private disposed = false;
  private db: Store;
  // Wall clock in Unix milliseconds. Tests pass a controlled clock.
  private clock: () => number;
  constructor(db: Store, clock = Date.now) {
    this.db = db;
    this.clock = clock;
    this.directions = new Directions(db, this);
  }

  // The dispatcher has drained evidence for this exact attempt. Keep the
  // claim on the step so reading a notice or restarting cannot re-arm it.
  architect(
    r: Run,
    a: ArchitectAttempt,
    terminal: boolean,
    now = this.clock(),
  ) {
    const activity = a.activity ?? emptyActivity();
    if (this.disposed || r.parent || a.run !== r.id || r.attempt !== a.id)
      return;
    const source = architectNotice(a.id);
    const quiet =
      !terminal &&
      !r.cancel &&
      !r.externalWait &&
      !(r.nativeQuotaRetryAt && r.nativeQuotaRetryAt > now) &&
      r.status === "running"
        ? quietStep(
            activity,
            Math.max(a.started, r.activityAt ?? 0),
            a.architectIdleMs ?? architectIdle(),
            now,
          )
        : undefined;
    const prior = activity.review;
    if (
      prior &&
      (prior.step !== quiet?.seq ||
        prior.through !== activity.seq ||
        prior.since !== quiet?.since)
    ) {
      withdraw(this.db, source);
      delete activity.review;
    }
    if (quiet && !activity.review && !quiet.step?.warned) {
      const { step, since } = quiet;
      const tool = displayTool(step?.tool);
      const name = tool.charAt(0).toUpperCase() + tool.slice(1);
      const label = activityLabel(tool, step?.label);
      const detail =
        tool === "bash" && label !== name && label !== activityLabel(tool)
          ? " · " + label
          : "";
      const age = quietDuration(now - since);
      const count = activity.backgroundCommands;
      let text: string, advice: string;
      if (step) {
        text = name + " has produced no activity for " + age;
        advice = "Review the running step.";
      } else if (count) {
        const noun = count === 1 ? "command" : "commands";
        text = `No observable activity for ${age}. The client last reported ${count} background ${noun}`;
        advice = "Check the background work.";
      } else if (r.inputClosed === a.id) {
        text = "No observable architect activity for " + age;
        advice = "The input channel is closed. Check for background work.";
      } else {
        text = "No observable architect activity or open tool for " + age;
        advice = "The model may still be thinking.";
      }
      const key = this.db.entry(
        r.subject,
        { role: "Supervision", kind: "status" },
        text + ". " + advice,
        r.id,
      );
      publish(this.db, {
        id: key,
        source,
        subject: r.subject,
        kind: "review",
        text: text + detail,
      });
      if (step) step.warned = true;
      a.activity = activity;
      activity.review = { step: quiet.seq, through: activity.seq, since };
    }
    if (activity.review !== prior) this.db.put("attempts", a);
  }

  // Arm the child's checks at its actual start. Call inside the start
  // transaction before the run is written.
  arm(
    child: Run,
    attempt: string,
    startedAt: number,
    policy?: Policy,
    hardLimitMs?: number,
  ) {
    child.supervision = arm(
      attempt,
      policy ?? defaults,
      startedAt,
      child.checkAfterMs,
    );
    if (hardLimitMs !== undefined) child.supervision.hardLimitMs = hardLimitMs;
    this.dirty = true;
  }

  // Effective progress for the child's current attempt. Call inside the
  // transaction that writes the run. An inspection in flight becomes stale.
  progress(child: Run, at: number) {
    const s = child.supervision;
    if (!s || s.attempt !== child.attempt) return;
    const before = s.progressSeq;
    progress(s, at);
    if (s.progressSeq === before) return;
    this.running.get(child.id)?.abort();
    withdraw(this.db, notice(s.attempt));
    withdraw(this.db, request(s.attempt));
    this.dirty = true;
  }

  // The attempt ended. Its review notice no longer applies. Call inside
  // the transaction that settles the attempt.
  settle(child: Run) {
    if (!child.parent) {
      retireWait(this.db, child);
      if (child.attempt) withdraw(this.db, architectNotice(child.attempt));
      return;
    }
    this.directions.settle(child);
    if (child.supervision) {
      child.supervision.pending = undefined;
      child.supervision.inspection = undefined;
    }
    if (child.attempt) {
      withdraw(this.db, notice(child.attempt));
      withdraw(this.db, request(child.attempt));
    }
    this.running.get(child.id)?.abort();
    this.dirty = true;
  }

  // Release claims left by an earlier daemon process. One catch-up
  // inspection may follow after the first backoff interval.
  recover(now = this.clock()) {
    this.db.tx(() => {
      const pending = new Map(
        this.db
          .all<Notice>("inbox")
          .filter(
            (item) =>
              item.source.startsWith(waitSource("")) ||
              item.source.startsWith(architectNotice("")) ||
              item.source.startsWith(request("")) ||
              item.source.startsWith(notice("")),
          )
          .map((item) => [item.source, item]),
      );
      const active = new Map(this.db.active().map((r) => [r.id, r]));
      for (const r of active.values()) {
        if (!r.parent && r.attempt && r.status === "running" && !r.cancel) {
          const wait = pending.get(waitSource(r.attempt));
          if (r.externalWait) {
            const a = this.db.get<ArchitectAttempt>("attempts", r.attempt);
            if (
              r.externalWait.attempt !== r.attempt ||
              a.run !== r.id ||
              (a.generation &&
                a.generation !== this.db.subject(r.subject).generation)
            )
              retireWait(this.db, r);
            else if (
              wait &&
              wait.subject === r.subject &&
              r.externalWait.notice === wait.id
            )
              pending.delete(wait.source);
            else if (r.externalWait.notice) {
              delete r.externalWait.notice;
              this.db.put("runs", r);
            }
          }
          const item = pending.get(architectNotice(r.attempt));
          if (item?.kind === "review" && item.subject === r.subject) {
            const row = this.db.db
              .prepare("SELECT body FROM attempts WHERE id=?")
              .get(r.attempt);
            const a: ArchitectAttempt | undefined =
              row && JSON.parse(String(row.body));
            if (
              a?.run === r.id &&
              a.id === r.attempt &&
              (!a.generation ||
                a.generation === this.db.subject(r.subject).generation) &&
              a.activity?.review &&
              a.activity.review.step === (a.activity.open.at(-1)?.seq ?? 0) &&
              a.activity.review.through === a.activity.seq
            )
              pending.delete(item.source);
          }
        }
        if (
          r.direction &&
          (!r.direction.question ||
            r.direction.attempt !== r.attempt ||
            r.direction.binding !== this.binding(r, true) ||
            !r.parent ||
            !active.get(r.parent) ||
            !bound(active.get(r.parent)!, r) ||
            !eligible(r) ||
            r.cancel ||
            r.interrupt)
        )
          this.directions.interrupted(r);
        const s = r.supervision;
        if (!r.parent || !s) continue;
        let changed = abandon(s, this.owner, now);
        const parent = active.get(r.parent);
        if (
          eligible(r) &&
          !r.cancel &&
          !r.interrupt &&
          parent &&
          bound(parent, r) &&
          resumeLegacy(s, now)
        )
          changed = true;
        const review = pending.get(notice(s.attempt));
        if (
          review?.kind === "review" &&
          review.subject === r.subject &&
          s.deferrals >= s.deferralLimit &&
          eligible(r) &&
          !r.cancel &&
          !r.interrupt &&
          parent &&
          bound(parent, r)
        ) {
          linkReview(this.db, review, r.id);
          pending.delete(review.source);
        }
        if (s.pending) {
          const item = pending.get(request(s.attempt));
          if (
            item &&
            item.subject === r.subject &&
            parent &&
            bound(parent, r) &&
            this.pendingCurrent(r, item)
          )
            pending.delete(item.source);
          else {
            answered(s, now);
            changed = true;
          }
        }
        if (changed) {
          this.db.put("runs", r);
          this.db.event("run.supervision", r.id);
        }
      }
      // Older writers can finish a job or advance progress without
      // understanding its diagnostic reminder. Never revive that address.
      for (const source of pending.keys()) withdraw(this.db, source);
    });
    this.dirty = true;
  }

  private pendingCurrent(r: Run, item: Notice) {
    const s = r.supervision;
    const p = s?.pending;
    return (
      eligible(r) &&
      !r.cancel &&
      !r.interrupt &&
      !!s &&
      !!p &&
      p.id === item.questionId &&
      p.binding === this.binding(r) &&
      p.progressSeq === s.progressSeq &&
      p.revision === s.revision &&
      s.checkAt === undefined &&
      !s.inspection
    );
  }

  // A client change or session rotation invalidates proposals even when
  // nothing about the executor has changed.
  binding(r: Run, explicit = false) {
    const subject = this.db.subject(r.subject);
    return createHash("sha256")
      .update(
        JSON.stringify([
          r.parent,
          r.subject,
          subject.adapter,
          subject.generation,
          subject.session,
          ...(explicit
            ? [subject.model, subject.profile, this.db.run(r.parent!).attempt]
            : []),
        ]),
      )
      .digest("hex");
  }

  // A user decision takes precedence over an unanswered automatic probe.
  // Invalidate its claim now, but abort the client only after commit.
  prioritize(child: Run, key: string) {
    const s = child.supervision!;
    if (!s.inspection) return;
    const probe = this.running.get(child.id);
    s.inspection = undefined;
    answered(s, this.clock());
    this.dirty = true;
    if (probe)
      queueMicrotask(() => {
        if (!this.disposed && this.db.run(child.id).direction?.id === key)
          probe.abort();
      });
  }
  changed() {
    this.dirty = true;
  }
  // Cheap when nothing is due: one comparison with a cached deadline.
  tick(now = this.clock()) {
    if (this.disposed) return;
    if (this.dirty) {
      this.next = undefined;
      for (const r of this.db.active()) {
        const s = r.supervision;
        if (
          !eligible(r) ||
          r.direction ||
          s!.inspection ||
          s!.checkAt === undefined
        )
          continue;
        this.next = Math.min(this.next ?? Infinity, s!.checkAt);
      }
      this.dirty = false;
    }
    if (this.next === undefined || now < this.next) return;
    this.dirty = true;
    for (const r of this.db.active()) {
      if (this.running.size >= concurrency) break;
      if (eligible(r) && !r.direction && due(r.supervision!, now)) {
        if (this.reconcile?.(r) !== false) this.begin(r.id, now);
      }
    }
  }

  private begin(child: string, now: number) {
    const claimed = this.db.tx(() => {
      const r = this.db.run(child);
      const s = r.supervision;
      if (
        !eligible(r) ||
        r.direction ||
        r.cancel ||
        r.interrupt ||
        !due(s!, now)
      )
        return;
      const parent = this.db.run(r.parent!);
      if (!bound(parent, r)) return;
      claim(s!, id(), now, this.owner);
      if (!this.inspect) {
        unavailable(s!, unsupported, now);
        this.db.put("runs", r);
        this.db.event("run.supervision", r.id);
        return;
      }
      this.db.put("runs", r);
      this.db.event("run.inspecting", r.id);
      return {
        r,
        parent,
        inspection: s!.inspection!.id,
        binding: this.binding(r),
      };
    });
    if (!claimed) return;
    const controller = new AbortController();
    this.running.set(child, controller);
    let settled: Promise<Decision>;
    try {
      settled = this.inspect!({
        child: claimed.r,
        parent: claimed.parent,
        supervision: structuredClone(claimed.r.supervision!),
        signal: controller.signal,
        processes: this.processes?.(claimed.r),
      });
    } catch (e) {
      settled = Promise.reject(e);
    }
    settled
      .then(
        (decision) =>
          this.finish(child, claimed.inspection, claimed.binding, decision),
        (e) =>
          this.finish(child, claimed.inspection, claimed.binding, undefined, e),
      )
      .finally(() => {
        if (this.running.get(child) === controller) this.running.delete(child);
        this.dirty = true;
      });
  }

  private finish(
    child: string,
    inspection: string,
    binding: string,
    decision?: Decision,
    error?: unknown,
  ) {
    if (this.disposed) return;
    const pending = this.db.active().find((r) => r.id === child);
    if (
      !pending ||
      !eligible(pending) ||
      !current(pending.supervision!, inspection)
    )
      return;
    if (this.reconcile?.(pending) === false) return;
    const now = this.clock();
    this.db.tx(() => {
      const r = this.db.run(child);
      const s = r.supervision;
      // Progress, completion, cancellation or a newer claim make it stale.
      if (!s || !current(s, inspection)) return;
      const parent = r.parent && this.db.run(r.parent);
      if (
        !eligible(r) ||
        r.cancel ||
        r.interrupt ||
        !parent ||
        !bound(parent, r) ||
        this.binding(r) !== binding
      ) {
        s.inspection = undefined;
        this.db.put("runs", r);
        return;
      }
      if (!decision) unavailable(s, failureMessage(error), now);
      else if (decision.decision === "defer" && decision.at <= now)
        unavailable(s, "Deferred check is already due", now);
      else {
        if (!decide(s, decision, now, binding)) this.remind(r, s, now);
        if (decision.decision === "investigate_stop")
          this.ask(r, inspection, {
            kind: "confirmation",
            text:
              "Inspection suggests stopping the running " +
              (r.category ?? "") +
              " job: " +
              decision.reason +
              "\nApprove to stop it and return its partial work to the architect for review. Otherwise it keeps running.",
          });
        if (decision.decision === "needs_user")
          this.ask(r, inspection, {
            kind: "question",
            form: { choices: [], custom: true },
            text:
              "The architect asks about the running " +
              (r.category ?? "") +
              " job: " +
              decision.question +
              "\nYour answer goes to the architect's next turn, not to the running job.",
          });
      }
      this.db.put("runs", r);
      this.db.event("run.supervision", r.id);
    });
  }

  // One addressed request per attempt. A newer one replaces it. Progress,
  // settlement or an answer retires it.
  private ask(
    r: Run,
    inspection: string,
    item: Pick<Notice, "kind" | "text" | "form">,
  ) {
    // The full text stays in the transcript. The notice keeps an excerpt.
    const key = id();
    this.db.entry(
      r.subject,
      "Supervision",
      item.text,
      r.id,
      undefined,
      undefined,
      undefined,
      key,
    );
    publish(this.db, {
      ...item,
      id: key,
      source: request(r.attempt!),
      subject: r.subject,
      questionId: inspection,
    });
  }

  // Apply the user's reply to an inspection request. Never reaches the
  // live executor. `stop` records the approved interruption on the child.
  answer(item: Notice, body: Record<string, unknown>) {
    const attempt = item.source.slice(request("").length);
    const found = this.db
      .active()
      .find(
        (c) => c.parent && c.attempt === attempt && c.subject === item.subject,
      );
    const changed = () => Error("The job changed. Review its current status.");
    if (!found || !eligible(found)) throw changed();
    if (this.reconcile?.(found) === false) throw changed();
    const r = this.db.run(found.id);
    const s = r.supervision;
    const pending = s?.pending;
    if (
      !s ||
      !pending ||
      !this.pendingCurrent(r, item) ||
      r.attempt !== attempt ||
      !this.db.db
        .prepare("SELECT 1 FROM inbox WHERE id=? AND source=?")
        .get(item.id, item.source)
    )
      throw changed();
    const parent = this.db.run(r.parent!);
    if (!bound(parent, r)) throw changed();
    const now = this.clock();
    const resumeChecks = () => {
      answered(s, now);
      this.db.put("runs", r);
      this.db.event("run.supervision", r.id);
      withdraw(this.db, item.source);
      this.dirty = true;
    };
    const only = (key: string) =>
      Object.keys(body).every(
        (k) => k === key || k === "requestId" || k === "questionId",
      );
    if (body.decision === "decline" && only("decision")) {
      resumeChecks();
      return { subjectId: r.subject, runId: r.id };
    }
    if (item.kind === "confirmation") {
      if (body.decision !== "approve" || !only("decision"))
        throw Error("Approve or decline");
      if (s.last?.decision !== "investigate_stop" || !s.last.reason)
        throw changed();
      const processes = this.processes?.(r);
      if (processes && (!processes.worker || !processes.group)) throw changed();
      r.interrupt = {
        at: now,
        attempt,
        actor: "user",
        inspection: pending.id,
        reason: s.last.reason,
      };
      s.pending = undefined;
      this.db.put("runs", r);
      this.db.event("run.interrupt_requested", r.id);
      withdraw(this.db, item.source);
      return { subjectId: r.subject, runId: r.id };
    }
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text || !only("text") || !pending.question)
      throw Error("Enter an answer");
    // Stored for the architect's next turn as user input.
    record(this.db, parent, {
      source: "inspection-answer:" + item.questionId,
      kind: "answer",
      origin: "user",
      outcome: "completed",
      text:
        "While the job ran, the user answered an inspection question.\nQuestion: " +
        pending.question +
        "\nAnswer: " +
        text,
    });
    const itemId = this.db.entry(r.subject, "You", text, parent.id);
    resumeChecks();
    return { subjectId: r.subject, runId: parent.id, itemId };
  }

  // Keep one reminder until new progress or settlement.
  private remind(r: Run, s: Supervision, now: number) {
    const quiet = Math.round((now - s.lastProgressAt) / minute);
    const text =
      "Executor quiet for " +
      quiet +
      " minutes after " +
      s.deferrals +
      " checks. Inspection will continue with backoff. Review or cancel the job.";
    publish(this.db, {
      id: this.db.entry(r.subject, "Supervision", text, r.id),
      source: notice(s.attempt),
      subject: r.subject,
      kind: "review",
      requiresResolution: true,
      text,
    });
  }

  dispose() {
    this.disposed = true;
    this.directions.dispose();
    for (const controller of this.running.values()) controller.abort();
    this.running.clear();
  }
}

function quietDuration(ms: number) {
  const parts = [];
  for (const [unit, size] of [
    ["day", 1440 * minute],
    ["hour", 60 * minute],
    ["minute", minute],
    ["second", 1000],
  ] as const) {
    const n = Math.floor(ms / size);
    if (n) parts.push(n + " " + unit + (n === 1 ? "" : "s"));
    ms %= size;
  }
  return parts.join(" ");
}

const notice = (attempt: string) => "supervision:" + attempt;
// The source of an inspection's addressed request for the user.
export const request = (attempt: string) => "inspection:" + attempt;

// Do not copy native client stderr, credential values or model output
// into the persisted status. Expose only a fixed class of failure.
function failureMessage(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (/timed out/i.test(message)) return "Inspection timed out";
  if (/sign in|login/i.test(message)) return "Check the architect login";
  if (
    message === "Architect quota exhausted" ||
    message === "Architect profile changed"
  )
    return message;
  if (/model/i.test(message)) return "Check the architect model";
  if (/proposal|defer|duration|timestamp/i.test(message))
    return "Invalid inspection proposal";
  if (/isolation|sandbox|bubblewrap|bwrap|isolated/i.test(message))
    return "Inspection sandbox unavailable";
  if (/cannot inspect|install/i.test(message)) return unsupported;
  return "Inspection failed";
}

function bound(parent: Run, child: Run) {
  return (
    (parent.group
      ? parent.group.jobs.includes(child.id) && !!child.member
      : parent.status === "delegated" && parent.child === child.id) &&
    !parent.cancel &&
    child.parent === parent.id &&
    parent.subject === child.subject
  );
}

function eligible(r: Run) {
  return (
    !!r.parent &&
    r.status === "running" &&
    !!r.supervision &&
    r.supervision.attempt === r.attempt
  );
}
