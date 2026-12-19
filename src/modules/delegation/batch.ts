import { capture, checked, execution, integrated } from "../worktrees/index.ts";
import { fingerprint } from "../recovery/workspace.ts";
import { home, id, type Config } from "../../core/config.ts";
import type { Run, Store } from "../../core/db.ts";
import type { Batch } from "../../contracts/parallel.ts";
import type { Outcome } from "../../contracts/architect.ts";
import { minute, duration } from "../../contracts/supervision.ts";
import { executors } from "../executors/index.ts";
import { record } from "../sessions/work.ts";
import { finish } from "../sessions/index.ts";
import { advanceGroup, closeReview } from "../recovery/group.ts";
import { proposal } from "./proposal.ts";
import { taskDescription } from "./bridge.ts";

type Receipt = NonNullable<Outcome["delegate"]>;
function prepare(db: Store, parent: Run, receipt: Receipt, cfg: Config) {
  const policy = parent.policy!;
  const current = parent.group?.reviewing;
  if (
    !receipt.batch ||
    receipt.task !== "" ||
    receipt.category !== "" ||
    receipt.resume !== undefined ||
    receipt.checkAfter !== undefined ||
    receipt.reviewedWorkspace !== undefined ||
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
  const batch = proposal(receipt.batch, Object.keys(policy.targets), current);
  const { jobs, review } = batch;
  const previous = current && db.run(current);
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
  const source = revise
    ? revise.source
    : jobs.length
      ? capture(subject, batch.repository)
      : undefined;
  const ids = new Map(
    jobs.map((job, i) => [job.name, i === 0 ? receipt.jobId! : id()]),
  );
  const keys: string[] = [];
  const children: Run[] = jobs.map((job) => {
    const key = JSON.stringify([job.category, job.task.replace(/\s+/g, " ")]);
    const jobId = ids.get(job.name)!;
    if (
      parent.history?.includes(key) ||
      !taskDescription(job.task) ||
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
      executorRoute: typeof target === "object" ? target : undefined,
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
  if (revise?.checkout) {
    if (
      revise.checkout.state !== "ready" ||
      !revise.checkout.identity ||
      checked(revise) !== revise.checkout.identity ||
      revise.interruption?.unknownEffects
    )
      throw Error("Unsafe revision");
    const reviewProof = fingerprint(execution(subject, revise));
    if (!reviewProof) throw Error("Review proof unavailable");
    children[0].checkout = { ...revise.checkout, reviewProof };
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
  } catch {
    return correct(
      db,
      parent,
      receipt.batch?.review?.decision === "accept"
        ? "Acceptance withheld. Verify the worker status, clean worktrees and integration of the exact tip on the authorized development branch. Keep conflicts intact. Check the proposed graph or revise only the missing work."
        : "Batch withheld. Check the review, assignment boundaries, dependencies and existing jobs.",
    );
  }
  const { batch, children, keys } = plan;
  db.protectBatch();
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

// A plain report can finish a leaf review. Explicit acceptance is required
// to unlock dependent writers. Redirect a serial follow-up into the group.
export function reviewBatch(db: Store, parent: Run, out: Outcome, cfg: Config) {
  if (out.delegate?.batch !== undefined) {
    acceptBatch(db, parent, out.delegate, cfg);
    return true;
  }
  const group = parent.group;
  if (!group?.reviewing) return false;
  const child = db.run(group.reviewing);
  if (
    group.jobs.some((job) => db.run(job).member?.after.includes(child.id)) ||
    out.delegate?.resume
  ) {
    correct(
      db,
      parent,
      "Use delegate_batch with a decision for the current job. Include one focused job for a revision. Do not resume the original worker.",
    );
    return true;
  }
  const accepted = child.status === "completed" && !child.cancel;
  if (out.delegate) {
    const { category, task, checkAfter, jobId } = out.delegate;
    const batch: Batch = {
      jobs: [{ name: "followup", category, task, checkAfter }],
      review: {
        job: child.id,
        decision: accepted ? "accept" : "reject",
        evidence: out.result.trim() || "Review followed by a fresh assignment",
      },
    };
    acceptBatch(
      db,
      parent,
      { batch, category: "", task: "", jobId: jobId ?? id() },
      cfg,
    );
    return true;
  }
  let tip: string | undefined;
  try {
    if (accepted && child.source) tip = integrated(child);
  } catch {
    correct(
      db,
      parent,
      "Acceptance withheld. Confirm the reviewed tip is integrated into the authorized development branch, or request a focused revision. Preserve conflicts.",
    );
    return true;
  }
  closeReview(
    db,
    parent,
    accepted ? "accepted" : "rejected",
    out.result,
    undefined,
    tip,
  );
  parent.repeatReview = undefined;
  if (!group.jobs.length) {
    parent.group = undefined;
    return false;
  }
  if (out.result.trim())
    db.entry(
      parent.subject,
      { role: "Architect", kind: "status", architect: parent.architect },
      out.result,
      parent.id,
    );
  advanceGroup(db, parent);
  return true;
}
