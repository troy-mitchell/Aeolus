import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { Check, Issue, Readiness } from "../../contracts/environment.ts";
import { home, type Config } from "../../core/config.ts";
import { Architects } from "../architects/index.ts";
import { modelIssue } from "../models/index.ts";
import { loadPolicy } from "../delegation/policy.ts";
import { executors } from "../executors/index.ts";
import { candidates } from "../executors/pi/binary.ts";

function check(
  id: string,
  issue: Issue | undefined,
  action: string,
  required = true,
): Check {
  return issue
    ? { id, issue, action, level: required ? "required" : "warning" }
    : { id, level: "ok" };
}

export function fastIssue(cfg: Config): Issue | undefined {
  if (cfg.modules?.mainstage?.enabled === false) return "disabled";
  if (!cfg.models?.fast) return "unconfigured";
  return modelIssue(cfg.models.fast);
}

export function requirements(
  cfg: Config,
  registry = new Architects(),
): Check[] {
  const checks = [check("fast", fastIssue(cfg), "aeolus setup console")];
  const enabled = registry.enabled(cfg);
  if (!enabled.some((a) => a.id === cfg.architect.adapter))
    throw Error("Unknown or disabled default architect");
  for (const a of enabled)
    checks.push(
      check(
        "architect." + a.id,
        a.localIssue?.(),
        "aeolus setup architect",
        a.id === cfg.architect.adapter,
      ),
    );
  return checks;
}

export function executorIssue(
  cfg: Config,
  alias: string,
  routed: boolean,
  state = home,
) {
  const options = Object.hasOwn(cfg.executors, alias)
    ? cfg.executors[alias]
    : undefined;
  if (!options) return "unconfigured" as const;
  return executors.get(options).localIssue?.(alias, options, state, routed);
}

export function delegationChecks(cfg: Config, state = home) {
  const action = "aeolus setup delegation";
  if (cfg.modules?.delegation?.enabled === false)
    return [check("delegation", "disabled", action, false)];
  const checks: Check[] = [];
  try {
    const { policy, routing } = loadPolicy(cfg);
    const fixed = new Set<string>();
    const routed = new Set<string>();
    let unavailable = false;
    for (const target of Object.values(policy.targets)) {
      if (typeof target === "string") {
        fixed.add(target);
        if (executorIssue(cfg, target, false, state)) unavailable = true;
      } else {
        const options = routing.routes[target.route].priority
          .map((id) => routing.platforms[id])
          .filter((p) =>
            [target.model, ...target.fallbackModels].some((m) =>
              Object.hasOwn(p.models, m),
            ),
          );
        for (const p of options) routed.add(p.executor);
        if (!options.some((p) => !executorIssue(cfg, p.executor, true, state)))
          unavailable = true;
      }
    }
    for (const alias of Object.keys(cfg.executors)) {
      const used = fixed.has(alias) || routed.has(alias);
      const issue = executorIssue(
        cfg,
        alias,
        !fixed.has(alias) && routed.has(alias),
        state,
      );
      checks.push(
        check(
          "executor." + alias,
          issue ?? (used ? undefined : "unused"),
          issue ? "aeolus setup executor" : action,
          false,
        ),
      );
    }
    const issue = !policy.instructions
      ? "unconfigured"
      : unavailable
        ? "unavailable"
        : undefined;
    checks.push(check("delegation", issue, action, policy.required));
  } catch {
    checks.push(check("delegation", "invalid", action));
  }
  return checks;
}

function privatePath(path: string, directory: boolean) {
  try {
    const st = lstatSync(path, { throwIfNoEntry: false });
    return (
      !st ||
      (st.uid === process.getuid?.() &&
        !(st.mode & 0o077) &&
        (directory ? st.isDirectory() : st.isFile() && st.nlink === 1))
    );
  } catch {
    return false;
  }
}

export function readiness(cfg: Config, state = home): Readiness {
  const checks = [
    ...requirements(cfg),
    check(
      "state",
      privatePath(state, true) ? undefined : "permissions",
      "Protect AEOLUS_HOME (0700)",
    ),
    ...delegationChecks(cfg, state),
  ];
  if (
    !Object.keys(cfg.executors).length &&
    cfg.modules?.delegation?.enabled !== false
  )
    checks.push(
      check(
        "pi",
        candidates().length ? "unused" : "missing",
        "aeolus setup executor",
        false,
      ),
    );
  if (cfg.web?.enabled)
    checks.push(
      check(
        "web",
        privatePath(join(state, "web.token"), false)
          ? undefined
          : "permissions",
        "Protect web.token (0600)",
      ),
    );
  else checks.push(check("web", "disabled", "aeolus setup web", false));
  return { ready: !checks.some((c) => c.level === "required"), checks };
}

export function invalidConfiguration(): Readiness {
  return {
    ready: false,
    checks: [check("configuration", "invalid", "aeolus setup")],
  };
}
