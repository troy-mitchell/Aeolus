import { createHash } from "node:crypto";
import type { LiveTurn } from "../contracts/live.ts";
import { configureAppearance } from "../core/appearance.ts";
import { changePreferences } from "../core/preferences.ts";
import { renameSubject } from "../core/title.ts";
import { displayTitle } from "../contracts/work.ts";
import { workspaceNotice } from "../contracts/architect.ts";
import { maxNativeRetryMs } from "../contracts/quota.ts";
import {
  observeWait,
  waitSource,
  answerWait,
} from "../modules/supervision/wait.ts";
import { answerText } from "../contracts/question.ts";
import { questionText } from "../contracts/report.ts";
import type { Notice } from "../core/inbox.ts";
import {
  disposition,
  markRead,
  notifyReply,
  previewKey,
  settledPreview,
  withdraw,
} from "../core/inbox.ts";
import { searchScope } from "../modules/supervision/search.ts";
import {
  advanceGroup,
  groupReport,
  settled,
} from "../modules/recovery/group.ts";
import { blocked, obstruction, accountReady, jobAction, planning } from "./parallel.ts";
import { Worktrees } from "./worktrees.ts";
import { execution, launchable } from "../modules/worktrees/index.ts";
import { Scratch } from "./scratch.ts";
import { Deletions } from "./deletion.ts";
import { Archive } from "./archive.ts";
import { historyTotals } from "../modules/sessions/metrics.ts";
import { fingerprint } from "../modules/recovery/workspace.ts";
import { interruptReview, nativeReview, reviewReady } from "../modules/recovery/review.ts";
import { workProfile } from "../modules/profiles/index.ts";
import { executors } from "../modules/executors/index.ts";
import { requirements } from "../modules/environment/index.ts";
import { launchGuidance, noAssignments } from "../modules/delegation/setting.ts";
import type { Handoffs } from "../modules/handoff/index.ts";
import type { Quotas, Quota } from "../modules/quota/index.ts";
import type { ExecutorRouting } from "../modules/executor-routing/index.ts";
import type { Admission, ExecutorObservation } from "../contracts/executor.ts";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { nodeCommand, entry } from "../core/runtime.ts";
import { existsSync, writeFileSync } from "node:fs";
import {
  architectModel,
  id,
  home,
  identity,
  type Config,
} from "../core/config.ts";
import { generalNotes, newPlace, unchanged } from "../core/general.ts";
import { createDirectory } from "../core/directories.ts";
import { queueAfterReview, Store, type Subject, type Run } from "../core/db.ts";
import { activeWorkspaces, claim, conflict, otherSessions } from "../core/workspace.ts";
import {
  Architects,
  type Outcome,
  type Spec,
} from "../modules/architects/index.ts";
import {
  append,
  base,
  endedReply,
  read,
  reconcile,
  settleQueue,
  stoppable,
  syncTimeline,
} from "./inputs.ts";
import { record, ingest, delivery } from "../modules/sessions/work.ts";
import { postReply, posted } from "../modules/sessions/replies.ts";
import type * as Sessions from "../modules/sessions/index.ts";
import type * as Recovery from "../modules/recovery/index.ts";
import { activityView, track } from "../modules/supervision/activity.ts";
import { Supervisor, request } from "../modules/supervision/index.ts";
import { architectIdle } from "../contracts/supervision.ts";
import { summary, type AttemptActivity } from "../contracts/activity.ts";

type Attempt = {
  id: string;
  run: string;
  executor?: string;
  executorTarget?: Run["executorTarget"];
  executorDecision?: Run["executorDecision"];
  admission?: Admission;
  service?: ExecutorObservation;
  nativeSession?: string;
  offset?: number;
  request?: string;
  packet?: Sessions.Packet;
  generation?: string;
  resume?: boolean;
  workRevision?: string;
  pid?: number;
  birth?: string;
  started: number;
  finished?: number;
  usage?: unknown;
  commandIds?: string[];
  activity?: AttemptActivity;
  waitConsumed?: boolean;
  architectIdleMs?: number;
};
type Receipt = {
  subjectId?: string;
  runId?: string;
  inputId?: string;
  itemId?: string;
  // The directory that was created.
  path?: string;
  throughSeq?: number;
  delivery?: "sending" | "held" | "rejected" | "waiting";
};

function settlePacket(
  db: Store,
  r: Run,
  a: Attempt,
  status: "confirmed" | "rejected" | "unknown",
) {
  if (!a.packet) return;
  a.packet.status = status;
  db.put("attempts", a);
  const owner = status === "confirmed" ? a.generation : undefined;
  if (a.request)
    delivery(db, r.subject, a.request, owner ? "completed" : status, owner);
  if (r.review && r.child)
    delivery(
      db,
      r.subject,
      a.id + ":review",
      owner ? "received" : status,
      owner,
    );
}
interface Collaboration {
  answered?(db: Store, run: Run, cfg: Config, revision: string): void;
  available?(cfg: Config): boolean;
  configure?(db: Store, s: Subject, body: Record<string, unknown>): boolean;
  launchGuidance?: typeof launchGuidance;
  // How a proposal is withheld by the conversation's delegation switch.
  withheld?(
    s: Subject,
    task: NonNullable<Outcome["delegate"]>,
    grouped: boolean,
  ): "review" | "fresh" | undefined;
  correctWithheld?(db: Store, parent: Run): void;
  takeoverReady?(db: Store, parent: Run, job: Run): boolean;
  markSwitch?(file: string, s: Subject): void;
  withdrawal?(
    db: Store,
    s: Subject,
  ): { jobs: Run[]; result: string; summary?: string } | undefined;
  reviewBatch?(db: Store, parent: Run, out: Outcome, cfg: Config): boolean;
  prepare(r: Run, cfg: Config, subject?: Subject): string | undefined;
  resumeCategory?(db: Store, parent: Run, cfg: Config): string | null;
  delegate(
    db: Store,
    parent: Run,
    task: NonNullable<Outcome["delegate"]>,
    cfg: Config,
    routingRevision?: string,
  ): void;
}
export class Dispatcher {
  readonly worktrees: Worktrees;
  private catalog: Architects;
  quotas?: Quotas;
  routing?: ExecutorRouting;
  limits?: import("../contracts/parallel.ts").Limits;
  // Rebuilt from active claims each tick. Serial children have no batch
  // membership and need no new durable state to display an admission wait.
  slotWait = new Map<string, "account" | "capacity">();
  handoffs?: Handoffs;
  private sessions: typeof Sessions;
  private recovery: typeof Recovery;
  readonly architects: string[];
  // Owns quiet step notices and delegated inactivity checks.
  readonly supervisor: Supervisor;
  readonly scratch: Scratch;
  readonly deletions: Deletions;
  readonly archive: Archive;

  db: Store;
  cfg: Config;
  stage?: {
    accept(text: string): { exchangeId: string };
    respond(
      item: Notice,
      body: Record<string, unknown>,
    ): Receipt & { exchangeId?: string };
    tick(): void;
    live(): LiveTurn[];
    stop(): void;
  };
  collaboration?: Collaboration;
  private marked = false;
  constructor(
    db: Store,
    cfg: Config,
    catalog: Architects,
    sessions: typeof Sessions,
    recovery: typeof Recovery,
  ) {
    this.catalog = catalog;
    this.sessions = sessions;
    this.recovery = recovery;
    this.architects = catalog.enabled(cfg).map((a) => a.id);
    for (const name of Object.keys(cfg.architect.priorities ?? {}))
      if (!this.architects.includes(name))
        throw Error("Priority for unknown or disabled architect: " + name);
    this.db = db;
    this.cfg = cfg;
    this.worktrees = new Worktrees(db);
    this.scratch = new Scratch(db);
    this.deletions = new Deletions(db, {
      cfg,
      catalog,
      worktrees: this.worktrees,
      scratch: this.scratch,
      release: (r) => {
        this.routing?.cancel(r.id);
        this.slotWait.delete(r.id);
      },
    });
    this.archive = new Archive(db, {
      cfg,
      worktrees: this.worktrees,
      deletions: this.deletions,
      routing: () => !!this.stage && db.pendingExchanges().length > 0,
    });
    this.supervisor = new Supervisor(db);
    this.supervisor.reconcile = (r) => {
      const a = db.get<Attempt>("attempts", r.attempt!);
      if (a.run !== r.id) return false;
      this.observe(r, true);
    };
    this.supervisor.processes = (r) => {
      const a = this.db.get<Attempt>("attempts", r.attempt!);
      const group = read<{ pid?: number; birth?: string }>(base(r) + ".pid");
      return {
        worker: a.run === r.id && this.recovery.alive(a),
        searchScope:
          a.run === r.id && group?.pid && group.birth
            ? searchScope(group.pid, group.birth)
            : undefined,
        group:
          !!group?.birth &&
          this.recovery.alive(group) &&
          this.recovery.childGroupAlive(group),
      };
    };
    this.supervisor.recover();
  }
  profiles() {
    return this.architects.map((adapter) => ({
      adapter,
      model: architectModel(this.cfg, adapter) ?? null,
      preferred: adapter === this.cfg.architect.adapter,
      effort: this.cfg.architect.efforts?.[adapter],
      levels: this.catalog.get(adapter).capabilities.efforts ?? [],
    }));
  }
  // Run inside the command receipt transaction, only for new user work.
  // An existing turn (including its held inputs) retains its own admission.
  private requireSetup(adapter?: string) {
    const issue = requirements(this.cfg, this.catalog).find(
      (c) =>
        c.level === "required" ||
        (c.issue && adapter && c.id === "architect." + adapter),
    );
    if (issue)
      throw Error(
        "Setup required (" + issue.id + " " + issue.issue + "). Run " + issue.action,
      );
    if (!this.stage)
      throw Error("Main console module unavailable. Run aeolus doctor");
    return this.stage;
  }
  action(
    path: string,
    b: Record<string, unknown>,
    notify = false,
  ): Receipt & { exchangeId?: string } {
    if (!this.db.db.isTransaction)
      return this.db.tx(() => this.action(path, b, notify));
    if (!notify && path === "/v1/projects/directory")
      return { path: createDirectory(this.db, b) };
    const create = !notify && path === "/v1/projects/create";
    const [kind, key, action] = create
      ? ["subjects", "", "send"]
      : path.split("/").slice(2);
    if (kind === "preferences") {
      changePreferences(this.db, b);
      return { throughSeq: this.db.seq() };
    }
    if (kind === "subjects" && action === "rename") {
      renameSubject(this.db, key, b);
      return { subjectId: key, throughSeq: this.db.seq() };
    }
    // Conversation settings have their own closed set of fields.
    if (kind === "subjects" && action === "configure") {
      const s = this.db.managed(key);
      if (Object.hasOwn(b, "appearance")) {
        configureAppearance(this.db, s, b);
        return { subjectId: s.id, throughSeq: this.db.seq() };
      }
      const c = this.collaboration;
      if (!c?.configure)
        throw Error("Delegation module disabled or unavailable");
      if (c.configure(this.db, s, b)) {
        // Markers mirror committed state, so a rolled back change has none.
        queueMicrotask(() => this.markSwitch(s.id));
        const plan = c.withdrawal?.(this.db, s);
        for (const job of plan?.jobs ?? []) this.withdraw(job, plan!.result);
        if (plan?.summary) {
          const owner = this.db.active().find((r) => !r.parent && r.subject === s.id);
          this.db.entry(
            s.id,
            { role: "Delegation", kind: "status" },
            plan.summary,
            owner?.id,
          );
        }
      }
      return { subjectId: s.id, throughSeq: this.db.seq() };
    }
    if (!create && ("profile" in b || "level" in b))
      throw Error("Session settings cannot be overridden");
    const discussion =
      (kind === "runs" || kind === "inbox") &&
      action === "answer" &&
      (b.mode === "clarify" || b.mode === "supplement")
        ? b.mode
        : undefined;
    const redirect =
      kind === "subjects" &&
      key &&
      action === "send" &&
      !notify &&
      b.mode === "redirect";
    const mode =
      kind === "subjects" &&
      key &&
      action === "send" &&
      !notify &&
      (b.mode === "interrupt" ||
        b.mode === "queue" ||
        b.mode === "stopAndSend" ||
        b.mode === "endAndSend")
        ? b.mode
        : undefined;
    const text = typeof b.text === "string" && b.text.trim() ? b.text : "";
    if (
      "adapter" in b ||
      "architectId" in b ||
      "model" in b ||
      "effort" in b ||
      ("mode" in b && !mode && !discussion && !redirect) ||
      (("cwd" in b || "general" in b) && (kind !== "subjects" || key))
    )
      throw Error("Session settings cannot be overridden");
    if (kind === "inbox" && (action === "ignore" || action === "restore"))
      return disposition(this.db, key, action, b);
    if (kind === "inbox" && action === "read") return markRead(this.db, key);
    if (kind === "inbox" && action === "answer") {
      const item = this.db.get<Notice>("inbox", key);
      if (!item.questionId || item.questionId !== b.questionId)
        throw Error("Question changed");
      if (
        discussion &&
        (item.source.startsWith(request("")) ||
          (item.subject === "main" &&
            (b.decision !== "approve" ||
              (item.action?.type !== "send" && item.action?.type !== "reply"))))
      )
        throw Error("Discussion unavailable");
      if (item.source.startsWith(waitSource(""))) {
        const found = this.db
          .active()
          .find(
            (r) =>
              r.subject === item.subject &&
              !r.parent &&
              r.attempt &&
              item.source === waitSource(r.attempt),
          );
        if (
          !found ||
          discussion ||
          this.supervisor.reconcile?.(found) === false
        )
          throw Error("Wait changed");
        const r = this.db.run(found.id);
        const attempt = this.db.get<Attempt>("attempts", found.attempt!);
        if (
          attempt.generation &&
          attempt.generation !== this.db.subject(found.subject).generation
        )
          throw Error("Wait changed");
        const choice = answerWait(this.db, r, attempt, item, b, Date.now());
        if (choice.stop) return this.action("/v1/runs/" + r.id + "/cancel", {});
        if (choice.text)
          return append(this.db, r, choice.text, false, this.catalog, "queue");
        return { runId: r.id, subjectId: r.subject };
      }
      if (item.source.startsWith("direction:"))
        return this.supervisor.directions.answer(item, b);
      // An inspection request is answered beside the live job, never by
      // turning the delegated parent into a writable turn.
      if (item.source.startsWith(request("")))
        return this.supervisor.answer(item, b);
      if (item.subject === "main") {
        if (!this.stage)
          throw Error("Main console module disabled or unavailable");
        return this.stage.respond(item, b);
      }
      if (b.decision !== undefined)
        throw Error("Answer or cancel the waiting run");
      return this.action("/v1/runs/" + item.source + "/answer", b, notify);
    }
    if (kind === "mainstage") return this.requireSetup().accept(text);
    if (kind === "subjects") {
      if (action === "rotate") {
        const s = this.db.managed(key);
        if (this.db.active().some((r) => r.subject === s.id)) {
          s.rotatePending = true;
          s.rotateTarget = s.adapter;
          this.db.put("subjects", s);
          this.db.event("session.rotate_pending", s.id);
        } else this.sessions.rotate(this.db, s);
        return { subjectId: s.id };
      }
      // Ending a turn can release its oldest held message instead.
      if (!text && (mode !== "endAndSend" || typeof (b.text ?? "") !== "string"))
        throw Error("Enter a message");
      let s: Subject;
      if (!key) {
        const adapter =
          create && typeof b.profile === "string"
            ? b.profile
            : this.cfg.architect.adapter;
        if (
          create &&
          (!this.architects.includes(adapter) ||
            (b.profile !== undefined && b.profile !== adapter) ||
            (b.level !== undefined &&
              (typeof b.level !== "string" ||
                !this.catalog
                  .get(adapter)
                  .capabilities.efforts?.includes(b.level))))
        )
          throw Error("Unknown project profile or effort");
        if (create) this.requireSetup(adapter);
        const subject = id();
        s = {
          id: subject,
          naming: "awaiting",
          ...(create && typeof b.level === "string"
            ? { effortPreference: { adapter, level: b.level } }
            : {}),
          title:
            displayTitle(
              (typeof b.title === "string" && b.title.trim()) || text,
            ) || "New conversation",
          ...newPlace(this.db, this.cfg, subject, b),
          adapter,
          model: architectModel(this.cfg, adapter) ?? null,
          generation: id(),
          through: 0,
          session: id(),
          resume: false,
          turns: 0,
        };
        this.db.create(s);
      } else {
        s = this.db.managed(key);
        let active = this.db
          .active()
          .find((r) => r.subject === key && !r.parent);
        if (
          active?.status === "running" &&
          existsSync(base(active) + ".done")
        ) {
          this.observe(active);
          active = this.db.active().find((r) => r.subject === key && !r.parent);
          s = this.db.subject(key);
        }
        if (redirect) return this.supervisor.directions.start(active, text, b);
        if (
          mode &&
          (!active ||
            (active.status !== "running" &&
              !(mode === "queue" && queueAfterReview(active))) ||
            !active.attempt ||
            active.cancel ||
            active.id !== b.expectedRun ||
            active.attempt !== b.expectedAttempt)
        )
          throw Error(
            "Project turn changed. Review the current turn before sending.",
          );
        // The console may discover a question only when the result above
        // settles. Let it explain the wait before creating any input.
        if (notify && active?.status === "waiting")
          return { subjectId: key, runId: active.id, delivery: "waiting" };
        if (active)
          return append(this.db, active, text, notify, this.catalog, mode);
        if (!notify) this.requireSetup(s.adapter);
      }
      const receipt = this.db.enqueue(s, text, notify);
      return create ? { ...receipt, throughSeq: this.db.seq() } : receipt;
    }
    if (kind !== "runs") throw Error("unknown command");
    let r = this.db.run(key);
    if (action === "amend") {
      jobAction(this.db, r, b, true);
      return { subjectId: r.subject, runId: r.id };
    }
    // Validate the displayed owner before cancelling a group, redirecting
    // to its child or releasing a queued turn. Older callers omit the guards.
    if (action === "cancel") {
      if (r.member) jobAction(this.db, r, b, false);
      else if (
        (b.expectedAttempt !== undefined &&
          b.expectedAttempt !== (r.attempt ?? null)) ||
        (b.expectedStatus !== undefined && b.expectedStatus !== r.status)
      )
        throw Error("Run changed. Review the current turn before stopping.");
    }
    if (action === "cancel" && r.group) {
      if (r.status === "uncertain")
        throw Error("Verify the architect attempt first");
      r.cancel = true;
      settleQueue(this.db, r);
      this.db.put("runs", r);
      for (const job of r.group.jobs) {
        const child = this.db.run(job);
        if (
          child.parent !== r.id ||
          child.subject !== r.subject ||
          !child.member
        )
          throw Error("Delegation changed");
        if (settled(child)) continue;
        child.cancel = true;
        this.routing?.cancel(child.id);
        if (child.status === "running" || child.status === "uncertain") {
          this.supervisor.settle(child);
          this.db.put("runs", child);
          this.db.event("run.cancelling", child.id);
        } else this.sessions.finish(this.db, child, "cancelled", "Cancelled");
      }
      if (r.status === "running") this.db.event("run.cancelling", r.id);
      else advanceGroup(this.db, r);
      return { subjectId: r.subject, runId: key };
    }
    if (action === "cancel" && r.status === "delegated" && r.child) {
      r.cancel = true;
      settleQueue(this.db, r);
      this.db.put("runs", r);
      r = this.db.run(r.child);
    }
    if (
      action === "cancel" &&
      ["queued", "running", "waiting", "waiting_quota"].includes(r.status)
    ) {
      r.cancel = true;
      this.release(r);
      if (r.status === "running") {
        this.supervisor.settle(r);
        this.db.put("runs", r);
        this.db.event("run.cancelling", r.id);
      } else this.end(r, "cancelled", "Cancelled");
    } else if (
      action === "answer" &&
      r.status === "waiting" &&
      r.questionId &&
      r.questionId === b.questionId
    ) {
      r.status = "queued";
      if (
        discussion &&
        (!r.question ||
          r.parent ||
          !text ||
          b.decision !== undefined ||
          (r.form && !r.form.custom))
      )
        throw Error("Discussion unavailable");
      if (discussion) this.db.protectDelivery(true);
      r.discussion = discussion;
      r.answer = answerText(r.form, b);
      r.answerId = id();
      r.answerAt = Date.now();
      r.answerReceipt = undefined;
      r.repeatReview = undefined;
      r.delegationEvidence = undefined;
      // Keep the question recoverable until the native CLI accepts the reply.
      r.notify ||= notify;
      r.answerTo = withdraw(this.db, r.id);
      if (this.routing && !discussion)
        this.collaboration?.answered?.(
          this.db,
          r,
          this.cfg,
          this.routing.revision,
        );
      this.db.event("run.answer_queued", r.id);
      this.db.put("runs", r);
    } else if (
      action === "resolve" &&
      r.status === "uncertain" &&
      b.confirmStopped === true
    ) {
      if (
        (b.expectedAttempt !== undefined &&
          b.expectedAttempt !== (r.attempt ?? null)) ||
        (b.expectedIssue !== undefined && b.expectedIssue !== (r.issue ?? null))
      )
        throw Error("Run changed. Review its current status.");
      let activity: AttemptActivity | undefined, partial: string | undefined;
      if (r.attempt) {
        const path = base(r);
        if (this.recovery.awaitingResult(r) && read<Outcome>(path + ".done"))
          throw Error("A result arrived. Refresh the run before resolving.");
        const attempt = this.db.db
          .prepare("SELECT body FROM attempts WHERE id=?")
          .get(r.attempt);
        const worker: Attempt | undefined =
          attempt && JSON.parse(String(attempt.body));
        const client = read<{ pid?: number }>(path + ".pid");
        const pid = this.recovery.alive(worker)
          ? worker!.pid
          : this.recovery.childGroupAlive(client) && client!.pid;
        if (pid)
          throw Error(
            `Process ${pid} of this run is still running. Wait until it ends or stop it, then confirm again.`,
          );
        if (r.parent) {
          activity = worker?.activity;
          partial = read<Outcome>(path + ".done")?.result;
        }
      }
      r.checked = true;
      if (r.parent)
        r.interruption = this.recovery.interruption(r, {
          error: r.result ?? "Confirmed stopped",
          report: partial,
          activity,
          established: "user",
          workspace: execution(this.db.subject(r.subject), r).key,
          resumable: false,
        });
      this.end(r, "failed", "Confirmed stopped");
      const s = this.db.subject(r.subject);
      if (
        !r.parent &&
        !s.resume &&
        (r.generation ? s.generation === r.generation : s.session === r.session)
      ) {
        // A writer can have created its native session before losing its receipt.
        this.sessions.replace(this.db, s, "Unconfirmed initial session");
      }
    } else throw Error("State changed");
    return { subjectId: r.subject, runId: key };
  }
  // Held turns and a pending executor selection end with the run.
  private release(r: Run) {
    settleQueue(this.db, r);
    if (r.executorRoute) this.routing?.cancel(r.id);
  }
  // A job that never launched, withdrawn by the conversation's switch.
  // Its parent reviews it as an interruption that established no start.
  private withdraw(r: Run, result: string) {
    this.release(r);
    r.interruption = this.recovery.interruption(r, {
      error: result,
      workspace: execution(this.db.subject(r.subject), r).key,
      resumable: false,
      established: "not_started",
    });
    r.interruption.withdrawn = true;
    this.end(r, "failed", result);
    this.db.event("delegation.withdrawn", r.id);
  }
  // Advisory: the assignment tool of a live attempt reads the marker.
  private markSwitch(subject?: string) {
    if (!this.db.db.isOpen) return;
    for (const r of this.db.active())
      if (!r.parent && r.status === "running" && r.attempt)
        if (!subject || r.subject === subject)
          this.collaboration?.markSwitch?.(
            base(r) + ".delegate",
            this.db.subject(r.subject),
          );
  }
  end(r: Run, status: "failed" | "completed" | "cancelled", msg: string) {
    if (r.group) {
      if (r.cancel) return advanceGroup(this.db, r);
      // Never orphan running siblings when an architect attempt fails.
      r.questionId = id();
      r.question =
        "Architect review interrupted. Inspect prior effects before continuing. " +
        msg;
      return this.sessions.finish(
        this.db,
        r,
        "waiting",
        r.question,
        undefined,
        undefined,
        "daemon",
      );
    }
    this.sessions.finish(this.db, r, status, msg);
    if (r.parent) {
      this.scratch.settled();
      this.recovery.collect(this.db, r);
    }
  }
  rejectAnswer(r: Run, reason: string) {
    r.discussion = undefined;
    r.endForInput = undefined;
    this.db.answerEntry(r, "Not delivered");
    this.sessions.finish(
      this.db,
      r,
      "waiting",
      "Answer not delivered · " + reason + "\n" + r.question,
    );
  }
  // A client can outlive its worker for hours. Nothing reaches it any more,
  // but the user has to see whether it still works and when it has ended.
  private watchClient(r: Run) {
    const alive = this.recovery.childGroupAlive(read(base(r) + ".pid"));
    if (alive === !!r.clientAlive) return;
    r.clientAlive = alive || undefined;
    this.db.tx(() => {
      this.db.put("runs", r);
      this.db.event("run.client", r.id);
    });
  }
  private holdSlot(
    r: Run,
    reason: NonNullable<ReturnType<typeof obstruction>>,
  ) {
    if (r.member) blocked(this.db, r, reason);
    else if (reason === "account" || reason === "capacity")
      this.slotWait.set(r.id, reason);
  }
  tick() {
    // Restore markers a crash may have missed after a committed switch.
    if (!this.marked) {
      this.marked = true;
      this.markSwitch();
    }
    this.routing?.tick();
    this.stage?.tick();
    for (const r of this.db.active())
      if (
        r.status === "running" ||
        (this.recovery.awaitingResult(r) && existsSync(base(r) + ".done"))
      )
        this.observe(r);
      else if (this.recovery.awaitingResult(r)) this.watchClient(r);
    // Due checks are claimed only after every attempt was reconciled.
    this.supervisor.tick();
    this.deletions.tick();
    this.scratch.tick();
    this.worktrees.tick();
    this.archive.tick();
    const active = this.db.active();
    for (const s of this.db.all<Subject>("subjects")) {
      if (s.rotatePending && !active.some((r) => r.subject === s.id)) {
        try {
          this.db.tx(() => this.sessions.rotate(this.db, s));
        } catch (e) {
          this.db.tx(() => {
            // The failed transaction may have selected a parked binding.
            const restored = this.db.subject(s.id);
            restored.rotatePending = false;
            restored.rotateTarget = undefined;
            this.db.put("subjects", restored);
            this.db.entry(
              s.id,
              { role: "Rotation failed", kind: "status" },
              String(e),
            );
          });
        }
      }
    }
    this.handoffs?.prune(active);
    const prior = this.slotWait;
    this.slotWait = new Map();
    const writers = active.filter(
      (r) => r.status === "running" || r.status === "uncertain",
    );
    const held = writers.map((r) => claim(this.db.subject(r.subject), r));
    for (const snapshot of active) {
      const r =
        snapshot.member || snapshot.group ? this.db.run(snapshot.id) : snapshot;
      if (r.status === "waiting_quota" && !r.parent) {
        if (
          !this.handoffs ||
          !this.quotas ||
          !this.cfg.architect.autoHandoff ||
          !this.handoffs.ready(this.cfg, this.quotas, this.architects, r)
        )
          continue;
      } else if (
        r.status !== "queued" &&
        !(r.status === "waiting_quota" && r.executorRoute)
      )
        continue;
      if (r.parent) {
        const parent = this.db.run(r.parent);
        if (
          !r.member &&
          (parent.status !== "delegated" ||
            parent.subject !== r.subject ||
            parent.child !== r.id ||
            parent.cancel)
        )
          continue;
        const reason = obstruction(this.db, parent, r, writers, this.limits);
        if (reason) {
          this.holdSlot(r, reason);
          continue;
        }
      }
      const origin = this.db.subject(r.subject);
      let s = execution(origin, r);
      const previous = r.attempt;
      try {
        const candidate = claim(origin, r);
        if (held.some((w) => conflict(w, candidate))) {
          this.handoffs?.scans.discard(r.id);
          blocked(this.db, r, "workspace");
          continue;
        }
        if (r.source && !this.worktrees.ensure(r, origin)) {
          blocked(this.db, r, "workspace");
          continue;
        }
        s = execution(origin, r);
        if (
          r.source &&
          !candidate.isolated &&
          held.some((w) => conflict(w, claim(origin, r)))
        ) {
          blocked(this.db, r, "workspace");
          continue;
        }
        this.start(r, s, writers);
        const planned = this.db.run(r.id);
        if (
          planned.status === "running" ||
          this.handoffs?.scans.has(planned) ||
          (planned.status === "queued" && planned.handoffPending)
        ) {
          held.push(claim(this.db.subject(r.subject), planned));
          writers.push(planned);
        }
      } catch (e) {
        this.db.tx(() => {
          const stored = this.db.run(r.id);
          if (stored.attempt !== previous) {
            const pending = this.db.db
              .prepare("SELECT body FROM attempts WHERE id=?")
              .get(stored.attempt!);
            if (pending)
              settlePacket(
                this.db,
                stored,
                JSON.parse(String(pending.body)),
                "unknown",
              );
            stored.issue = "launch_failed";
            this.sessions.finish(this.db, stored, "uncertain", String(e));
            const lost = this.db.run(r.id);
            held.push(claim(this.db.subject(r.subject), lost));
            writers.push(lost);
          } else if (stored.answer) this.rejectAnswer(stored, String(e));
          else {
            if (stored.parent) {
              stored.issue = "launch_failed";
              stored.interruption = this.recovery.interruption(stored, {
                error: String(e),
                workspace: s.key,
                resumable: false,
                established: "not_started",
              });
            }
            this.end(stored, "failed", String(e));
          }
        });
      }
    }
    for (const job of new Set([...prior.keys(), ...this.slotWait.keys()]))
      if (prior.get(job) !== this.slotWait.get(job))
        this.db.event("delegation.capacity", job);
  }
  start(r: Run, s: Subject, writers: Run[] = []) {
    const launch = this.db.tx(() => {
      if (!reviewReady(this.db, r, s)) return;
      if (r.handoffPending && !this.handoffs)
        throw Error("Quota exhausted. Automatic handoff disabled.");
      if (
        !s.firstResume &&
        this.handoffs &&
        this.quotas &&
        !this.handoffs.prepare(this.db, this.cfg, this.quotas, s, r)
      )
        return;
      const attempt = id();
      let admission: Admission | undefined;
      if (r.executorRoute) {
        if (!this.collaboration || !this.routing)
          throw Error("Executor routing unavailable");
        admission = this.routing.prepare(
          s,
          r,
          attempt,
          r.parent
            ? (executor, account) => {
                if (
                  accountReady(
                    this.db.run(r.parent!),
                    writers,
                    executor,
                    account,
                    this.limits,
                  )
                )
                  return true;
                this.holdSlot(r, "account");
                return false;
              }
            : undefined,
        );
        if (!admission) return;
      }
      if (r.checkout || r.member?.replaces)
        launchable(this.db.subject(r.subject), r);
      if (r.member) r.member.blocked = undefined;
      if (r.parent)
        r.workerPeak = Math.max(
          r.workerPeak ?? 0,
          1 + writers.filter(
            (w) =>
              w.parent === r.parent &&
              w.subject === r.subject &&
              w.id !== r.id &&
              w.status === "running",
          ).length,
        );
      return this.plan(r, s, attempt, admission);
    });
    if (!launch) return;
    const { a, spec, others } = launch;
    const env = { ...process.env };
    delete env.AEOLUS_SCRATCH;
    delete env.AEOLUS_OTHER_SESSIONS;
    if (r.parent) {
      env.AEOLUS_OTHER_SESSIONS = String(others);
      const scratch = this.scratch.allocate(a.id, r.id);
      if (scratch) env.AEOLUS_SCRATCH = scratch;
    }
    for (const name of this.cfg.models?.secretNames ?? []) delete env[name];
    const worker = spawn(
      nodeCommand,
      [entry(import.meta.url, "./worker.ts"), base(r)],
      { cwd: s.cwd, detached: true, stdio: ["pipe", "ignore", "ignore"], env },
    );
    worker.on("error", () => {});
    worker.stdin.on("error", () => {});
    a.pid = worker.pid;
    a.birth = a.pid ? identity(a.pid) : undefined;
    this.db.put("attempts", a);
    worker.stdin.end(JSON.stringify(spec));
    worker.unref();
  }
  private plan(r: Run, s: Subject, attempt: string, admission?: Admission) {
    if (
      !this.catalog.has(s.adapter) ||
      (!r.parent && !this.architects.includes(s.adapter)) ||
      !unchanged(s)
    )
      throw Error("Configuration or workspace changed");
    const options =
      r.executor && Object.hasOwn(this.cfg.executors, r.executor)
        ? this.cfg.executors[r.executor]
        : undefined;
    if (r.parent && (!this.collaboration || !options))
      throw Error("Executor not configured");
    const adapter = options && executors.get(options);
    if (adapter && r.resumeFrom && !r.executorRoute) {
      const binding = executors.binding(r.executor!, options!, home);
      if (executors.queuedBinding(binding, r.resumeFrom) !== r.executorBinding)
        throw Error("Executor configuration changed");
      r.executorBinding = binding;
    }
    if (
      adapter &&
      r.executorBinding &&
      executors.binding(r.executor!, options!, home, r.executorTarget) !==
        r.executorBinding
    )
      throw Error("Executor configuration changed");
    if (r.resumeFrom) {
      const previous = this.db.run(r.resumeFrom.job);
      if (
        !r.parent ||
        !r.executorResume ||
        !r.executorSession ||
        !r.executor ||
        !adapter ||
        previous.parent !== r.parent ||
        previous.subject !== r.subject ||
        previous.category !== r.category ||
        previous.attempt !== r.resumeFrom.attempt ||
        previous.executor !== r.executor ||
        previous.executorBinding !== r.executorBinding ||
        previous.executorSession !== r.executorSession ||
        previous.executorRoute?.revision !== r.executorRoute?.revision ||
        this.recovery.childGroupAlive(read(base(previous) + ".pid")) ||
        !this.recovery.continuable(
          this.db,
          previous,
          adapter.sessionRevision?.(r.executor, home, r.executorSession, s.cwd),
        ) ||
        fingerprint(s) !== r.resumeFrom.workspace
      )
        throw Error(
          "Interrupted job or workspace changed. Review the remaining work.",
        );
    }
    const work =
      !r.parent || adapter?.workProfile
        ? workProfile(this.cfg.dir, s.cwd, s.key)
        : undefined;
    if (work && !r.parent && s.general) work.notes = generalNotes(this.cfg);
    const others = otherSessions(
      r.checkout ? this.db.subject(r.subject) : s,
      activeWorkspaces(this.db.db),
    );
    const executor = adapter?.launch(
      options!,
      r,
      home,
      work,
      adapter?.observe ? base({ ...r, attempt }) + ".service" : undefined,
      adapter?.activity ? base({ ...r, attempt }) + ".activity" : undefined,
      others,
    );
    // The captured policy binds the native session. The conversation's
    // delegation switch only changes this attempt's guidance and tools.
    const policy = r.parent
      ? undefined
      : this.collaboration?.prepare(r, this.cfg, s);
    const client = this.catalog.get(s.adapter);
    const sessionKey = client.sessionKey?.(
      r.policy?.bindingInstructions ?? policy,
      !!this.collaboration,
    );
    const gated = r.parent
      ? undefined
      : (this.collaboration?.launchGuidance ?? launchGuidance)(
          policy,
          !!this.collaboration,
          s,
          r.group?.reviewing,
          r,
        );
    let instructions = gated ? gated.instructions : policy;
    let delegation = gated ? gated.delegation : !!this.collaboration;
    const offer = gated ? gated.offer : policy ? "policy" : undefined;
    const a: Attempt = {
      id: attempt,
      run: r.id,
      started: Date.now(),
      architectIdleMs: r.parent
        ? undefined
        : architectIdle(this.cfg.architect.idleTimeout),
      executor: r.executor,
      executorTarget: r.executorTarget,
      executorDecision: r.executorDecision,
      admission,
    };
    let prompt = r.text;
    if (r.member)
      prompt +=
        "\n\nOne isolated assignment. Do not edit sibling worktrees, switch branches, merge or push. Return revision, changes, checks and unresolved risks." +
        (r.member.resources.length
          ? " Only these shared resources are reserved for this job: " +
            r.member.resources.join(", ") + "."
          : " Use private outputs. Leave shared builds and device checks to their assigned jobs.") +
        (r.checkout
          ? " Work only in this managed checkout."
          : " This task shares the original workspace. Preserve existing edits.") +
        (r.member.verificationOnly
          ? " Verification only. Do not edit or commit source. Report any failure with the tested revision and evidence."
          : r.checkout
            ? " Limit edits and checks to this deliverable. Commit this outcome on the current temporary branch if authorized. Otherwise preserve edits for review."
            : " Limit edits and checks to this deliverable.");
    if (!r.parent) {
      this.sessions.adopt(this.db, s);
      const profile = client.sessions?.profile(this.cfg) ?? client.profile?.(this.cfg);
      if (s.profile && s.profile !== profile)
        throw Error(
          "Native profile changed. Restore the original profile or rotate.",
        );
      s.profile = profile;
      if (
        s.resume &&
        s.sessionKey !== sessionKey &&
        s.sessionKey !== undefined
      ) {
        if (s.firstResume)
          throw Error("Native instructions changed before the first resume.");
        this.sessions.replace(this.db, s, "Incompatible native instructions");
        s.profile = profile;
      }
      s.sessionKey = sessionKey;
      // Freeze the model with the attempt. A restarted daemon can observe
      // the old worker while a different model is configured for the next.
      s.model = architectModel(this.cfg, s.adapter) ?? null;
      this.db.put("subjects", s);
      r.generation = a.generation = s.generation;
      a.resume = s.resume;
      let guidance =
        client.instructions?.(instructions, delegation, work) ??
        instructions ??
        "";
      const limit = (this.cfg.contextWindow ?? 64000) * 0.85 -
        this.sessions.projected(workspaceNotice(others));
      const budget = limit - this.sessions.projected(guidance);
      if (r.group?.reviewing && !r.review)
        r.review = groupReport(this.db.run(r.group.reviewing));
      const prepared = this.sessions.prepare(
        this.db,
        s,
        r,
        a.id,
        budget,
        gated?.nativeSubagents === false ? null : client.quotaContinuation,
      );
      a.packet = prepared.packet;
      a.request = prepared.source;
      prompt = prepared.prompt;
      // Optional hints must never displace the request, project rules or
      // continuity evidence. A mandatory policy or switch takes precedence.
      if (!instructions && !offer && !r.discussion && !r.review) {
        const suggested = client.instructions?.(noAssignments, false, work);
        if (
          suggested &&
          this.sessions.projected(suggested) + this.sessions.projected(prompt) < limit
        ) {
          instructions = noAssignments;
          delegation = false;
          guidance = suggested;
        }
      }
      // An older binding has no revision even if the user has no work file.
      a.workRevision = createHash("sha256").update(guidance).digest("hex");
    }
    const evidence =
      a.packet && a.packet.mode !== "direct"
        ? { subject: s.id, attempt: a.id }
        : undefined;
    const withdrawn = r.group?.reviewing
      ? this.collaboration?.takeoverReady?.(
          this.db,
          r,
          this.db.run(r.group.reviewing),
        ) || undefined
      : undefined;
    const spec: Spec = {
      home: r.parent ? undefined : client.home?.(this.cfg),
      commandId: a.id,
      compareWorkspace: r.parent && r.recoveryOf ? true : undefined,
      work: r.parent ? undefined : work,
      refreshWork: !!(
        a.resume &&
        (s.firstResume || s.workRevision !== a.workRevision)
      ),
      tool: !r.parent
        ? {
            waitAttempt: a.id,
            workspace: { subject: s.id, others },
            planning:
              offer === "policy" &&
              !r.discussion &&
              r.reviewPlan !== "take_over"
                ? {
                    ...planning(this.db, r, this.limits),
                    subject: s.id,
                    enclosing: !existsSync(join(s.key, ".git")),
                  }
                : undefined,
            batch:
              offer === "policy" &&
              !r.discussion &&
              (r.reviewPlan !== "take_over" || r.group?.reviewing)
                ? {
                    review: r.group?.reviewing,
                    withdrawn,
                    decisionOnly: r.reviewPlan === "take_over" || undefined,
                  }
                : offer === "decision" && !r.discussion
                  ? {
                      review: r.group?.reviewing,
                      decisionOnly: true,
                      withdrawn,
                    }
                  : undefined,
            file: base({ ...r, attempt: a.id }) + ".delegate",
            evidence,
            allowFreshReview:
              offer === "policy" &&
              !r.freshReview &&
              !r.discussion &&
              !r.answer &&
              !r.reviewPlan &&
              (!r.child || this.db.run(r.child).status === "completed"),
            resumeCategory:
              offer === "policy"
              ? this.collaboration?.resumeCategory?.(this.db, r, this.cfg)
              : undefined,
            categories:
              (offer === "policy" ||
                (offer === "decision" && !r.discussion)) &&
              r.policy &&
              !(
                r.reviewPlan === "take_over" &&
                !r.group &&
                r.child &&
                this.db.run(r.child).interruption?.recovery?.action ===
                  "take_over"
              )
                ? Object.keys(r.policy.targets)
                : [],
            jobId: id(),
          }
        : undefined,
      trackQuota: !!this.quotas,
      previousAgentSlots:
        !r.parent &&
        r.attempt &&
        r.continuation &&
        (r.exhaustedAt || r.nativeReview === "pending") &&
        s.resume &&
        r.session === s.session &&
        r.architect === s.adapter
          ? read<Outcome>(base(r) + ".done")?.agentSlots
          : undefined,
      preferNativeWait:
        !r.parent &&
        this.quotas &&
        this.handoffs &&
        this.cfg.architect.autoHandoff &&
        this.architects.length === 1
          ? true
          : undefined,
      delegation,
      nativeSubagents: gated?.nativeSubagents,
      agentProgressSummaries:
        !r.parent && this.cfg.architect.agentProgressSummaries
          ? true
          : undefined,
      previousUsage: s.nativeUsage,
      adapter: s.adapter,
      effort: r.parent
        ? undefined
        : s.effortPreference?.adapter === s.adapter
          ? s.effortPreference.level
          : this.cfg.architect.efforts?.[s.adapter],
      model: r.parent ? undefined : (s.model ?? undefined),
      executor,
      session: s.session,
      resume: s.resume,
      instructions,
      timeoutMs: this.cfg.timeoutMs,
      prompt,
    };
    this.db.tx(() => {
      if (r.freshReview === "pending") r.freshReview = "used";
      if (r.nativeReview === "pending") r.nativeReview = "used";
      r.started ??= a.started;
      r.activityAt = a.started;
      r.issue = undefined;
      r.status = "running";
      if (!r.parent && r.attempt) this.supervisor.settle(r);
      if (r.reviewRetry) r.reviewRetry.used = true;
      r.attempt = a.id;
      r.session = s.session;
      r.interruptTimeline = undefined;
      r.inputClosed = undefined;
      r.closedStopAttempt = undefined;
      r.stopForInput = undefined;
      r.closedEndAttempt = undefined;
      r.endForInput = undefined;
      r.interimReply = undefined;
      r.previewReads = undefined;
      r.watchInterrupt = undefined;
      r.progress = undefined;
      r.nativeQuotaRetryAt = undefined;
      r.nativeQuotaWindowMinutes = undefined;
      r.activity = undefined;
      if (!r.parent) {
        r.architect = s.adapter;
        r.timeoutMs = spec.timeoutMs;
        r.interruptAttempt =
          client.capabilities.interrupt && client.capabilities.liveAppend
            ? a.id
            : undefined;
        r.answerReceipt = undefined;
      }
      if (r.parent)
        this.supervisor.arm(
          r,
          a.id,
          a.started,
          this.db.run(r.parent).policy?.supervision,
          spec.timeoutMs,
        );
      if (r.review && r.child) {
        const child = this.db.run(r.child);
        if (r.group?.reviewing === child.id) {
          const { cwd, key } = execution(s, child);
          spec.reviewWorkspace = { cwd, key, isolated: !!child.checkout };
        } else if (child.status === "failed" && child.interruption?.eligible)
          spec.reviewWorkspace = { cwd: s.cwd, key: s.key };
        child.reviewStartedAt ??= a.started;
        record(this.db, r, {
          source: a.id + ":review",
          origin: "daemon",
          kind: "review",
          operation: child.id,
          outcome: "pending",
          text: "Review executor report",
        });
        this.db.put("runs", child);
        this.db.event("delegation.review_started", child.id);
      }
      this.db.put("attempts", a);
      this.db.put("runs", r);
      this.db.event("run.started", r.id);
    });
    return { a, spec, others };
  }
  private sessionRevision(r: Run, s: Subject) {
    if (
      !r.executor ||
      !r.executorSession ||
      !Object.hasOwn(this.cfg.executors, r.executor)
    )
      return;
    const adapter = executors.get(this.cfg.executors[r.executor]);
    if (!adapter.resumable) return;
    return adapter.sessionRevision?.(
      r.executor,
      home,
      r.executorSession,
      s.cwd,
    );
  }
  // Display tail of a delegated child's current attempt, if visible.
  activity(id: string) {
    return activityView(this.db, id);
  }
  observe(r: Run, beforeCheck = false) {
    const current = this.db.run(r.id);
    if (current.attempt !== r.attempt || current.status !== r.status) return;
    // New inputs and cancellation can arrive after the scheduler took its snapshot.
    if (current.cancel) r.cancel = true;
    if (current.notify) r.notify = true;
    r.queuedTurns = current.queuedTurns;
    r.group = current.group;
    r.direction = current.direction;
    r.interrupt = current.interrupt;
    r.inputClosed = current.inputClosed;
    r.closedStopAttempt = current.closedStopAttempt;
    r.stopForInput = current.stopForInput;
    r.closedEndAttempt = current.closedEndAttempt;
    r.endForInput = current.endForInput;
    r.watchInterrupt = current.watchInterrupt;
    r.interimReply = current.interimReply;
    r.interruptTimeline = current.interruptTimeline;
    r.previewReads = current.previewReads;
    const path = base(r),
      a = this.db.get<Attempt>("attempts", r.attempt!);
    if (
      (a.run !== undefined && a.run !== r.id) ||
      (a.packet && a.packet.generation !== a.generation) ||
      (a.generation &&
        (a.generation !== this.db.subject(r.subject).generation ||
          a.run !== r.id))
    )
      return;
    const out = read<Outcome>(path + ".done");
    const sample = read<Quota & { nativeRetryAt?: number }>(path + ".quota");
    const retryAt = sample?.nativeRetryAt;
    if (sample) {
      delete sample.nativeRetryAt;
      // Earlier workers named the refused window only in the structured
      // retry envelope. Never infer it from a general balance or credit gate.
      const only = sample.windows?.length === 1 ? sample.windows[0] : undefined;
      if (
        sample.state === "exhausted" &&
        !sample.creditLimit &&
        retryAt !== undefined &&
        Number.isSafeInteger(retryAt) &&
        retryAt > sample.checkedAt &&
        retryAt - sample.checkedAt <= maxNativeRetryMs &&
        only?.minutes &&
        only.resetsAt &&
        only.resetsAt * 1000 > sample.checkedAt
      )
        only.limited = true;
    }
    let quota = sample;
    if (quota && !r.parent)
      this.quotas?.observe(this.db.subject(r.subject).adapter, quota);
    // A lost attempt may publish a final result after the first reconciliation.
    // Never dispatch a replacement or apply a terminal result twice.
    if (r.status !== "running" && (!this.recovery.awaitingResult(r) || !out))
      return;
    // Ending a turn uses the cancellation every deployed worker honours.
    // Keep r.cancel clear: it would reject the message that runs next.
    const ending =
      !!r.endForInput &&
      r.endForInput.attempt === a.id &&
      r.endForInput.input === r.queuedTurns?.[0] &&
      r.inputClosed === a.id &&
      !r.parent &&
      !r.cancel;
    if ((r.cancel || ending) && !out)
      writeFileSync(path + ".cancel", "", { mode: 0o600 });
    // Signal an approved stop only after it was recorded for this attempt.
    const stopping =
      !!r.stopForInput &&
      r.stopForInput.attempt === a.id &&
      r.stopForInput.input === r.queuedTurns?.[0] &&
      r.inputClosed === a.id &&
      !r.parent &&
      !r.cancel;
    const requestStop = stopping && !out && stoppable(this.db, r);
    if (
      (r.interrupt?.attempt === r.attempt || requestStop) &&
      !r.cancel &&
      !out
    )
      writeFileSync(path + ".interrupt", "", { mode: 0o600 });
    const lost =
      !out && !this.recovery.alive(a) && Date.now() - a.started > 2000;
    this.db.tx(() => {
      const s = execution(this.db.subject(r.subject), r);
      // A revoked offer leaves the correction at the head of the ordinary
      // queue. After signalling, retain the intent until the worker either
      // explicitly revokes its proof or reports how the attempt ended.
      if (
        stopping &&
        !out &&
        !requestStop &&
        (!existsSync(path + ".interrupt") || read(path + ".stoppable") === null)
      ) {
        r.stopForInput = undefined;
        this.db.put("runs", r);
        this.db.event("run.closed_stop", r.id);
      }
      if (!r.parent) {
        const offset = ingest(
          this.db,
          r,
          path + ".work",
          s.adapter,
          a.offset ?? 0,
          !!out || lost,
          a.generation,
          out?.evidenceBytes,
        );
        if (offset !== (a.offset ?? 0)) {
          a.offset = offset;
          this.db.put("attempts", a);
        }
      }
      const unresolved = reconcile(this.db, r, !!out, lost);
      syncTimeline(this.db, r, !!out || lost);
      const receipt =
        (out || r.answer) &&
        read<Record<string, string>>(path + ".inputs")?.[a.id];
      const received = receipt === "completed" || receipt === "interrupted";
      if (!out && r.answer && (received || receipt === "rejected")) {
        const state = received ? "received" : "rejected";
        if (state !== r.answerReceipt) {
          r.answerReceipt = state;
          this.db.put("runs", r);
          this.db.event("run.answer_receipt", r.id);
        }
      }
      const session = read<string>(path + ".session");
      if (session && !a.nativeSession) {
        a.nativeSession = r.session = session;
        this.db.put("attempts", a);
        this.db.put("runs", r);
        this.db.event("run.native_session", r.id);
      }
      const progress = read<{ text: string; at?: number }>(path + ".progress");
      if (
        progress &&
        (r.parent ||
          !a.activity?.persistedAt ||
          !!out ||
          lost ||
          Date.now() - a.activity.persistedAt >= 1000) &&
        (progress.text !== r.progress ||
          (progress.at && progress.at > (r.activityAt ?? 0)))
      ) {
        r.progress = progress.text;
        r.activityAt = Math.max(r.activityAt ?? 0, progress.at ?? Date.now());
        this.db.put("runs", r);
        this.db.event("run.progress", r.id);
      }
      {
        // At an architect deadline drain the bounded file before claiming a
        // notice. A matching result may still be waiting beyond a batch.
        const now = Date.now();
        const deadline =
          !r.parent &&
          !a.activity?.review &&
          now - (a.activity?.lastActivityAt ?? a.started) >=
            (a.architectIdleMs ?? architectIdle());
        const update = track(
          path + ".activity",
          a.activity,
          a.started,
          now,
          !!out || lost,
          beforeCheck || deadline,
          r.parent ? "executor" : "architect",
        );
        if (update) {
          a.activity = update.activity;
          r.activity = summary(update.activity);
          r.activityAt = Math.max(
            r.activityAt ?? 0,
            update.activity.lastActivityAt ?? 0,
          );
          if (r.parent && update.progress && update.activity.lastProgressAt)
            this.supervisor.progress(r, update.activity.lastProgressAt);
          this.db.put("attempts", a);
          this.db.put("runs", r);
          this.db.event("run.activity", r.id);
        }
      }
      if (!r.parent && (out || lost) && a.activity?.open.length && r.activity) {
        // A terminal client frame can omit a tool result. Keep the open
        // evidence for review, but stop presenting it as a live command.
        a.activity.gap = r.activity.gap = true;
        r.activity.current = undefined;
        this.db.put("attempts", a);
        this.db.put("runs", r);
      }
      if (!r.parent) {
        const now = Date.now();
        const retry =
          !out &&
          !lost &&
          !r.cancel &&
          quota?.state === "exhausted" &&
          quota.checkedAt >= a.started &&
          quota.checkedAt <= now &&
          retryAt !== undefined &&
          Number.isSafeInteger(retryAt) &&
          retryAt > now &&
          retryAt - quota.checkedAt <= maxNativeRetryMs
            ? retryAt
            : undefined;
        const limited = retry && quota?.windows?.filter((w) => w.limited);
        const minutes =
          limited && limited.length === 1 ? limited[0].minutes : undefined;
        if (
          r.nativeQuotaRetryAt !== retry ||
          r.nativeQuotaWindowMinutes !== minutes
        ) {
          r.nativeQuotaRetryAt = retry;
          r.nativeQuotaWindowMinutes = minutes;
          r.activityAt = now;
          this.db.put("runs", r);
          this.db.event("run.native_quota_wait", r.id);
        }
        observeWait(this.db, r, a, path, !!out || lost, Date.now());
        this.supervisor.architect(r, a, !!out || lost);
      }
      if (r.parent && (lost || out)) this.supervisor.settle(r);
      if (lost) {
        settlePacket(this.db, r, a, "unknown");
        r.issue = "worker_lost";
        r.clientAlive =
          this.recovery.childGroupAlive(read(path + ".pid")) || undefined;
        return this.sessions.finish(
          this.db,
          r,
          "uncertain",
          r.clientAlive
            ? "Aeolus lost its connection to this run while the client was still running. The client can go on, but nothing more of it is shown here. Confirm only after it has ended."
            : "Worker connection lost. Confirm execution has stopped before releasing the workspace.",
        );
      }
      if (!out) return;
      if (
        out.quotaCheckAt &&
        out.quotaCheckAt >= a.started &&
        out.issue === "generation_failed" &&
        out.error &&
        !out.exhausted &&
        !out.unconfirmed &&
        !r.parent &&
        !r.cancel &&
        r.status === "running" &&
        !s.firstResume &&
        !unresolved &&
        receipt === "interrupted" &&
        a.nativeSession &&
        a.nativeSession === out.nativeSession &&
        !a.activity?.gap &&
        !a.activity?.overflow &&
        this.cfg.architect.autoHandoff &&
        this.handoffs &&
        this.quotas
      ) {
        const proof = this.handoffs.confirmExhaustion(
          this.cfg,
          this.quotas,
          s,
          a.id,
          out.quotaCheckAt,
        );
        if (proof === "checking") return;
        if (proof) {
          out.exhausted = true;
          quota = proof;
        }
      }
      if (
        (out.exhausted ||
          out.nativeReview ||
          r.parent ||
          stopping ||
          ending) &&
        this.recovery.childGroupAlive(read(path + ".pid"))
      ) {
        out.issue = "process_alive";
        out.unconfirmed = true;
        out.error = "Child processes remain. Check the run.";
      }
      if (
        r.resumeFrom &&
        !out.error &&
        (!r.executorSession ||
          a.activity?.session !== r.executorSession ||
          a.activity.gap)
      ) {
        out.unconfirmed = true;
        out.issue = "delivery_unknown";
        out.error =
          "Cannot verify the interrupted session. Check the result before continuing.";
      }
      if (
        stopping &&
        out.issue === "interrupted" &&
        (!received ||
          !a.generation ||
          (out.nativeSession && out.nativeSession !== r.session))
      ) {
        out.issue = "delivery_unknown";
        out.unconfirmed = true;
        out.error =
          "Cannot verify the stopped session. Check the run before continuing.";
      }
      // The worker confirms a cancelled attempt without an issue code. Any
      // other receipt means that its own result or failure came first.
      let ended = false;
      if (
        ending &&
        out.error === "cancelled" &&
        !out.issue &&
        !out.unconfirmed
      ) {
        out.nativeSession ??= a.nativeSession;
        const verified =
          !unresolved &&
          !!a.generation &&
          (out.nativeSession ?? r.session) === r.session;
        const reply = verified && endedReply(out);
        ended = reply === "none" || reply === "report";
        if (ended) out.issue = "interrupted";
        else if (reply !== "question") {
          out.issue = "delivery_unknown";
          out.unconfirmed = true;
          out.error = verified
            ? "The client's last response was not passed on and may be a question. Check the original session before continuing."
            : "Cannot verify the stopped session. Check the run before continuing.";
        }
      }
      r.issue = out.issue;
      if (r.status === "uncertain") {
        r.result = undefined;
        withdraw(this.db, r.id);
        this.db.event("run.reconciled", r.id);
      }
      a.finished = Date.now();
      r.activityAt = a.finished;
      a.usage = out.usage;
      if (a.packet?.stats)
        a.packet.stats.history = historyTotals(path + ".delegate");
      a.commandIds = out.commandIds;
      const confirmed = received && !out.unconfirmed && !unresolved;
      if (a.packet) {
        const status = confirmed
          ? "confirmed"
          : receipt === "rejected"
            ? "rejected"
            : "unknown";
        settlePacket(this.db, r, a, status);
        if (status === "unknown" && !r.cancel && !ended) out.unconfirmed = true;
      } else this.db.put("attempts", a);
      if (r.parent) {
        const options = this.cfg.executors[r.executor!];
        if (
          options &&
          !r.cancel &&
          !out.unconfirmed &&
          !out.issue &&
          !unresolved
        ) {
          const evidence = executors.get(options).observe?.(path + ".service");
          // Truncation can exit cleanly with partial stdout, or with only
          // reasoning and no report at all. Neither permits provider replay.
          if (evidence?.kind === "output_limit") {
            out.error =
              "Executor reached its response output limit. The report is incomplete.";
            r.issue = out.issue = "output_limit";
            a.service = evidence;
            this.db.put("attempts", a);
          } else if (
            r.executorTarget &&
            evidence &&
            (evidence.kind === "success") === !out.error
          ) {
            a.service = evidence;
            this.db.put("attempts", a);
          }
        }
        if (
          r.executorTarget &&
          a.admission &&
          this.routing?.complete(s, r, a.admission, out, a.service)
        )
          return;
      }
      if (out.usage && typeof out.usage === "object") {
        const totals: Record<string, number> = {
          ...(r.usage as Record<string, number>),
        };
        for (const [name, n] of Object.entries(out.usage)) {
          if (typeof n === "number" && Number.isFinite(n))
            totals[name] = (totals[name] ?? 0) + n;
        }
        r.usage = totals;
      }
      if (
        !r.parent &&
        s.resume &&
        out.nativeSession === s.session &&
        out.totals
      ) {
        s.nativeUsage = out.totals;
        this.db.put("subjects", s);
      }
      if (
        !r.parent &&
        a.resume &&
        !s.firstResume &&
        !r.nativeReview &&
        out.resumeFailure &&
        !r.cancel &&
        !out.unconfirmed &&
        !unresolved &&
        receipt === "rejected" &&
        !a.offset &&
        !out.evidenceBytes &&
        !this.recovery.childGroupAlive(read(path + ".pid"))
      ) {
        this.sessions.replace(
          this.db,
          s,
          "Native resume rejected: " + out.resumeFailure,
        );
        this.db.put("subjects", s);
        r.status = "queued";
        this.db.put("runs", r);
        this.db.event("session.replaced", r.id);
        return;
      }
      if (a.generation && confirmed) {
        s.firstResume = undefined;
        s.workRevision = a.workRevision;
        if (out.nativeSession) r.session = s.session = out.nativeSession;
        s.resume = true;
        s.seed = undefined;
        s.nativeUsage = out.totals ?? s.nativeUsage;
        this.db.put("subjects", s);
      }
      const previews = r.previewReads;
      if (previews) {
        r.previewReads = undefined;
        this.db.put("runs", r);
      }
      const replies = out.replies ?? [];
      // An explicitly ended turn carries its last report here instead of
      // completing via finish(), even if it answered no command.
      const report =
        ended && replies.at(-1)?.text === out.result ? replies.length - 1 : -1;
      // Replies posted while the turn ran keep their entries. finish() replaces
      // the notice of an earlier reply unless the run ends without a report.
      const newest = Math.max(
        report,
        replies.findLastIndex((reply) => reply.commandIds.length),
      );
      // The waiting path below owns the entry and the record of a question
      // that other replies followed.
      const asked =
        Number.isSafeInteger(out.questionIndex) &&
        out.questionIndex! >= 0 &&
        out.questionIndex! < replies.length &&
        !!out.question &&
        !out.error &&
        !out.unconfirmed &&
        !unresolved &&
        !r.parent
          ? out.questionIndex
          : undefined;
      for (const [index, reply] of replies.entries()) {
        if (index === asked) continue;
        // Several independent task reviews can share an empty command list.
        record(this.db, r, {
          source: a.id + ":reply:" + (reply.commandIds.join(",") || "background:" + index),
          kind: "report",
          origin: s.adapter,
          text: reply.text,
          owner: a.generation,
          outcome: "reported",
        });
        // Background returns stay in the project conversation.
        const addressed = !!reply.commandIds.length;
        const key = previewKey(a.id, index, reply.text);
        const { at } = reply;
        postReply(
          this.db,
          r,
          {
            id: key,
            text: reply.text,
            commandIds:
              addressed || index !== report ? reply.commandIds : undefined,
            at:
              Number.isSafeInteger(at) && at! >= a.started && at! <= a.finished
                ? at
                : undefined,
          },
          !!r.notify && (addressed || index === report),
        );
        if (!r.parent && index === newest && !previews?.[key])
          notifyReply(this.db, r, key, reply.text);
      }
      if (a.generation && confirmed)
        this.sessions.advance(this.db, s, a.packet?.through);
      if (
        !r.parent &&
        out.exhausted &&
        !s.firstResume &&
        out.error &&
        !r.cancel &&
        !out.unconfirmed &&
        !unresolved
      ) {
        if (
          this.handoffs &&
          this.cfg.architect.autoHandoff &&
          quota?.state === "exhausted" &&
          this.quotas &&
          (a.packet || this.quotas.current(s.adapter).state === "exhausted")
        ) {
          if (out.nativeSession) s.session = out.nativeSession;
          this.db.put("subjects", s);
          if (r.answer && receipt !== "rejected") {
            this.db.answerEntry(r, "You", a.id);
            if (!r.discussion) {
              r.form = undefined;
              r.question = r.questionId = undefined;
            }
          }
          // The report is durable evidence. A later receiver may already
          // know it, so let its cursor decide whether it needs the result.
          if (confirmed && r.child && !r.reviewPlan && !r.group)
            r.review = undefined;
          record(this.db, r, {
            source: a.id + ":quota",
            kind: "interruption",
            origin: s.adapter,
            text: quota.creditLimit
              ? "Model requires usage credits. Verify prior effects."
              : "Quota exhausted. Verify prior effects.",
            outcome: "exhausted",
          });
          r.exhaustedAt = quota.checkedAt;
          r.exhaustedCredit = quota.creditLimit;
          r.continuation ||= receipt !== "rejected";
          r.handoffPending = true;
          r.status = "queued";
          this.db.put("runs", r);
          this.db.event("run.quota_blocked", r.id);
          return;
        }
      }
      if (
        !r.parent &&
        r.review &&
        r.child &&
        !r.cancel &&
        !r.answer &&
        !a.request &&
        confirmed &&
        !out.exhausted &&
        out.error &&
        (out.issue === "generation_failed" || out.issue === "output_limit")
      ) {
        const safe =
          out.issue === "generation_failed" &&
          out.beforeWork === true &&
          r.status === "running" &&
          a.packet?.status === "confirmed" &&
          a.packet.generation === s.generation &&
          a.generation === s.generation &&
          a.nativeSession === out.nativeSession &&
          out.nativeSession === s.session &&
          receipt === "interrupted" &&
          out.commandIds?.length === 1 &&
          out.commandIds[0] === a.id &&
          !out.result &&
          !out.question &&
          !out.delegate &&
          !out.replies?.length &&
          !a.offset &&
          !out.evidenceBytes &&
          !a.activity?.gap &&
          !a.activity?.overflow &&
          !a.activity?.seq &&
          !a.activity?.open.length &&
          !this.recovery.childGroupAlive(read(path + ".pid"));
        return interruptReview(this.db, r, s, safe, out.error);
      }
      if (
        r.answer &&
        !r.cancel &&
        !out.unconfirmed &&
        !unresolved &&
        receipt === "rejected"
      )
        return this.rejectAnswer(r, out.error ?? "CLI rejected the input");
      if (r.answer)
        this.db.answerEntry(
          r,
          receipt === "rejected"
            ? "Not delivered"
            : received
              ? "You"
              : "Verify answer delivery",
          a.id,
        );
      if (
        out.nativeReview === true &&
        !ending &&
        out.error &&
        !out.exhausted &&
        !out.question &&
        !out.delegate &&
        !out.issue &&
        !r.parent &&
        !r.discussion &&
        !r.cancel &&
        !r.interrupt &&
        r.status === "running" &&
        confirmed &&
        a.packet?.status === "confirmed" &&
        receipt === "completed"
      ) {
        r.form = undefined;
        r.question = r.questionId = undefined;
        return nativeReview(this.db, r, s);
      }
      const pending =
        r.discussion && r.question
          ? { question: r.question, form: r.form }
          : undefined;
      r.discussion = undefined;
      r.form = undefined;
      r.question = r.questionId = undefined;
      r.continuation = undefined;
      r.withheldProposal = undefined;
      const takeOver = r.reviewPlan === "take_over";
      if (!r.group?.reviewing) r.reviewPlan = undefined;
      r.reviewRetry = undefined;
      r.review = undefined;
      if (out.unconfirmed || unresolved) {
        r.issue ??= "delivery_unknown";
        return this.sessions.finish(
          this.db,
          r,
          "uncertain",
          out.error ||
            "Unable to confirm that execution stopped. Check the run.",
        );
      }
      if (!r.parent) {
        if (!out.error) {
          if (out.nativeSession) r.session = s.session = out.nativeSession;
          s.nativeUsage = out.totals;
          s.resume = true;
          s.firstResume = undefined;
          s.turns++;
          s.context = out.context;
          s.seed = undefined;
        } else if (ended && !s.resume && out.nativeSession) {
          // The interrupted request stays unconfirmed in the work history.
          s.session = out.nativeSession;
          s.resume = true;
        } else if (!s.resume && (r.cancel || ended))
          this.sessions.replace(this.db, s, "Cancelled initial attempt");
        this.db.put("subjects", s);
      }
      // An already published result wins over a late cancellation request.
      // Cancellation still suppresses every subsequent handoff.
      if (r.cancel && (r.group || out.error || out.question || out.delegate))
        return this.end(
          r,
          "cancelled",
          out.delegate
            ? "Delegation cancelled"
            : out.question
              ? "Cancelled"
              : // The partial text already has an entry among the replies.
                replies.some((reply) => reply.text === out.result)
                ? "Cancelled"
                : out.result || "Cancelled",
        );
      if (ended)
        return this.sessions.finish(
          this.db,
          r,
          "cancelled",
          "Ended with its background work to send the next message.",
        );
      if (stopping && out.issue === "interrupted" && confirmed)
        return this.sessions.finish(
          this.db,
          r,
          "cancelled",
          "Stopped to send a correction.",
        );
      if (out.error) {
        if (r.parent)
          r.interruption = this.recovery.interruption(r, {
            error: out.error,
            workspaceChanged: out.workspaceChanged,
            report: out.result,
            established:
              out.issue === "launch_failed" ? "not_started" : undefined,
            unconfirmed: out.unconfirmed,
            activity: a.activity,
            workspace: s.key,
            resumable: !!r.executorSession,
            native: this.sessionRevision(r, s),
            generation: s.generation,
          });
        return this.end(r, "failed", out.error);
      }
      if (pending && !r.cancel) {
        r.question = pending.question;
        r.form = pending.form;
        r.questionId = id();
        const explanation = out.delegate
          ? "Delegation withheld during discussion."
          : [out.questionContext, out.question || out.result]
              .filter(Boolean)
              .join("\n\n");
        return this.sessions.finish(
          this.db,
          r,
          "waiting",
          explanation + "\n\nDecision still pending\n" + r.question,
          out.commandIds,
        );
      }
      if (takeOver && out.delegate && !r.parent && !r.group?.reviewing) {
        r.questionId = id();
        r.question =
          "The architect requested delegation after taking over. Allow a new assignment or revise the request?";
        return this.sessions.finish(
          this.db,
          r,
          "waiting",
          r.question,
          undefined,
          undefined,
          "daemon",
        );
      }
      // An attempt launched before the switch can still propose new work.
      // Nothing starts; the conversation continues without the user.
      const withheld =
        !r.parent && out.delegate
          ? this.collaboration?.withheld?.(s, out.delegate, !!r.group)
          : undefined;
      if (withheld === "review")
        return this.collaboration!.correctWithheld!(this.db, r);
      if (withheld === "fresh") {
        r.withheldProposal = true;
        r.continuation = true;
        r.status = "queued";
        this.db.put("runs", r);
        this.db.event("delegation.withheld", r.id);
        return;
      }
      if (r.group && !out.question) {
        if (!this.collaboration?.reviewBatch)
          return this.end(
            r,
            "failed",
            "Delegation disabled while jobs remain.",
          );
        if (this.collaboration.reviewBatch(this.db, r, out, this.cfg)) return;
      }
      if (!r.parent && out.delegate) {
        if (!this.collaboration)
          return this.end(r, "failed", "Executor not configured");
        return this.collaboration.delegate(
          this.db,
          r,
          out.delegate,
          this.cfg,
          this.routing?.revision,
        );
      }
      if (
        !r.parent &&
        !r.cancel &&
        !takeOver &&
        !r.freshReview &&
        confirmed &&
        out.resumeDeclined &&
        out.question &&
        !out.replies?.length &&
        this.collaboration &&
        (!r.child || this.db.run(r.child).status === "completed")
      ) {
        r.freshReview = "pending";
        r.continuation = true;
        r.status = "queued";
        this.db.put("runs", r);
        this.db.event("delegation.fresh_review", r.id);
        return;
      }
      if (!r.parent && out.question) {
        r.stopForInput = r.endForInput = undefined;
        // A question shown while the turn ran keeps its entry and gets the
        // answer address there. A provisional preview never lends its ID.
        const text = questionText(out);
        const preview = settledPreview(
          previews,
          a.id,
          asked ?? replies.length,
          text,
        );
        const shown =
          preview && posted(this.db, r.subject, preview.id)
            ? preview
            : undefined;
        if (out.questionContext)
          this.sessions.questionContext(
            this.db,
            r,
            s,
            out.questionContext,
            out.commandIds,
            !!shown,
          );
        r.questionId = id();
        r.question = out.question;
        r.form = out.form;
        return this.sessions.finish(
          this.db,
          r,
          "waiting",
          out.question,
          undefined,
          undefined,
          undefined,
          shown && { ...shown, text },
        );
      }
      if (r.parent) this.end(r, "completed", out.result);
      else
        this.sessions.finish(
          this.db,
          r,
          "completed",
          out.result,
          out.commandIds,
          out.summary,
          undefined,
          settledPreview(previews, a.id, out.replies?.length ?? 0, out.result),
        );
    });
  }
}
