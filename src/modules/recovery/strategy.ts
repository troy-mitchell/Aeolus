import type { Run, Store } from "../../core/db.ts";
import { excerpt } from "../../contracts/work.ts";

// Only a serial follow-up or the explicit replacement of the job under
// review inherits its interruption. Siblings never share recovery state.
export function recoverySource(
  parent: Run,
  last: Run | undefined,
  category: string,
) {
  if (
    last &&
    last.status === "failed" &&
    last.interruption?.established === "receipt" &&
    !last.interrupt &&
    !last.cancel &&
    last.parent === parent.id &&
    last.subject === parent.subject &&
    last.id === parent.child &&
    last.category === category &&
    (parent.group ? parent.group.reviewing === last.id : !last.member)
  )
    return last;
}

// File changes are advisory. They can justify another inspection, never
// prove a pass, authorize replay or establish who made a change.
export function recoveryPlan(db: Store, child: Run) {
  const stop = child.interruption;
  if (child.interrupt || !stop || child.status !== "failed")
    return child.interrupt?.plan;
  if (stop.recovery?.action === "take_over") return "take_over";
  if (
    !child.recoveryOf ||
    stop.established === "user" ||
    (stop.recovery?.change === "changed" &&
      !stop.unknownEffects &&
      (stop.operations?.completed ?? 0) > 0)
  )
    return;
  let prior: Run;
  try {
    prior = db.run(child.recoveryOf);
  } catch {
    // An unavailable predecessor cannot establish a repeated failure.
    return;
  }
  if (
    prior.status !== "failed" ||
    prior.cancel ||
    prior.interrupt ||
    prior.id === child.id ||
    prior.interruption?.established !== "receipt" ||
    prior.subject !== child.subject ||
    prior.parent !== child.parent ||
    prior.category !== child.category ||
    prior.interruption?.cause !== stop.cause ||
    prior.executor !== child.executor ||
    prior.executorTarget?.platform !== child.executorTarget?.platform ||
    prior.executorTarget?.modelId !== child.executorTarget?.modelId ||
    prior.executorRoute?.revision !== child.executorRoute?.revision ||
    (child.member ? child.member.replaces !== prior.id : !!prior.member)
  )
    return;
  stop.recovery = { ...stop.recovery, action: "take_over" };
  stop.eligible = false;
  return "take_over";
}

export function reviewInterruption(db: Store, parent: Run, child: Run) {
  const stop = child.interruption!;
  parent.reviewPlan = recoveryPlan(db, child);
  db.put("runs", child);
  parent.review = JSON.stringify({
    category: child.category,
    resumable: stop.eligible,
    toolReview:
      child.activity?.repeatedFailures || child.activity?.repeatedWrites
        ? true
        : undefined,
    task: excerpt(child.text, 32000),
    interruption: {
      cause: stop.cause,
      established: stop.established,
      error: stop.error,
      withdrawn: stop.withdrawn,
      operations: stop.operations,
      unknownEffects: stop.unknownEffects,
      recovery: stop.recovery,
    },
    report: stop.report,
  });
  parent.status = "queued";
  db.put("runs", parent);
  db.event("delegation.interruption_queued", parent.id);
}
