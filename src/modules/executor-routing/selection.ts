import type {
  ExecutorTarget,
  ExecutorDecision,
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
  const route = config.routes[assignment.route];
  const list: Candidate[] = [];
  for (const model of [assignment.model, ...assignment.fallbackModels]) {
    const reserves: Candidate[] = [];
    for (const platform of route.priority) {
      const p = config.platforms[platform];
      if (!Object.hasOwn(p.models, model)) continue;
      const effort = p.efforts?.[model];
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
