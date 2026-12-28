import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { Check, Issue, Readiness } from "../../contracts/environment.ts";
import { home, type Config } from "../../core/config.ts";
import { clientIssue } from "../../core/web-client.ts";
import { readWebToken } from "../../core/web-token.ts";
import { Architects } from "../architects/index.ts";
import { modelIssue } from "../models/index.ts";
import { loadPolicy } from "../delegation/policy.ts";
import { executorIssue, executors } from "../executors/index.ts";
import { localAssignments } from "../delegation/availability.ts";
export { executorIssue } from "../executors/index.ts";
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
        a.localIssue?.(cfg),
        "aeolus setup architect",
        a.id === cfg.architect.adapter,
      ),
    );
  return checks;
}

export function delegationChecks(cfg: Config, state = home) {
  const action = "aeolus setup delegation";
  if (cfg.modules?.delegation?.enabled === false)
    return [check("delegation", "disabled", action, false)];
  const checks: Check[] = [];
  try {
    const { policy, routing } = loadPolicy(cfg);
    const { fixed, routed, incomplete } = localAssignments(
      cfg,
      policy.targets,
      routing,
      state,
    );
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
          issue
            ? (executors.get(cfg.executors[alias]).repair?.(alias) ??
                "aeolus setup executor")
            : action,
          false,
        ),
      );
    }
    const issue = !policy.instructions
      ? "unconfigured"
      : incomplete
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

// A running daemon passes what it found at startup. It keeps serving that.
export function readiness(
  cfg: Config,
  state = home,
  client: () => Issue | undefined = clientIssue,
): Readiness {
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
  if (cfg.web?.enabled) {
    let issue: Issue | undefined;
    const file = join(state, "web.token");
    if (!privatePath(file, false)) issue = "permissions";
    else
      try {
        readWebToken(file);
      } catch {
        issue = "invalid";
      }
    checks.push(
      check(
        "web",
        issue,
        issue === "invalid"
          ? "Replace web.token when stopped"
          : "Protect web.token (0600)",
      ),
    );
    const files = client();
    if (files)
      checks.push(check("web.client", files, "aeolus daemon restart", false));
  } else checks.push(check("web", "disabled", "aeolus setup web", false));
  return { ready: !checks.some((c) => c.level === "required"), checks };
}

export function invalidConfiguration(): Readiness {
  return {
    ready: false,
    checks: [check("configuration", "invalid", "aeolus setup")],
  };
}
