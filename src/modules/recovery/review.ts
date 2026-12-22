import { id } from "../../core/config.ts";
import type { Run, Store, Subject } from "../../core/db.ts";
import { finish } from "../sessions/index.ts";
import { record } from "../sessions/work.ts";
import { execution } from "../worktrees/index.ts";
import { settled } from "./group.ts";
import { fingerprint } from "./workspace.ts";

// The command was already consumed. Keep its session, review obligations
// and held turns, and ask for a reconciliation rather than another copy
// of the user request. The ordinary continuation flag also protects older
// writers from delivering the original request again.
export function nativeReview(db: Store, r: Run, s: Subject) {
  if (
    r.nativeReview ||
    !r.attempt ||
    !r.generation ||
    r.generation !== s.generation ||
    r.session !== s.session ||
    r.architect !== s.adapter ||
    !s.resume
  ) {
    r.questionId = id();
    r.question =
      "Native background work still needs verification. Check existing work and continue, give new guidance or cancel?";
    return finish(db, r, "waiting", r.question, undefined, undefined, "daemon");
  }
  r.nativeReview = "pending";
  r.continuation = true;
  r.status = "queued";
  r.progress =
    "Native background work ended before review. Checking partial results.";
  record(db, r, {
    source: r.attempt + ":native-review",
    origin: "daemon",
    kind: "interruption",
    outcome: "failed",
    text: r.progress,
  });
  db.put("runs", r);
  db.event("run.native_review", r.id);
}

function reviewedWorkspace(db: Store, r: Run, s: Subject) {
  if (
    !r.review ||
    !r.child ||
    !s.generation ||
    s.id !== r.subject ||
    r.generation !== s.generation ||
    s.session !== r.session ||
    s.adapter !== r.architect ||
    !s.resume ||
    r.cancel ||
    r.parent
  )
    return;
  const row = db.db.prepare("SELECT body FROM runs WHERE id=?").get(r.child);
  if (!row) return;
  const child: Run = JSON.parse(String(row.body));
  if (
    child.id !== r.child ||
    child.parent !== r.id ||
    child.subject !== r.subject ||
    !settled(child) ||
    (r.group &&
      (r.group.reviewing !== child.id ||
        !r.group.jobs.includes(child.id) ||
        child.member?.review !== "reviewing"))
  )
    return;
  return fingerprint(execution(s, child));
}

function pause(db: Store, r: Run, reason: string) {
  r.reviewRetry = undefined;
  r.questionId = id();
  r.question =
    "Architect review interrupted. " +
    reason +
    " Continue the review after checking existing work, give new guidance or cancel?";
  finish(db, r, "waiting", r.question, undefined, undefined, "daemon");
}

// Called in the receipt transaction. Keep the original report, direction and
// batch cursor. The executor has already settled and must never be launched here.
export function interruptReview(
  db: Store,
  r: Run,
  s: Subject,
  beforeWork: boolean,
  error: string,
) {
  const workspace = beforeWork && !r.reviewRetry && reviewedWorkspace(db, r, s);
  if (!workspace || !r.attempt || !r.child) return pause(db, r, error);
  r.reviewRetry = {
    job: r.child,
    attempt: r.attempt,
    after: Date.now() + 5000,
    workspace,
  };
  r.status = "queued";
  r.progress =
    "Review interrupted before work began. Retrying the review once in 5 seconds.";
  record(db, r, {
    source: r.attempt + ":review-interrupted",
    origin: "daemon",
    kind: "interruption",
    operation: r.child,
    outcome: "failed",
    text: error,
  });
  db.put("runs", r);
  db.event("delegation.review_retry", r.id);
}

// Queuing releases the writer claim. Check the reviewed checkout and the
// active binding again after the delay, including across a daemon restart.
export function reviewReady(db: Store, r: Run, s: Subject) {
  const retry = r.reviewRetry;
  if (retry === undefined) return true;
  if (
    retry?.used === true &&
    retry.job === r.child &&
    r.attempt !== retry.attempt
  )
    return true;
  if (
    !retry ||
    retry.used !== undefined ||
    retry.attempt !== r.attempt ||
    retry.job !== r.child ||
    !Number.isSafeInteger(retry.after) ||
    retry.after <= 0
  ) {
    pause(db, r, "The pending review could not be verified.");
    return false;
  }
  if (retry.after > Date.now()) return false;
  if (retry.workspace && retry.workspace === reviewedWorkspace(db, r, s))
    return true;
  pause(db, r, "The review binding or workspace changed during recovery.");
  return false;
}
