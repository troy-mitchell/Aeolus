// Daemon-owned inactivity checks for delegated children. The dispatcher
// arms a child at its actual start, reports effective progress and calls
// tick after reconciling every running attempt. Inspections run outside
// transactions and apply at most one decision to the claim that asked.
import { id } from "../../core/config.ts";
import type { Run, Store } from "../../core/db.ts";
import { publish, withdraw } from "../../core/inbox.ts";
import {
  defaults,
  minute,
  type Decision,
  type Policy,
} from "../../contracts/supervision.ts";
import {
  abandon,
  arm,
  claim,
  current,
  decide,
  due,
  progress,
  unavailable,
  type Supervision,
} from "./schedule.ts";

export type InspectionRequest = {
  child: Run;
  parent: Run;
  supervision: Supervision;
  signal: AbortSignal;
};
// Returns a validated decision, or throws when no inspection was possible.
export type Inspector = (request: InspectionRequest) => Promise<Decision>;
// Applies stop proposals and user questions inside the decision's
// transaction. Continue and defer need nothing beyond the schedule.
export type Applier = (child: Run, parent: Run, decision: Decision) => void;

const concurrency = 2;
const unsupported = "Restricted inspection is not available";

export class Supervisor {
  // Claims carry the daemon process that made them, so a restart can
  // release claims it can no longer finish.
  readonly owner = id();
  // Re-read pending worker evidence before a claim or a decision. The
  // dispatcher owns the read and settlement, outside our transaction.
  reconcile?: (child: Run) => void;
  inspect?: Inspector;
  apply?: Applier;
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
    this.dirty = true;
  }

  // The attempt ended. Its review notice no longer applies. Call inside
  // the transaction that settles the attempt.
  settle(child: Run) {
    if (child.attempt) withdraw(this.db, notice(child.attempt));
    this.running.get(child.id)?.abort();
    this.dirty = true;
  }

  // Release claims left by an earlier daemon process. One catch-up
  // inspection may follow after the first backoff interval.
  recover(now = this.clock()) {
    this.db.tx(() => {
      for (const r of this.db.active()) {
        if (!r.parent || !r.supervision) continue;
        if (abandon(r.supervision, this.owner, now)) {
          this.db.put("runs", r);
          this.db.event("run.supervision", r.id);
        }
      }
    });
    this.dirty = true;
  }

  // Cheap when nothing is due: one comparison with a cached deadline.
  tick(now = this.clock()) {
    if (this.disposed) return;
    if (this.dirty) {
      this.next = undefined;
      for (const r of this.db.active()) {
        const s = r.supervision;
        if (!eligible(r) || s!.inspection || s!.checkAt === undefined) continue;
        this.next = Math.min(this.next ?? Infinity, s!.checkAt);
      }
      this.dirty = false;
    }
    if (this.next === undefined || now < this.next) return;
    this.dirty = true;
    for (const r of this.db.active()) {
      if (this.running.size >= concurrency) break;
      if (eligible(r) && due(r.supervision!, now)) {
        this.reconcile?.(r);
        this.begin(r.id, now);
      }
    }
  }

  private begin(child: string, now: number) {
    const claimed = this.db.tx(() => {
      const r = this.db.run(child);
      const s = r.supervision;
      if (!eligible(r) || r.cancel || !due(s!, now)) return;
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
      return { r, parent, inspection: s!.inspection!.id };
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
      });
    } catch (e) {
      settled = Promise.reject(e);
    }
    settled
      .then(
        (decision) => this.finish(child, claimed.inspection, decision),
        (e) => this.finish(child, claimed.inspection, undefined, e),
      )
      .finally(() => {
        if (this.running.get(child) === controller) this.running.delete(child);
        this.dirty = true;
      });
  }

  private finish(
    child: string,
    inspection: string,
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
    this.reconcile?.(pending);
    const now = this.clock();
    this.db.tx(() => {
      const r = this.db.run(child);
      const s = r.supervision;
      // Progress, completion, cancellation or a newer claim make it stale.
      if (!s || !current(s, inspection)) return;
      const parent = r.parent && this.db.run(r.parent);
      if (!eligible(r) || r.cancel || !parent || !bound(parent, r)) {
        s.inspection = undefined;
        this.db.put("runs", r);
        return;
      }
      if (!decision)
        unavailable(
          s,
          error instanceof Error
            ? error.message.slice(0, 200)
            : "Inspection failed",
          now,
        );
      else if (decision.decision === "defer" && decision.at <= now)
        unavailable(s, "Deferred check is already due", now);
      else {
        if (!decide(s, decision, now)) this.paused(r, s, now);
        if (
          decision.decision === "investigate_stop" ||
          decision.decision === "needs_user"
        )
          this.apply?.(r, parent, decision);
      }
      this.db.put("runs", r);
      this.db.event("run.supervision", r.id);
    });
  }

  // Automatic checks stop after repeated quiet deferrals. Ask for one
  // review. The executor keeps running and new progress resumes checks.
  private paused(r: Run, s: Supervision, now: number) {
    const quiet = Math.round((now - s.lastProgressAt) / minute);
    publish(this.db, {
      id: id(),
      source: notice(s.attempt),
      subject: r.subject,
      kind: "review",
      text:
        "Executor quiet for " +
        quiet +
        " minutes after " +
        s.deferrals +
        " checks. Automatic checks paused. Review or cancel the job.",
    });
  }

  dispose() {
    this.disposed = true;
    for (const controller of this.running.values()) controller.abort();
    this.running.clear();
  }
}

const notice = (attempt: string) => "supervision:" + attempt;

function bound(parent: Run, child: Run) {
  return (
    parent.status === "delegated" &&
    !parent.cancel &&
    parent.child === child.id &&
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
