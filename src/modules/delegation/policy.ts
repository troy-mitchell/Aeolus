import { parse } from "yaml";
import { existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { home, type Config } from "../../core/config.ts";
import type { Run } from "../../core/db.ts";
import { capture, configuration } from "../executor-routing/config.ts";

const fixed = `# Delegation rules
Understand the request, break it into tasks, and verify the results.
You may make very small changes yourself. For example, fix a typo directly if the impact is clear and easy to verify.
A small diff can have a large impact. Take particular care with permissions, data migrations, and public interfaces.
Use the assignments below for other work. You may handle unassigned work directly. Honor explicit delegation requests even for minor changes.
Include the goal, constraints, and acceptance checks. Review existing results and finish only outstanding work. Report any required executor that is unavailable.`;
function fields(obj: unknown, allowed: string[], name: string) {
  if (
    !obj ||
    typeof obj !== "object" ||
    Array.isArray(obj) ||
    Object.keys(obj).some((k) => !allowed.includes(k))
  )
    throw Error("Invalid assignment field " + name);
}
function parsePolicy(text: string, cfg: Config) {
  const doc = parse(text, { maxAliasCount: 0, prettyErrors: false });
  fields(
    doc,
    [
      "assignments",
      "requireDelegation",
      "accounts",
      "budgets",
      "platforms",
      "routes",
      "defaultRoute",
    ],
    "delegation.yaml",
  );
  const { assignments = {}, requireDelegation = false, ...options } = doc;
  const routing = configuration(options, cfg.dir, cfg.executors);
  if (typeof requireDelegation !== "boolean")
    throw Error("requireDelegation must be a boolean");
  if (
    !assignments ||
    typeof assignments !== "object" ||
    Array.isArray(assignments)
  )
    throw Error("Invalid assignments");
  const targets: NonNullable<Run["policy"]>["targets"] = Object.create(null);
  const lines: string[] = [];
  for (const [category, item] of Object.entries<any>(assignments)) {
    const fixedAlias = item && Object.hasOwn(item, "executor");
    fields(
      item,
      fixedAlias
        ? ["scope", "executor"]
        : ["scope", "model", "route", "fallbackModels"],
      category,
    );
    if (
      !/^[\p{L}\p{N}_-]+$/u.test(category) ||
      typeof item.scope !== "string" ||
      !item.scope.trim() ||
      /[\n\r]/.test(item.scope)
    )
      throw Error("Invalid assignments." + category + ".scope");
    if (!fixedAlias) {
      const target = capture(item, routing);
      targets[category] = target;
      lines.push("- " + category + " · " + item.scope + " → " + target.model);
      continue;
    }
    if (
      typeof item.executor !== "string" ||
      !Object.hasOwn(cfg.executors, item.executor)
    )
      throw Error("Unknown executor assignments." + category + ".executor");
    targets[category] = item.executor;
    lines.push("- " + category + " · " + item.scope + " → " + item.executor);
  }
  if (requireDelegation && !lines.length)
    throw Error("Required delegation needs assignments");
  if (requireDelegation)
    lines.push("Delegate all execution work, including minor changes.");
  return {
    routing,
    policy: {
      required: requireDelegation,
      targets,
      instructions: lines.length ? [fixed, "", ...lines].join("\n") : "",
    },
  };
}
export function compile(text: string, cfg: Config): NonNullable<Run["policy"]> {
  return parsePolicy(text, cfg).policy;
}
export function loadPolicy(cfg: Config) {
  const file = join(cfg.dir, "delegation.yaml");
  return parsePolicy(existsSync(file) ? readFileSync(file, "utf8") : "{}", cfg);
}
export function preparePolicy(r: Run, cfg: Config) {
  r.policy ??= loadPolicy(cfg).policy;
  if (!r.policy.instructions) return;
  const dir = join(home, "instructions", r.id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, "delegation.md"), r.policy.instructions, {
    mode: 0o600,
  });
  return r.policy.instructions;
}
