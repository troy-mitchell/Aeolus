import {
  complexities,
  type Complexity,
  type ExecutorTarget,
  type ExecutorDecision,
  type RoutedAssignment,
} from "../../contracts/executor.ts";
import type { Run } from "../../core/db.ts";
import type { RoutingConfig } from "./config.ts";
import type { Budgets, Allowance } from "./budgets.ts";
import type { HealthChecks } from "./health.ts";

export type Candidate = ExecutorTarget & {
  executor: string;
  reason: ExecutorDecision["reason"];
  budget?: Allowance;
};

// The architect can describe a job's difficulty. Only local policy can
// raise its ceiling or name an adapter-specific effort.
export function taskTier(
  assignment: RoutedAssignment | undefined,
  requested?: Complexity,
  verificationOnly = false,
): Complexity | undefined {
  const max = assignment?.maxComplexity;
  if (!max) return;
  const limit = complexities.indexOf(max);
  const rank = complexities.indexOf(requested ?? "standard");
  if (limit < 0 || rank < 0) throw Error("Invalid assignment complexity");
  return verificationOnly ? "routine" : complexities[Math.min(limit, rank)];
}

function matches(run: Run, target: ExecutorTarget, executor: string) {
  if (
    run.executorDeclines?.some(
      (d) => d.platform === target.platform && d.modelId === target.modelId,
    )
  )
    return false;
  const pinned = run.executorTarget;
  return (
    !run.executorResume ||
    (pinned?.platform === target.platform &&
      pinned.model === target.model &&
      pinned.modelId === target.modelId &&
      pinned.effort === target.effort &&
      pinned.account === target.account &&
      run.executor === executor)
  );
}

// Preserve model preference across platforms. A resume has just one
// admissible identity even if the preferred platform has since recovered.
export function candidates(
  config: RoutingConfig,
  budgets: Budgets,
  run: Run,
  health: HealthChecks,
) {
  const assignment = run.executorRoute!;
  const tier = taskTier(
    assignment,
    run.complexity,
    run.member?.verificationOnly,
  );
  const route = config.routes[assignment.route];
  const list: Candidate[] = [];
  for (const model of [assignment.model, ...assignment.fallbackModels]) {
    const reserves: Candidate[] = [];
    for (const platform of route.priority) {
      const p = config.platforms[platform];
      if (!Object.hasOwn(p.models, model)) continue;
      const bounds = p.effortRanges?.[model];
      if (tier && !bounds) throw Error("Missing executor effort range");
      const effort =
        tier && bounds
          ? tier === "complex"
            ? bounds.max
            : tier === "routine"
              ? bounds.min
              : bounds.standard
          : (p.efforts?.[model] ?? bounds?.standard);
      const target = {
        model,
        platform,
        modelId: p.models[model],
        ...(effort !== undefined && { effort }),
        account: p.account,
      };
      if (!matches(run, target, p.executor) || !health.allowed(target))
        continue;
      const budget = p.budget ? budgets.view(p.budget) : undefined;
      if (budget && !budget.eligible) {
        const trigger = route.emergency;
        if (
          trigger?.use !== platform ||
          !health.outage(trigger.when.split(".")[0], model)
        )
          continue;
        const emergency = budgets.view(budget.id, true);
        if (emergency.eligible)
          reserves.push({
            ...target,
            executor: p.executor,
            reason: "emergency",
            budget: emergency,
          });
        continue;
      }
      const reason = run.executorResume
        ? "resume"
        : model !== assignment.model
          ? "fallback model"
          : platform !== route.priority[0]
            ? "alternate platform"
            : "priority";
      list.push({ ...target, executor: p.executor, reason, budget });
    }
    list.push(...reserves);
  }
  return list;
}
