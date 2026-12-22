import type { Config } from "../../core/config.ts";
import type { Run } from "../../core/db.ts";
import type { RoutingConfig } from "../executor-routing/config.ts";
import { executorIssue } from "../executors/index.ts";

type Targets = NonNullable<Run["policy"]>["targets"];

// Check local prerequisites only. Account allowance, health, selectors and
// capacity remain the responsibility of admission at the time of launch.
export function localAssignments(
  cfg: Config,
  targets: Targets,
  routing: RoutingConfig,
  state: string,
) {
  const fixed = new Set<string>();
  const routed = new Set<string>();
  const available = new Set<string>();
  const checked = new Map<string, boolean>();
  function usable(alias: string, route: boolean) {
    const key = (route ? "route:" : "fixed:") + alias;
    if (!checked.has(key))
      checked.set(key, !executorIssue(cfg, alias, route, state));
    return checked.get(key);
  }
  for (const [category, target] of Object.entries(targets)) {
    if (typeof target === "string") {
      fixed.add(target);
      if (usable(target, false)) available.add(category);
    } else {
      const models = [target.model, ...target.fallbackModels];
      for (const id of routing.routes[target.route].priority) {
        const platform = routing.platforms[id];
        if (!models.some((model) => Object.hasOwn(platform.models, model)))
          continue;
        routed.add(platform.executor);
        if (usable(platform.executor, true)) available.add(category);
      }
    }
  }
  return {
    fixed,
    routed,
    available,
    incomplete: available.size !== Object.keys(targets).length,
  };
}
