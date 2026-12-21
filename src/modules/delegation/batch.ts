import { capture, checked, execution, integrated } from "../worktrees/index.ts";
import { fingerprint } from "../recovery/workspace.ts";
import { home, id, type Config } from "../../core/config.ts";
import type { Run, Store } from "../../core/db.ts";
import type { Batch } from "../../contracts/parallel.ts";
import type { Outcome } from "../../contracts/architect.ts";
import { minute, duration } from "../../contracts/supervision.ts";
import { executors } from "../executors/index.ts";
import { taskTier } from "../executor-routing/selection.ts";
import { recoverySource } from "../recovery/strategy.ts";
import { record } from "../sessions/work.ts";
import { finish } from "../sessions/index.ts";
import { advanceGroup, closeReview, groupReport } from "../recovery/group.ts";
import { takeoverReady } from "./setting.ts";
import { proposal } from "./proposal.ts";
import { evidenceFor, unchanged } from "./progress.ts";

class ReviewMismatch extends Error {}

type Receipt = NonNullable<Outcome["delegate"]>;
function prepare(db: Store, parent: Run, receipt: Receipt, cfg: Config) {
  const policy = parent.policy!;
  const current = parent.group?.reviewing;
  if (
    !receipt.batch ||
    receipt.task !== "" ||
    receipt.category !== "" ||
    receipt.resume !== undefined ||
    receipt.serialReason !== undefined ||
    receipt.complexity !== undefined ||
    receipt.checkAfter !== undefined ||
    !receipt.jobId ||
    !/^[\w-]{1,128}$/.test(receipt.jobId) ||
    !policy ||
    parent.parent ||
    parent.cancel ||
    parent.status !== "running" ||
    !parent.attempt ||
    (current && current !== parent.child)
  )
    throw Error("Stale batch receipt");
  const previous = current && db.run(current);
  const batch = proposal(
    receipt.batch,
    Object.keys(policy.targets),
    current,
    parent.reviewPlan === "take_over",
    !!previous && takeoverReady(db, parent, previous),
  );
  const { jobs, review } = batch;
  const revise = (review?.decision === "revise" && previous) || undefined;
  if (
    previous &&
    (previous.parent !== parent.id ||
      previous.subject !== parent.subject ||
      previous.member?.review !== "reviewing" ||
      (review?.decision === "accept" && previous.status !== "completed") ||
      (revise && (previous.cancel || previous.status === "cancelled")))
  )
    throw Error("Invalid job decision");
  if ((parent.group?.jobs.length ?? 0) + jobs.length > 64)
    throw Error("Too many unsettled jobs");
  const subject = db.subject(parent.subject);
  if (revise?.interruption?.unknownEffects)
    throw new ReviewMismatch(
      "Revision withheld due to unknown effects. Verify the prior operation before planning any new work. Do not replay a write.",
    );
  const verify =
    revise ||
    (previous && previous.checkout && review?.decision === "accept"
      ? previous
      : undefined);
  if (verify) {
    if (
      !receipt.reviewedWorkspace ||
      receipt.reviewedWorkspace !== fingerprint(execution(subject, verify))
    )
      throw new ReviewMismatch(
        "Review withheld. The workspace changed or could not be verified. Inspect the current state before deciding again.",
      );
  } else if (receipt.reviewedWorkspace !== undefined)
    throw Error("Unexpected workspace proof");
  const source = revise
    ? revise.source
    : jobs.length
      ? capture(subject, batch.repository)
      : undefined;
  // A named checkout is an explicit scope. Falling back here would
  // silently run these jobs in its enclosing project.
  if (jobs.length && batch.repository && batch.repository !== "." && !source)
    throw new ReviewMismatch(
      "Batch withheld. The selected repository cannot be isolated. Use inspect_workspace to check its branch and local changes. Preserve existing edits and choose an authorized scope.",
    );
  const ids = new Map(
    jobs.map((job, i) => [job.name, i === 0 ? receipt.jobId! : id()]),
  );
  const keys: string[] = [];
  const children: Run[] = jobs.map((job) => {
    const key = JSON.stringify([job.category, job.task.replace(/\s+/g, " ")]);
    const jobId = ids.get(job.name)!;
    if (
      parent.history?.includes(key) ||
      db.db.prepare("SELECT 1 FROM runs WHERE id=?").get(jobId)
    )
      throw Error("Repeated or incomplete assignment");
    keys.push(key);
    const target = policy.targets[job.category];
    const executor = typeof target === "string" ? target : undefined;
    const options = executor && cfg.executors[executor];
    if (
      !target ||
      (executor && (!Object.hasOwn(cfg.executors, executor) || !options))
    )
      throw Error("Unknown executor");
    const adapter = options && executors.get(options);
    const verificationOnly =
      revise?.member?.verificationOnly || job.verificationOnly || undefined;
    const route = typeof target === "object" ? target : undefined;
    const prior = recoverySource(parent, revise, job.category);
    const resources = [
      ...new Set(
        [...(job.resources ?? []), ...(revise?.member?.resources ?? [])].map(
          (s) => s.toLowerCase(),
        ),
      ),
    ];
    return {
      id: jobId,
      source,
      parent: parent.id,
      subject: parent.subject,
      status: "queued",
      text: job.task,
      category: job.category,
      executor,
      executorRoute: route,
      recoveryOf: prior?.id,
      complexity: taskTier(
        route,
        job.complexity,
        verificationOnly || prior?.interruption?.cause === "output_limit",
      ),
      executorBinding:
        executor && options
          ? executors.binding(executor, options, home)
          : undefined,
      executorSession: adapter && adapter.resumable ? id() : undefined,
      checkAfterMs: job.checkAfter
        ? duration(job.checkAfter, minute)
        : undefined,
      member: {
        name: job.name,
        verificationOnly,
        after: job.after?.map((n) => ids.get(n)!) ?? [],
        resources,
        repository: revise?.member?.repository ?? batch.repository,
        replaces: revise?.id,
      },
    };
  });
  let accepted: string | undefined;
  if (previous && review?.decision === "accept" && previous.source)
    accepted = integrated(previous);
  if (revise) {
    const next = children[0];
    next.delegationEvidence = evidenceFor(
      revise,
      next.category!,
      next.text,
      () => receipt.reviewedWorkspace,
    );
    if (unchanged(revise.delegationEvidence, next.delegationEvidence))
      throw new ReviewMismatch(
        "Revision withheld. No observable progress on this job. Inspect the unchanged report and workspace, then change the approach or report the blocker.",
      );
  }
  if (revise?.checkout) {
    if (
      revise.checkout.state !== "ready" ||
      !revise.checkout.identity ||
      checked(revise) !== revise.checkout.identity
    )
      throw Error("Unsafe revision");
    children[0].checkout = {
      ...revise.checkout,
      reviewProof: receipt.reviewedWorkspace,
    };
  } else if (revise) {
    if (revise.source && revise.interruption?.established !== "not_started")
      throw Error("Missing checkout");
    if (!revise.source) children[0].revisionProof = receipt.reviewedWorkspace;
  }
  return { batch, children, keys, accepted };
}

export function correct(db: Store, parent: Run, reason: string) {
  if (!parent.repeatReview && !parent.cancel) {
    parent.repeatReview = true;
    parent.status = "queued";
    parent.continuation = true;
    parent.review = JSON.stringify({
      withheld: reason,
      job: parent.group?.reviewing,
      report: parent.group?.reviewing
        ? JSON.parse(groupReport(db.run(parent.group.reviewing)))
        : undefined,
    });
    db.put("runs", parent);
    db.event("delegation.progress_review", parent.id);
    return;
  }
  parent.questionId = id();
  parent.question = reason + " Review the remaining scope or cancel.";
  finish(
    db,
    parent,
    "waiting",
    parent.question,
    undefined,
    undefined,
    "daemon",
  );
}

export function acceptBatch(
  db: Store,
  parent: Run,
  receipt: Receipt,
  cfg: Config,
) {
  let plan;
  try {
    plan = prepare(db, parent, receipt, cfg);
  } catch (error) {
    if (error instanceof ReviewMismatch)
      return correct(db, parent, error.message);
    return correct(
      db,
      parent,
      receipt.batch?.review?.decision === "accept"
        ? "Acceptance withheld. Verify the worker status, clean worktrees and integration of the exact tip on the authorized development branch. Keep conflicts intact. Check the proposed graph or revise only the missing work."
        : "Batch withheld. Check the review, assignment boundaries, dependencies and existing jobs.",
    );
  }
  const { batch, children, keys } = plan;
  db.protectBatch(children.some((job) => job.member?.verificationOnly));
  const group = (parent.group ??= { jobs: [], pending: [] });
  if (batch.review) {
    const state = {
      accept: "accepted",
      revise: "revised",
      reject: "rejected",
    } as const;
    closeReview(
      db,
      parent,
      state[batch.review.decision],
      batch.review.evidence,
      children[0]?.id,
      plan.accepted,
      batch.review.completedByArchitect,
    );
  }
  parent.repeatReview = undefined;
  parent.freshReview = undefined;
  parent.history = [...(parent.history ?? []), ...keys];
  for (const child of children) {
    group.jobs.push(child.id);
    db.put("runs", child);
    record(db, child, {
      kind: "job",
      origin: "daemon",
      operation: child.id,
      source: "job:" + child.id,
      owner: parent.generation,
      outcome: "queued",
      text: child.text,
    });
    db.entry(
      parent.subject,
      { role: "Delegated task", kind: "assignment" },
      child.text,
      child.id,
    );
    db.event("delegation.accepted", parent.id);
  }
  if (group.jobs.length) return advanceGroup(db, parent);
  // A staged acknowledgement is not a final report. Ask for one synthesis.
  parent.group = undefined;
  parent.child = undefined;
  parent.status = "queued";
  parent.continuation = true;
  parent.review = JSON.stringify({
    batch:
      "All jobs reviewed. Summarize the integrated outcome and gaps or continue the authorized plan.",
    incomplete: group.incomplete ?? 0,
    lastDecision: batch.review,
  });
  db.put("runs", parent);
  db.event("delegation.review_queued", parent.id);
}

// Only the decision for the current job can advance the cursor. A final
// answer can describe a failure or a missing artifact, even on a clean tip.
export function reviewBatch(db: Store, parent: Run, out: Outcome, cfg: Config) {
  if (!parent.group?.reviewing) return false;
  if (out.delegate?.batch !== undefined)
    acceptBatch(db, parent, out.delegate, cfg);
  else
    correct(
      db,
      parent,
      "Use delegate_batch with review for the current job and evidence. Check required files and tests. A reply alone cannot decide the outcome.",
    );
  return true;
}
