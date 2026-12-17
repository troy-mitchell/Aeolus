import { executors } from "../executors/index.ts";
import type { Run, Store } from "../../core/db.ts";
import { home, id, type Config } from "../../core/config.ts";
import { preparePolicy } from "./policy.ts";
import type { Outcome } from "../../contracts/architect.ts";
import { validateDelegation } from "./bridge.ts";
import { record } from "../sessions/work.ts";
import { finish } from "../sessions/index.ts";

import { continuable } from "../recovery/index.ts";
import { fingerprint } from "../recovery/workspace.ts";

export const collaboration = {
  prepare: preparePolicy,
  delegate(
    db: Store,
    parent: Run,
    task: NonNullable<Outcome["delegate"]>,
    cfg: Config,
  ) {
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
    const targets = parent.policy?.targets;
    const target =
      targets && Object.hasOwn(targets, task.category)
        ? targets[task.category]
        : undefined;
    const previous =
      task.resume && parent.child ? db.run(parent.child) : undefined;
    const route = typeof target === "object" ? target : undefined;
    const executor = typeof target === "string" ? target : previous?.executor;
    const key = JSON.stringify([
      task.category,
      task.task.trim().replace(/\s+/g, " "),
    ]);
    if (
      !target ||
      (executor !== undefined && !Object.hasOwn(cfg.executors, executor)) ||
      parent.history?.includes(key)
    ) {
      parent.questionId = id();
      parent.question =
        target && parent.history?.includes(key)
          ? "This task was already delegated. Specify a new goal or cancel the run."
          : "The assignment is unavailable. Check the category or cancel and update the configuration.";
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
    // Changing task descriptions can evade exact duplicate detection.
    if ((parent.consecutiveHandoffs ?? 0) >= 10) {
      parent.questionId = id();
      parent.question =
        "Ten consecutive handoffs. Review the results and specify what remains, or cancel.";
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
    const options = executor && cfg.executors[executor];
    const adapter = options ? executors.get(options) : undefined;
    const binding =
      executor && options && (!task.resume || adapter?.resumable)
        ? executors.binding(
            executor,
            options,
            home,
            route && previous?.executorTarget,
          )
        : undefined;
    let resumeFrom: Run["resumeFrom"];
    if (
      previous?.status === "failed" &&
      previous.subject === parent.subject &&
      previous.parent === parent.id &&
      previous.executor === executor &&
      executor &&
      previous.executorSession &&
      previous.executorBinding === binding &&
      adapter?.resumable
    ) {
      const s = db.subject(parent.subject);
      const native = adapter.sessionRevision?.(
        executor,
        home,
        previous.executorSession,
        s.cwd,
      );
      if (continuable(db, previous, native)) {
        // A worker may have finished while the daemon was down. Never
        // accept a later checkout as the one the architect reviewed.
        const workspace = task.reviewedWorkspace;
        if (workspace && workspace === fingerprint(s))
          resumeFrom = {
            job: previous.id,
            attempt: previous.attempt!,
            workspace,
          };
      }
    }
    if (
      task.resume &&
      (!adapter?.resumable ||
        !previous?.executorSession ||
        (route &&
          (!previous.executorTarget ||
            previous.executorRoute?.revision !== route.revision)) ||
        previous.parent !== parent.id ||
        previous.subject !== parent.subject ||
        previous.executor !== executor ||
        !(previous.status === "completed" || resumeFrom) ||
        previous.category !== task.category ||
        previous.executorBinding !== binding)
    ) {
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
    parent.consecutiveHandoffs = (parent.consecutiveHandoffs ?? 0) + 1;
    const child: Run = {
      id: task.jobId ?? id(),
      subject: parent.subject,
      parent: parent.id,
      category: task.category,
      executor,
      executorRoute: route,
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
