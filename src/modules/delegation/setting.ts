import { existsSync, rmSync, writeFileSync } from "node:fs";
import type { Outcome } from "../../contracts/architect.ts";
import type { Interruption } from "../../contracts/supervision.ts";
import type { Run, Store, Subject } from "../../core/db.ts";

// The per-conversation delegation switch. The subject record holds only
// `delegation: "off"`; a missing or malformed value follows delegation.yaml.
// The switch never changes a run's captured policy or the native binding key.
// It is applied at each architect attempt as replacement guidance and tools.

// Ordinary work keeps the native client's capabilities. Decision-only
// batch reviews and user restrictions still take precedence.
const nativeWork =
  "You remain the architect. Own the design, interfaces, task split, integration, review and final verification. Actively use available native subagents for focused, independent work. Give each a clear scope and acceptance check. Parallelize disjoint work, avoid competing writes and verify the results yourself. Use the client's default reasoning effort for each subagent. Omit model and effort overrides. Respect user and project restrictions. If native subagents are unavailable or the task is trivial, proceed directly.";

export const noAssignments =
  "No Aeolus assignments. Own design, review and verification as architect. Use available native subagents at default reasoning effort for independent work when permitted. Avoid competing writes.";

// Neither notice may start with the generated "# Delegation rules" heading.
export const offNotice =
  "Only Aeolus executor delegation is off for this conversation. This replaces earlier Aeolus delegation instructions, including mandatory assignments and previous Aeolus guidance to work alone. Do not request Aeolus assignments. " +
  nativeWork;
export const offReviewNotice =
  "Aeolus executor delegation is off. Review only the returned job. No new assignment or revision is available. Leave other jobs to their own reviews.";
export const offReviewDirection =
  "The user turned off Aeolus executor assignments. Own this review. Do not propose a new assignment or revision. Check only this job while a batch remains open.\n";
// Replies of the assignment tool after the switch turned off mid-turn.
export const offDeclined =
  offNotice + " Continue the work now. Do not ask to re-enable assignments.";
export const offReviewDeclined =
  "Delegation was turned off for this conversation by the user. Record only the decision for this job with jobs: []. Leave other jobs to their own reviews.";
// The correction for a batch review proposal that still carries jobs.
export const offReviewCorrection =
  "Delegation is off for this conversation. Record only the decision for this job with jobs: [].";
// The next attempt's direction after a withheld proposal.
export const withheldOff =
  "Your proposed assignment was not started. Continue its work now, using available native subagents at default effort for independent parts.";
export const withheldOn =
  "Delegation is available again. Your earlier proposed assignment was not started. Propose it again if it is still appropriate.";
// The result of a delegated job withdrawn before its first launch.
export const withdrawnResult =
  "Withdrawn before it started: delegation was turned off for this conversation. Nothing ran.";
export const withdrawnReview =
  "The delegated job was withdrawn before it started because the user turned delegation off for this conversation. Nothing ran, so it has no effects to inspect.\n";
export const withdrawnDirection =
  "Take over this task now. Use available native subagents at default effort for independent parts and verify the outcome.\n";
export const withdrawnBatchDirection =
  "This job was withdrawn before it started. Inspect prior evidence to avoid repeating work. Complete only this task yourself and run the relevant checks. Reject the empty worker result with jobs: [] and evidence. Set review.completedByArchitect to true only if you completed and verified the task. Otherwise omit it and report the blocker. Dependent tasks will be skipped.\n";

export function delegationOff(s: Pick<Subject, "delegation">) {
  return s.delegation === "off";
}

// The fields an attempt passes to the adapter and the MCP tool.
// "policy" keeps today's behavior, "decision" allows only the decision for
// the returned batch job, and undefined offers no assignment tool.
export type Offer = "policy" | "decision" | undefined;
export function launchGuidance(
  policy: string | undefined,
  delegation: boolean,
  s: Pick<Subject, "delegation">,
  reviewing?: string,
): { instructions?: string; delegation: boolean; offer: Offer } {
  if (!delegationOff(s))
    return { instructions: policy, delegation, offer: policy ? "policy" : undefined };
  if (policy && reviewing)
    return {
      instructions: policy + "\n\n" + offReviewNotice,
      delegation,
      offer: "decision",
    };
  return { instructions: offNotice, delegation: false, offer: undefined };
}

// A decision on the returned batch job is still recorded while off. Any
// proposal that would start new work is withheld: a run with a batch is
// corrected to a decision alone, any other run continues by itself.
export function withheld(
  s: Pick<Subject, "delegation">,
  task: NonNullable<Outcome["delegate"]>,
  grouped: boolean,
): "review" | "fresh" | undefined {
  if (!delegationOff(s) || (task.batch && !task.batch.jobs?.length)) return;
  return grouped ? "review" : "fresh";
}
export const continuationDirection = (s: Pick<Subject, "delegation">) =>
  delegationOff(s) ? withheldOff : withheldOn;

// Advisory marker beside an attempt's outbox. The assignment tool of an
// attempt launched before the switch declines new work while it exists.
// The dispatcher's result handling stays the durable decision.
const marker = (file: string) => file + ".off";
export const switchedOff = (file: string) => existsSync(marker(file));
export function markSwitch(file: string, off: boolean) {
  try {
    if (off) writeFileSync(marker(file), "", { mode: 0o600 });
    else rmSync(marker(file), { force: true });
  } catch {
    // A missing marker degrades to the dispatcher's backstop.
  }
}

// Jobs of the subject that were never launched. A child with an attempt
// record has started, including one waiting for quota after a launch.
export function withdrawable(db: Store, subject: string) {
  const jobs: Run[] = [];
  for (const parent of db.active()) {
    if (parent.parent || parent.subject !== subject || parent.cancel) continue;
    const ids = parent.group
      ? parent.group.jobs
      : parent.status === "delegated" && parent.child
        ? [parent.child]
        : [];
    for (const job of ids) {
      const child = db.run(job);
      if (
        child.parent === parent.id &&
        child.subject === subject &&
        !child.cancel &&
        !child.attempt &&
        (child.status === "queued" || child.status === "waiting_quota") &&
        (parent.group ? !!child.member && !child.member.review : !child.member)
      )
        jobs.push(child);
    }
  }
  return jobs;
}
// Unsettled jobs of the subject that have started and will finish.
export function running(db: Store, subject: string) {
  return db
    .active()
    .filter((r) => r.parent && r.subject === subject && r.attempt).length;
}
export function switchSummary(running: number, withdrawn: number) {
  if (!running && !withdrawn) return;
  return (
    "Delegation turned off. " +
    [
      running && `${running} ${running === 1 ? "job was" : "jobs were"} in progress`,
      withdrawn && `${withdrawn} unstarted ${withdrawn === 1 ? "job was" : "jobs were"} withdrawn`,
    ]
      .filter(Boolean)
      .join(", ") +
    "."
  );
}
// Older switch receipts predate the typed flag. Only the daemon can
// establish that a job never launched.
function withdrawn(stop?: Interruption) {
  return (
    stop?.established === "not_started" &&
    (stop.withdrawn === true ||
      (stop.withdrawn === undefined && stop.error === withdrawnResult))
  );
}
export function withdrawnJob(job: Run) {
  return (
    job.status === "failed" &&
    !job.attempt &&
    !job.cancel &&
    withdrawn(job.interruption)
  );
}
// A withdrawn job is a request for the architect to do work in the
// original workspace. Drain real reviews before releasing that workspace.
// The failed worker itself can never satisfy a dependency.
export function takeoverReady(db: Store, parent: Run, job: Run) {
  const group = parent.group;
  if (
    !group ||
    !withdrawnJob(job) ||
    !job.member ||
    job.parent !== parent.id ||
    job.subject !== parent.subject ||
    !group.jobs.includes(job.id)
  )
    return false;
  return (
    group.jobs.every((id) => id === job.id || withdrawnJob(db.run(id))) &&
    job.member.after.every((id) => {
      const prior = db.run(id);
      return (
        prior.parent === parent.id &&
        prior.subject === parent.subject &&
        ((prior.member?.review === "accepted" &&
          prior.status === "completed") ||
          (prior.member?.review === "rejected" &&
            prior.member.completedByArchitect === true &&
            withdrawnJob(prior)))
      );
    })
  );
}

export function withdrawnReport(review?: string) {
  try {
    return withdrawn(JSON.parse(review ?? "")?.interruption);
  } catch {
    return false;
  }
}

// Returns true when the stored record changed. The caller owns the
// transaction; the event is written with the record.
export function configure(
  db: Store,
  s: Subject,
  body: Record<string, unknown>,
) {
  if (
    Object.keys(body).some((k) => k !== "requestId" && k !== "delegation") ||
    (body.delegation !== "off" && body.delegation !== "inherit")
  )
    throw Error("Unknown conversation setting");
  if (body.delegation === "off") {
    if (s.delegation === "off") return false;
    s.delegation = "off";
  } else {
    if (!Object.hasOwn(s, "delegation")) return false;
    delete s.delegation;
  }
  db.put("subjects", s);
  db.event("subject.configured", s.id);
  return true;
}
