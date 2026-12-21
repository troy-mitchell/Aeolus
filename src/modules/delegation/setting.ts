import { existsSync, rmSync, writeFileSync } from "node:fs";
import type { Outcome } from "../../contracts/architect.ts";
import type { Run, Store, Subject } from "../../core/db.ts";

// The per-conversation delegation switch. The subject record holds only
// `delegation: "off"`; a missing or malformed value follows delegation.yaml.
// The switch never changes a run's captured policy or the native binding key.
// It is applied at each architect attempt as replacement guidance and tools.

// Neither notice may start with the generated "# Delegation rules" heading.
export const offNotice =
  "Delegation is off for this conversation by the user's setting. This replaces any earlier delegation rules in this conversation, including required delegation. Do all work yourself: investigation, implementation and the relevant checks. No assignment tool is available. If the user asks you to delegate, say that delegation is off in this conversation's settings.";
export const offReviewNotice =
  "Delegation is off for this conversation by the user's setting. Record only the decision for the returned job. No new assignment or revision is available. Complete any remaining work yourself, including the relevant checks.";
export const offReviewDirection =
  "The user turned delegation off for this conversation. Review this result yourself. No new assignment or revision is available. Finish any remaining work yourself and run the relevant checks.\n";
// Replies of the assignment tool after the switch turned off mid-turn.
export const offDeclined =
  "Delegation was turned off for this conversation by the user. Do this work yourself now, including the relevant checks. Do not ask the user to turn delegation on.";
export const offReviewDeclined =
  "Delegation was turned off for this conversation by the user. Record only the decision for this job with jobs: [], then complete any remaining work yourself.";
// The correction for a batch review proposal that still carries jobs.
export const offReviewCorrection =
  "Delegation is off for this conversation. Record only the decision for this job with jobs: [].";
// The next attempt's direction after a withheld proposal.
export const withheldOff =
  "Delegation is off for this conversation. Your proposed assignment was not started. Do that work yourself now, including the relevant checks.";
export const withheldOn =
  "Delegation is available again. Your earlier proposed assignment was not started. Propose it again if it is still appropriate.";
// The result of a delegated job withdrawn before its first launch.
export const withdrawnResult =
  "Withdrawn before it started: delegation was turned off for this conversation. Nothing ran.";
export const withdrawnReview =
  "The delegated job was withdrawn before it started because the user turned delegation off for this conversation. Nothing ran, so it has no effects to inspect.\n";
export const withdrawnDirection =
  "Do this job's task yourself now, including the relevant checks.\n";
export const withdrawnBatchDirection =
  "This job was withdrawn before it started. Do its task yourself now, then record reject for this job with jobs: [], since it produced nothing to integrate.\n";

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
      running && running + " running job(s) will finish",
      withdrawn && withdrawn + " job(s) not yet started were withdrawn",
    ]
      .filter(Boolean)
      .join(", ") +
    ". The architect takes over afterwards."
  );
}
// Whether a review report describes a job withdrawn by the switch.
export function withdrawnReport(review?: string) {
  try {
    const stop = JSON.parse(review ?? "")?.interruption;
    return (
      stop?.established === "not_started" && stop.error === withdrawnResult
    );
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
