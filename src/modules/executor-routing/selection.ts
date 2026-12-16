import type {
  ExecutorTarget,
  ExecutorDecision,
} from "../../contracts/executor.ts";
import type { Run } from "../../core/db.ts";
import type { RoutingConfig } from "./config.ts";
import type { Budgets, Allowance } from "./budgets.ts";

export type Candidate = ExecutorTarget & {
  executor: string;
  reason: ExecutorDecision["reason"];
  budget?: Allowance;
};

// Preserve model preference across platforms. A resume has just one
// admissible identity even if the preferred platform has since recovered.
export function candidates(config: RoutingConfig, budgets: Budgets, run: Run) {
  const assignment = run.executorRoute!;
  const route = config.routes[assignment.route];
  const models = [assignment.model, ...assignment.fallbackModels];
  const list: Candidate[] = [];
  for (const model of models) {
    for (const platform of route.priority) {
      const p = config.platforms[platform];
      if (!Object.hasOwn(p.models, model)) continue;
      const modelId = p.models[model];
      if (
        run.executorResume &&
        (run.executorTarget?.platform !== platform ||
          run.executorTarget.model !== model ||
          run.executorTarget.modelId !== modelId ||
          run.executorTarget.account !== p.account ||
          run.executor !== p.executor)
      )
        continue;
      const budget = p.budget ? budgets.view(p.budget) : undefined;
      if (budget && !budget.eligible) continue;
      const reason = run.executorResume
        ? "resume"
        : model !== assignment.model
          ? "fallback model"
          : platform !== route.priority[0]
            ? "alternate platform"
            : "priority";
      list.push({
        executor: p.executor,
        model,
        modelId,
        platform,
        account: p.account,
        reason,
        budget,
      });
    }
  }
  return list;
}
