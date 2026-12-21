import { assignmentPolicy } from "../../contracts/parallel.ts";
import { acceptBatch, correct, reviewBatch } from "./batch.ts";
import { repeated } from "./progress.ts";
import { executors } from "../executors/index.ts";
import type { Run, Store, Subject } from "../../core/db.ts";
import { home, id, type Config } from "../../core/config.ts";
import {
  answered,
  loadPolicy,
  policyAvailable,
  preparePolicy,
} from "./policy.ts";
import {
  configure,
  delegationOff,
  launchGuidance,
  markSwitch,
  offReviewCorrection,
  running,
  switchSummary,
  takeoverReady,
  withdrawable,
  withdrawnResult,
  withheld,
} from "./setting.ts";
import { taskTier } from "../executor-routing/selection.ts";
import type { Outcome } from "../../contracts/architect.ts";
import { validateDelegation } from "./bridge.ts";
import { record } from "../sessions/work.ts";
import { finish } from "../sessions/index.ts";

import { continuable } from "../recovery/index.ts";
import { recoverySource } from "../recovery/strategy.ts";
import { fingerprint } from "../recovery/workspace.ts";

// Advertise only the latest compatible session. This is a snapshot, so
// collection repeats the check and also verifies the worker's workspace.
function matchingCategory(db: Store, parent: Run, child: Run, cfg: Config) {
  const { category, executor, executorSession } = child;
  const targets = parent.policy?.targets;
  if (
    !category ||
    !targets ||
    !Object.hasOwn(targets, category) ||
    !executor ||
    !executorSession ||
    !Object.hasOwn(cfg.executors, executor) ||
    parent.child !== child.id ||
    parent.id !== child.parent ||
    parent.subject !== child.subject ||
    parent.cancel ||
    child.cancel
  )
    return null;
  const target = targets[category];
  if (typeof target === "string") {
    if (target !== executor || child.executorRoute) return null;
  } else if (
    !child.executorTarget ||
    !child.executorRoute ||
    child.executorRoute.revision !== target.revision ||
    child.executorRoute.maxComplexity !== target.maxComplexity
  )
    return null;

  const options = cfg.executors[executor];
  const adapter = executors.get(options);
  if (
    !adapter.resumable ||
    executors.binding(executor, options, home, child.executorTarget) !==
      child.executorBinding
  )
    return null;
  if (child.status === "completed") {
    // A native receipt identifies a real session. Do not ask Pi to silently
    // recreate a disappeared, truncated or substituted private transcript.
    if (child.attempt && adapter.sessionRevision) {
      const evidence = db.db
        .prepare(
          "SELECT json_extract(body,'$.activity.session') AS session FROM attempts WHERE id=? AND json_extract(body,'$.run')=?",
        )
        .get(child.attempt, child.id);
      if (
        evidence?.session &&
        (evidence.session !== executorSession ||
          !adapter.sessionRevision(
            executor,
            home,
            executorSession,
            db.subject(child.subject).cwd,
          ))
      )
        return null;
    }
    return category;
  }
  if (child.status !== "failed") return null;
  const native = adapter.sessionRevision?.(
    executor,
    home,
    executorSession,
    db.subject(child.subject).cwd,
  );
  return continuable(db, child, native) ? category : null;
}

// A new proposal after review may adopt a new routing revision. The old
// proposal, its native identity and every started assignment remain pinned.
function refreshUnstarted(
  db: Store,
  parent: Run,
  category: string,
  cfg: Config,
  revision: string,
) {
  const policy = parent.policy;
  const target = policy?.targets[category];
  if (
    !policy ||
    !target ||
    typeof target === "string" ||
    target.revision === revision ||
    !parent.child ||
    parent.parent ||
    parent.cancel ||
    parent.questionId ||
    parent.status !== "running" ||
    !parent.attempt
  )
    return false;
  const prior = db.run(parent.child);
  if (
    prior.parent !== parent.id ||
    prior.subject !== parent.subject ||
    prior.status !== "failed" ||
    prior.attempt ||
    prior.executorResume ||
    prior.interruption?.established !== "not_started" ||
    prior.interruption.unknownEffects ||
    prior.executorRoute?.revision !== target.revision ||
    prior.category !== category ||
    prior.cancel
  )
    return false;
  try {
    const current = loadPolicy(cfg).policy;
    const next = current.targets[category];
    if (
      !next ||
      typeof next === "string" ||
      next.revision !== revision ||
      current.instructions !== assignmentPolicy(policy.instructions) ||
      JSON.stringify({ ...target, revision }) !== JSON.stringify(next)
    )
      return false;
    policy.targets[category] = next;
    db.event("delegation.route_reviewed", parent.id);
    return true;
  } catch {
    return false;
  }
}

export const collaboration = {
  answered,
  available: policyAvailable,
  configure,
  launchGuidance,
  takeoverReady,
  withheld,
  correctWithheld(db: Store, parent: Run) {
    correct(db, parent, offReviewCorrection);
  },
  markSwitch(file: string, s: Subject) {
    markSwitch(file, delegationOff(s));
  },
  // Called in the transaction that turned the switch on or off.
  withdrawal(db: Store, s: Subject) {
    if (!delegationOff(s)) return;
    const jobs = withdrawable(db, s.id);
    return {
      jobs,
      result: withdrawnResult,
      summary: switchSummary(running(db, s.id), jobs.length),
    };
  },
  resumeCategory(db: Store, parent: Run, cfg: Config) {
    if (parent.group || !parent.child || parent.reviewPlan === "take_over") return null;
    try {
      const child = db.run(parent.child);
      if (child.status === "failed" && !parent.review) return null;
      return matchingCategory(db, parent, child, cfg);
    } catch {
      // A missing or changed profile must not prevent the architect's review.
      return null;
    }
  },
  prepare: preparePolicy,
  reviewBatch,
  delegate(
    db: Store,
    parent: Run,
    task: NonNullable<Outcome["delegate"]>,
    cfg: Config,
    routingRevision?: string,
  ) {
    if (task.batch !== undefined) return acceptBatch(db,parent,task,cfg);
    let checkAfterMs;
    try {
      checkAfterMs = validateDelegation(task);
      if (
        task.jobId &&
        db.db.prepare("SELECT 1 FROM runs WHERE id=?").get(task.jobId)
      )
        throw Error("Duplicate job");
    } catch {
      parent.questionId = id();
      parent.question =
        "Invalid delegation receipt. Review the assignment or cancel.";
      finish(
        db,
        parent,
        "waiting",
        parent.question,
        undefined,
        undefined,
        "daemon",
      );
      return;
    }
    const replaced =
      !task.resume &&
      routingRevision &&
      refreshUnstarted(db, parent, task.category, cfg, routingRevision);
    const targets = parent.policy?.targets;
    const target =
      targets && Object.hasOwn(targets, task.category)
        ? targets[task.category]
        : undefined;
    const last = parent.child ? db.run(parent.child) : undefined;
    const previous = task.resume ? last : undefined;
    const prior = recoverySource(parent, last, task.category);
    const route = typeof target === "object" ? target : undefined;
    const executor = typeof target === "string" ? target : previous?.executor;
    const key = JSON.stringify([
      task.category,
      task.task.trim().replace(/\s+/g, " "),
    ]);
    if (
      !target ||
      (executor !== undefined && !Object.hasOwn(cfg.executors, executor))
    ) {
      parent.questionId = id();
      parent.question =
        "The assignment is unavailable. Check the category or cancel and update the configuration.";
      finish(
        db,
        parent,
        "waiting",
        parent.question,
        undefined,
        undefined,
        "daemon",
      );
      return;
    }
    if (
      repeated(
        db,
        parent,
        task.category,
        task.task,
        !!parent.history?.includes(key) &&
          !(
            replaced &&
            parent.history?.at(-1) === key &&
            parent.history.indexOf(key) === parent.history.length - 1
          ),
      )
    )
      return;
    const options = executor && cfg.executors[executor];
    const adapter = options ? executors.get(options) : undefined;
    let resumeFrom: Run["resumeFrom"];
    let eligible = false;
    if (previous) {
      try {
        eligible =
          matchingCategory(db, parent, previous, cfg) === task.category;
      } catch {
        // A session can disappear between staging and collection.
      }
      if (eligible && previous.status === "failed") {
        const workspace = task.reviewedWorkspace;
        if (workspace && workspace === fingerprint(db.subject(parent.subject)))
          resumeFrom = {
            job: previous.id,
            attempt: previous.attempt!,
            workspace,
          };
        else eligible = false;
      }
    }
    if (task.resume && !eligible) {
      // Legacy staged requests may arrive after an upgrade without an MCP
      // eligibility hint. Ask the architect once, never replay the proposal.
      if (
        (!previous ||
          (previous.status === "completed" &&
            previous.parent === parent.id &&
            previous.subject === parent.subject &&
            previous.category === task.category &&
            executor &&
            options &&
            adapter?.resumable &&
            previous.executor === executor &&
            previous.executorBinding ===
              executors.binding(
                executor,
                options,
                home,
                previous.executorTarget,
              ) &&
            !previous.cancel)) &&
        !parent.questionId &&
        parent.attempt &&
        parent.status === "running" &&
        !parent.freshReview &&
        !parent.cancel &&
        !parent.reviewPlan &&
        !parent.parent
      ) {
        parent.freshReview = "pending";
        parent.continuation = true;
        parent.status = "queued";
        db.put("runs", parent);
        db.event("delegation.fresh_review", parent.id);
        return;
      }
      parent.questionId = id();
      parent.question =
        "No matching completed or interrupted executor session to resume. Specify a fresh task or cancel.";
      finish(
        db,
        parent,
        "waiting",
        parent.question,
        undefined,
        undefined,
        "daemon",
      );
      return;
    }
    const binding = previous
      ? previous.executorBinding
      : executor && options
        ? executors.binding(executor, options, home)
        : undefined;
    const child: Run = {
      id: task.jobId ?? id(),
      subject: parent.subject,
      parent: parent.id,
      category: task.category,
      serialReason: task.serialReason,
      executor,
      executorRoute: route,
      recoveryOf: prior?.id,
      complexity: previous
        ? previous.complexity
        : taskTier(
            route,
            task.complexity,
            prior?.interruption?.cause === "output_limit",
          ),
      executorTarget: route && previous?.executorTarget,
      executorBinding: binding && executors.queuedBinding(binding, resumeFrom),
      executorSession: adapter?.resumable
        ? (previous?.executorSession ?? id())
        : undefined,
      executorResume: task.resume,
      resumeFrom,
      checkAfterMs,
      status: "queued",
      text: task.task,
    };
    parent.freshReview = undefined;
    if (!replaced || parent.history?.at(-1) !== key)
      parent.history = [...(parent.history ?? []), key];
    parent.status = "delegated";
    parent.child = child.id;
    db.put("runs", parent);
    db.put("runs", child);
    record(db, child, {
      kind: "job",
      origin: "daemon",
      operation: child.id,
      source: "job:" + child.id,
      owner: parent.generation,
      outcome: "queued",
      text: task.task,
    });
    db.entry(
      parent.subject,
      { role: "Delegated task", kind: "assignment" },
      task.task,
      child.id,
    );
    db.event("delegation.accepted", parent.id);
  },
};
