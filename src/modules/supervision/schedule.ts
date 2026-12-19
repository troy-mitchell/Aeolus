// Deterministic next-check calculation for one attempt. Every
// function takes the current time explicitly. Callers persist the result
// together with the decision that produced it.

import type { AttemptActivity } from "../../contracts/activity.ts";
import {
  minute,
  type Decision,
  type Policy,
} from "../../contracts/supervision.ts";

export { defaults } from "../../contracts/supervision.ts";
const backoff = [5, 10, 20, 40, 60].map((n) => n * minute);

// A quiet architect tool gets one informational notice. Eligibility
// follows the most recent open step, even when parallel calls settle in
// a different order. A new observation retires the previous notice.
export function quietStep(
  activity: AttemptActivity | undefined,
  activityAt: number | undefined,
  idleMs: number,
  now: number,
) {
  const step = activity?.open.at(-1);
  if (!activity || activity.overflow || (step && !step.seq)) return;
  // Zero is reserved for a quiet turn between tools, including startup.
  if (!step && (activity.gap || !activityAt)) return;
  const since = Math.max(
    step?.at ?? 0,
    activity.lastActivityAt ?? 0,
    activityAt ?? 0,
  );
  if (now < since + idleMs) return;
  return { step, since, seq: step?.seq ?? 0 };
}

export type Supervision = {
  v: 1;
  attempt: string;
  idleMs: number;
  deferralLimit: number;
  startedAt: number;
  // Captured at launch, even if the operator edits the configuration later.
  hardLimitMs?: number;
  lastProgressAt: number;
  excessMs?: number;
  quietFloor?: number;
  // Increments once per effective progress event.
  progressSeq: number;
  // A first check planned at delegation. A floor until it passes.
  plannedAt?: number;
  // An accepted deferral. Effective progress invalidates it.
  deferredAt?: number;
  // An accepted `continue`. The next ordinary check counts from here.
  continuedAt?: number;
  checkAt?: number;
  checkReason?: "idle" | "planned" | "deferred" | "continue" | "retry";
  // Increments whenever checkAt changes meaning. Binds inspection claims.
  revision: number;
  deferrals: number;
  // Earlier versions paused permanently at the limit. Re-arm on recovery.
  paused?: boolean;
  reason?: string;
  // An unanswered diagnostic stays at one address across restarts.
  pending?: {
    id: string;
    binding: string;
    question?: string;
    progressSeq: number;
    revision: number;
  };
  inspection?: {
    id: string;
    revision: number;
    progressSeq: number;
    claimedAt: number;
    owner: string;
  };
  last?: { at: number; decision: Decision["decision"]; reason?: string };
  failures: number;
  unavailable?: { reason: string; retryAt: number };
};

export function arm(
  attempt: string,
  policy: Policy,
  startedAt: number,
  plannedMs?: number,
): Supervision {
  return recompute({
    v: 1,
    attempt,
    idleMs: policy.idleMs,
    deferralLimit: policy.deferralLimit,
    startedAt,
    lastProgressAt: startedAt,
    progressSeq: 0,
    plannedAt: plannedMs === undefined ? undefined : startedAt + plannedMs,
    revision: 0,
    deferrals: 0,
    failures: 0,
  });
}

function recompute(s: Supervision): Supervision {
  const before = [s.checkAt, s.checkReason];
  const ordinary = Math.max(s.lastProgressAt, s.continuedAt ?? 0) + s.idleMs;
  if (s.paused || s.pending) {
    s.checkAt = s.checkReason = undefined;
  } else if (s.deferredAt !== undefined) {
    // Replace the ordinary deadline. Never take the earlier of the two.
    s.checkAt = s.deferredAt;
    s.checkReason = "deferred";
  } else if (s.plannedAt !== undefined && s.plannedAt >= ordinary) {
    s.checkAt = s.plannedAt;
    s.checkReason = "planned";
  } else {
    s.checkAt = ordinary;
    s.checkReason =
      s.continuedAt !== undefined && s.continuedAt >= s.lastProgressAt
        ? "continue"
        : "idle";
  }
  if (s.checkAt !== undefined && s.deferrals >= s.deferralLimit && s.last) {
    // Long silent operations retain a deadline. Avoid buying an inspection
    // on every short idle interval after the first escalation.
    const floor = s.last.at + Math.max(s.idleMs, 60 * minute);
    if (s.checkAt < floor) {
      s.checkAt = floor;
      s.checkReason = "retry";
    }
  }
  if (
    s.checkAt !== undefined &&
    s.unavailable &&
    s.unavailable.retryAt > s.checkAt
  ) {
    s.checkAt = s.unavailable.retryAt;
    s.checkReason = "retry";
  }
  if (before[0] !== s.checkAt || before[1] !== s.checkReason) s.revision++;
  return s;
}

export function quietThreshold(s: Supervision) {
  return Math.max(
    s.lastProgressAt + s.idleMs,
    s.plannedAt ?? 0,
    s.deferredAt ?? 0,
    s.quietFloor ?? 0,
  );
}

// Effective progress at `at`. Duplicates and older evidence change nothing.
export function progress(s: Supervision, at: number) {
  if (at <= s.lastProgressAt) return s;
  const excess = at - quietThreshold(s);
  if (excess > 0) s.excessMs = (s.excessMs ?? 0) + excess;
  s.quietFloor = undefined;
  s.lastProgressAt = at;
  s.progressSeq++;
  s.deferredAt = undefined;
  s.continuedAt = undefined;
  s.deferrals = 0;
  s.paused = undefined;
  s.pending = undefined;
  s.reason = undefined;
  s.unavailable = undefined;
  s.failures = 0;
  // A claim tied to older evidence is now stale.
  s.inspection = undefined;
  return recompute(s);
}

export function due(s: Supervision, now: number) {
  return !s.inspection && s.checkAt !== undefined && now >= s.checkAt;
}

export function claim(s: Supervision, id: string, now: number, owner: string) {
  s.inspection = {
    id,
    revision: s.revision,
    progressSeq: s.progressSeq,
    claimedAt: now,
    owner,
  };
  return s;
}

// The claim must still describe the same evidence and deadline.
export function current(s: Supervision, inspection: string) {
  return (
    s.inspection?.id === inspection &&
    s.inspection.revision === s.revision &&
    s.inspection.progressSeq === s.progressSeq
  );
}

function consumePlan(s: Supervision, now: number) {
  s.quietFloor = quietThreshold(s);
  if (s.plannedAt !== undefined && s.plannedAt <= now) s.plannedAt = undefined;
}

// The inspection could not run or returned nothing usable.
export function unavailable(s: Supervision, reason: string, now: number) {
  s.inspection = undefined;
  s.failures++;
  const delay = backoff[Math.min(s.failures, backoff.length) - 1];
  s.unavailable = { reason, retryAt: now + delay };
  consumePlan(s, now);
  return recompute(s);
}

export function resumeLegacy(s: Supervision, now: number) {
  if (!s.paused || s.pending || s.inspection) return false;
  s.paused = undefined;
  s.continuedAt ??= s.last?.at ?? now;
  recompute(s);
  return true;
}

// Return false exactly once per quiet stretch, at the reminder threshold.
export function decide(
  s: Supervision,
  d: Decision,
  now: number,
  binding?: string,
) {
  const address = s.inspection?.id;
  s.inspection = undefined;
  s.unavailable = undefined;
  s.failures = 0;
  consumePlan(s, now);
  s.last = { at: now, decision: d.decision, reason: d.reason };
  if (d.decision === "continue" || d.decision === "defer") {
    s.deferrals++;
    s.deferredAt = d.decision === "defer" ? d.at : undefined;
    s.continuedAt = d.decision === "continue" ? now : undefined;
    s.reason = d.reason;
  } else {
    // Keep the same question until the user responds or fresh progress
    // invalidates it. The dispatcher continues observing the child.
    if (address && binding)
      s.pending = {
        id: address,
        binding,
        progressSeq: s.progressSeq,
        revision: s.revision,
        question: d.decision === "needs_user" ? d.question : undefined,
      };
    s.deferredAt = undefined;
    s.continuedAt = now;
    s.reason = d.reason;
  }
  const notify =
    (d.decision === "continue" || d.decision === "defer") &&
    s.deferrals === s.deferralLimit;
  recompute(s);
  if (s.pending) s.pending.revision = s.revision;
  return !notify;
}

export function answered(s: Supervision, now: number) {
  s.pending = undefined;
  s.continuedAt = now;
  return recompute(s);
}

// A claim left by an earlier daemon process cannot finish. Release it
// without applying anything and allow one catch-up after backoff.
export function abandon(s: Supervision, owner: string, now: number) {
  if (!s.inspection || s.inspection.owner === owner) return false;
  unavailable(s, "Previous inspection interrupted by a daemon restart", now);
  return true;
}
