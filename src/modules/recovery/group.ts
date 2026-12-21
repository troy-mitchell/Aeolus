import type { Run, Store } from "../../core/db.ts";
import { excerpt } from "../../contracts/work.ts";
import { reviewContext } from "../../contracts/activity.ts";
import { finish } from "../sessions/index.ts";
import { record } from "../sessions/work.ts";
import { recoveryPlan } from "./strategy.ts";
import { takeoverReady, withdrawnJob } from "../delegation/setting.ts";

export const settled = (r: Run) =>
  r.status === "completed" || r.status === "failed" || r.status === "cancelled";

export function groupReport(child: Run) {
  const a = child.activity;
  const stop = child.interruption;
  return JSON.stringify({
    job: child.id,
    name: child.member!.name,
    status: child.status,
    category: child.category,
    verificationOnly: child.member!.verificationOnly,
    resources: child.member!.resources.length
      ? child.member!.resources
      : undefined,
    resumable: false,
    toolReview: a?.repeatedFailures || a?.repeatedWrites ? true : undefined,
    contextReview:
      reviewContext(a?.timing?.requests ?? 0, a?.timing?.tokens?.peak) ||
      undefined,
    task: excerpt(child.text, 32000),
    interruption: stop && {
      cause: stop.cause,
      recovery: stop.recovery,
      established: stop.established,
      withdrawn: stop.withdrawn,
      error: stop.error,
      operations: stop.operations,
      unknownEffects: stop.unknownEffects,
    },
    report: excerpt((stop?.report ?? child.result ?? "").slice(-6000), 6000),
  });
}

// Transitions run in the same transaction as the worker result. A sibling
// can return while the architect is running, asking, or switching providers.
// Never replace that architect attempt, its question or the review cursor.
export function receive(db: Store, parent: Run, child: Run) {
  const group = parent.group;
  if (
    !group ||
    !group.jobs.includes(child.id) ||
    parent.subject !== child.subject ||
    parent.id !== child.parent ||
    settled(parent) ||
    !settled(child)
  )
    return;
  const current = db.run(child.id);
  if (
    current.status !== child.status ||
    current.attempt !== child.attempt ||
    !current.member ||
    current.member.review ||
    current.parent !== parent.id ||
    current.subject !== parent.subject
  )
    return;
  current.member.review = "pending";
  current.member.blocked = undefined;
  db.put("runs", current);
  group.pending.push(current.id);
  db.event("delegation.returned", current.id);
  if (parent.status === "delegated") advanceGroup(db, parent);
  else db.put("runs", parent);
}

function nextReview(db: Store, parent: Run) {
  const group = parent.group!;
  const regular = group.pending.findIndex((id) => !withdrawnJob(db.run(id)));
  if (regular >= 0) return regular;
  if (group.pending.length < group.jobs.length) return -1;
  // Only withdrawals remain. An edge retires with its review. Check the
  // actual decision again before offering a manual completion, since an
  // older writer may have left a rejected prerequisite in the history.
  const outstanding = new Set(group.jobs);
  return group.pending.findIndex((id) =>
    db.run(id).member!.after.every((before) => !outstanding.has(before)),
  );
}

// A completed job is owned by exactly one review. Retain the serial cursor
// for older readers, held inputs and the attempt-specific work packet.
export function advanceGroup(db: Store, parent: Run) {
  const group = parent.group!;
  if (parent.cancel) {
    if (group.jobs.every((job) => settled(db.run(job)))) {
      for (const job of group.jobs) {
        const child = db.run(job);
        if (child.member) child.member.review = "rejected";
        db.put("runs", child);
      }
      parent.group = undefined;
      parent.review = undefined;
      return finish(db, parent, "cancelled", "Delegation cancelled");
    }
    parent.status = "delegated";
  } else if (!group.reviewing) {
    const index = nextReview(db, parent);
    if (index >= 0) {
      const child = db.run(group.pending.splice(index, 1)[0]);
      group.reviewing = child.id;
      parent.child = child.id;
      child.member!.review = "reviewing";
      parent.status = "queued";
      parent.reviewPlan = recoveryPlan(db, child);
      parent.review = groupReport(child);
      db.put("runs", child);
      db.event("delegation.review_queued", parent.id);
    } else {
      parent.status = "delegated";
      parent.child =
        group.jobs.find((job) => db.run(job).status === "running") ??
        group.jobs[0];
    }
  }
  db.put("runs", parent);
}

export function closeReview(
  db: Store,
  parent: Run,
  state: "accepted" | "rejected" | "revised",
  evidence: string,
  replacement?: string,
  accepted?: string,
  completedByArchitect?: true,
) {
  const group = parent.group!;
  const child = db.run(group.reviewing!);
  if (
    child.parent !== parent.id ||
    child.subject !== parent.subject ||
    !child.member ||
    child.member.review !== "reviewing" ||
    !settled(child)
  )
    throw Error("Job changed during review");
  if (child.checkout && accepted) child.checkout.accepted = accepted;
  if (child.checkout && state === "revised")
    child.checkout.state = "transferred";
  child.member.review = state;
  if (completedByArchitect) child.member.completedByArchitect = true;
  child.member.evidence = excerpt(evidence, 2000);
  db.put("runs", child);
  db.event("delegation." + state, child.id);
  record(db, parent, {
    kind: "review",
    operation: child.id,
    origin: parent.architect ?? db.subject(parent.subject).adapter,
    source: "decision:" + child.id,
    outcome: "completed",
    owner: parent.generation,
    text:
      (completedByArchitect ? "completed by architect" : state) +
      " " +
      child.member.name +
      " — " +
      child.member.evidence,
  });
  group.jobs = group.jobs.filter((j) => j !== child.id);
  group.reviewing = undefined;
  parent.review = undefined;
  parent.reviewPlan = undefined;
  if (state === "revised" && replacement) {
    for (const job of group.jobs) {
      const next = db.run(job);
      if (next.member?.after.includes(child.id)) {
        next.member.after = next.member.after.map((j) =>
          j === child.id ? replacement : j,
        );
        db.put("runs", next);
      }
    }
  } else if (state === "rejected" && !completedByArchitect) {
    // Reject only the transitive dependents. No worker can have started
    // before every prerequisite was accepted.
    const removed = new Set([child.id]);
    for (const job of removed) {
      group.jobs = group.jobs.filter((id) => {
        const next = db.run(id);
        if (
          (next.status !== "queued" && !withdrawnJob(next)) ||
          next.attempt ||
          !next.member?.after.includes(job)
        )
          return true;
        next.member.blocked = undefined;
        next.member.review = "rejected";
        if (withdrawnJob(next)) {
          // The switch already settled this worker. Retire its pending
          // review once, preserving the original no-launch evidence.
          group.pending = group.pending.filter((pending) => pending !== id);
          next.member.evidence = "Prerequisite was not accepted";
          db.put("runs", next);
          db.event("delegation.rejected", id);
        } else {
          next.cancel = true;
          finish(db, next, "cancelled", "Prerequisite was not accepted");
        }
        removed.add(id);
        return false;
      });
    }
    group.incomplete = (group.incomplete ?? 0) + removed.size;
    db.entry(
      parent.subject,
      { role: "Delegation", kind: "status" },
      "Review closed without acceptance. Dependent jobs skipped: " +
        (removed.size - 1) +
        ". Independent work is preserved.",
      parent.id,
    );
  }
}
