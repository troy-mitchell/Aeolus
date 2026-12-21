import { resolve } from "node:path";
import { z } from "zod";
import {
  account,
  command,
  duration,
  key,
} from "../executor-accounts/config.ts";
import {
  complexities,
  type ExecutorConfig,
  type RoutedAssignment,
} from "../../contracts/executor.ts";
import { executors } from "../executors/index.ts";
import { digest } from "./state.ts";

const positive = z.number().positive().max(Number.MAX_SAFE_INTEGER);
const timezone = z
  .string()
  .refine((value) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  })
  .default("UTC");
const metered = {
  account: key,
  item: key,
  timezone,
  reservation: positive.default(1),
  hardLimit: positive.optional(),
};
const emergency = z.strictObject({ multiplier: positive.gt(1) }).optional();
const budget = z.discriminatedUnion("strategy", [
  z.strictObject({ strategy: z.literal("unlimited") }),
  z.strictObject({
    ...metered,
    strategy: z.literal("fixed"),
    limit: positive,
    period: z.enum(["day", "cycle"]).default("day"),
    emergency,
  }),
  z.strictObject({ ...metered, strategy: z.literal("distribute"), emergency }),
  z.strictObject({
    ...metered,
    strategy: z.literal("reserve"),
    reserve: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER),
  }),
]);
export type Budget = z.output<typeof budget>;
const count = z.int().min(1).max(1000);
const failures = z
  .strictObject({
    consecutive: count.default(3),
    window: duration.prefault("2h"),
    samples: count.default(10),
    minimumSamples: count.default(5),
    threshold: count.default(4),
  })
  .refine((f) => f.minimumSamples <= f.samples && f.threshold <= f.samples);
const consecutiveSuccesses = count.default(3);
const active = {
  consecutiveSuccesses,
  interval: duration.prefault("15m"),
  timeout: duration.pipe(z.number().max(60000)).prefault("15s"),
};
const recovery = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("task"), consecutiveSuccesses }),
  z.strictObject({ mode: z.literal("script"), ...active, command }),
  z.strictObject({ mode: z.literal("inference"), ...active }),
]);
const health = z.strictObject({
  failures: failures.prefault({}),
  cooldown: duration.prefault("10m"),
  recovery: recovery.prefault({ mode: "task" }),
});
export type HealthPolicy = z.output<typeof health>;
const logicalModel = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:/@+-]{0,127}$/);
const nativeId = z.string().min(1);
const effort = z.string().min(1);
const range = z.strictObject({ min: effort, standard: effort, max: effort });
const modelSpec = z.union([
  nativeId,
  z.strictObject({
    id: nativeId,
    effort: effort.optional(),
    effortRange: range.optional(),
  }),
]);
const platform = z
  .strictObject({
    executor: z.string().min(1),
    account: key.optional(),
    budget: key.optional(),
    health: health.prefault({}),
    models: z
      .record(logicalModel, modelSpec)
      .refine((m) => Object.keys(m).length > 0),
  })
  .transform((p) => {
    // Keep the original ID map for health, probes and existing route digests.
    const models: Record<string, string> = Object.create(null);
    const efforts: Record<string, string> = Object.create(null);
    const effortRanges: Record<string, z.output<typeof range>> = Object.create(
      null,
    );
    for (const [name, spec] of Object.entries(p.models)) {
      models[name] = typeof spec === "string" ? spec : spec.id;
      if (typeof spec !== "string" && spec.effort !== undefined)
        efforts[name] = spec.effort;
      if (typeof spec !== "string" && spec.effortRange)
        effortRanges[name] = spec.effortRange;
    }
    return {
      ...p,
      models,
      ...(Object.keys(efforts).length ? { efforts } : {}),
      ...(Object.keys(effortRanges).length ? { effortRanges } : {}),
    };
  });
const priority = z
  .array(key)
  .min(1)
  .refine((v) => v.length === new Set(v).size);
const route = z.strictObject({
  priority,
  selector: z
    .union([
      command.transform((path) => ({ command: path, timeout: 10000 })),
      z.strictObject({
        command,
        timeout: duration.pipe(z.number().max(60000)).prefault("10s"),
      }),
    ])
    .optional(),
  emergency: z
    .strictObject({
      when: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\.unhealthy$/),
      use: key,
    })
    .optional(),
  onUnavailable: z.enum(["wait", "ask"]).default("wait"),
});
export const routingSchema = z.strictObject({
  accounts: z.record(key, account).default({}),
  budgets: z.record(key, budget).default({}),
  platforms: z.record(key, platform).default({}),
  routes: z.record(key, route).default({}),
  defaultRoute: key.optional(),
});

export function configuration(
  raw: unknown,
  dir: string,
  aliases: Record<string, ExecutorConfig> = {},
) {
  const result = routingSchema.safeParse(raw);
  if (!result.success)
    throw Error(
      "Invalid delegation.yaml " + result.error.issues[0].path.join("."),
    );
  const config = result.data;
  for (const account of Object.values(config.accounts)) {
    if ("command" in account) account.command = resolve(dir, account.command);
  }
  const used = new Set<string>();
  for (const rule of Object.values(config.budgets)) {
    if (rule.strategy === "unlimited") continue;
    if (!Object.hasOwn(config.accounts, rule.account))
      throw Error("Unknown budget account");
    const source = rule.account + ":" + rule.item;
    if (used.has(source)) throw Error("Share one budget per account item");
    used.add(source);
    if (rule.strategy === "fixed" && rule.period === "cycle" && rule.emergency)
      throw Error("Emergency allowances require a daily budget");
  }
  for (const p of Object.values(config.platforms)) {
    if (!Object.hasOwn(aliases, p.executor))
      throw Error("Unknown platform executor");
    const adapter = executors.get(aliases[p.executor]);
    if (!adapter.validateModel)
      throw Error("Platform executor cannot select models");
    const check = p.health.recovery;
    if (check.mode === "script") check.command = resolve(dir, check.command);
    if (check.mode === "inference" && !adapter.probe)
      throw Error("Executor does not support inference checks");
    for (const [name, id] of Object.entries(p.models)) {
      adapter.validateModel(id, p.efforts?.[name]);
      const bounds = p.effortRanges?.[name];
      if (!bounds) continue;
      const levels = adapter.effortLevels;
      if (!levels) throw Error("Executor cannot bound reasoning effort");
      for (const value of Object.values(bounds))
        adapter.validateModel(id, value);
      const lower = levels.indexOf(bounds.min);
      const upper = levels.indexOf(bounds.max);
      for (const value of [
        bounds.standard,
        p.efforts?.[name] ?? bounds.standard,
      ]) {
        const rank = levels.indexOf(value);
        if (lower < 0 || rank < lower || rank > upper)
          throw Error("Invalid effort range for " + name);
      }
    }
    if (p.account && !Object.hasOwn(config.accounts, p.account))
      throw Error("Unknown platform account");
    if (p.budget) {
      if (!Object.hasOwn(config.budgets, p.budget))
        throw Error("Unknown platform budget");
      const rule = config.budgets[p.budget];
      if (rule.strategy !== "unlimited") {
        if (p.account && p.account !== rule.account)
          throw Error("Platform and budget accounts differ");
        p.account = rule.account;
      }
    }
  }
  for (const entry of Object.values(config.routes)) {
    if (entry.selector)
      entry.selector.command = resolve(dir, entry.selector.command);
    if (entry.priority.some((id) => !Object.hasOwn(config.platforms, id)))
      throw Error("Unknown route platform");
    if (entry.emergency) {
      const { when, use } = entry.emergency;
      const source = when.split(".")[0];
      if (
        use === source ||
        !entry.priority.includes(use) ||
        !entry.priority.includes(source)
      )
        throw Error(
          "Emergency routing requires two distinct platforms in priority",
        );
      const id = config.platforms[use].budget;
      const rule = id && config.budgets[id];
      if (!rule || !("emergency" in rule) || !rule.emergency)
        throw Error("Emergency routing needs a daily multiplier");
    }
  }
  const names = Object.keys(config.routes);
  if (!config.defaultRoute && names.length === 1)
    config.defaultRoute = names[0];
  if (config.defaultRoute && !Object.hasOwn(config.routes, config.defaultRoute))
    throw Error("Unknown default route");
  return config;
}
export type RoutingConfig = ReturnType<typeof configuration>;

// Reconstruct only the pre-range digest. Account, model, fixed effort,
// health, budget, priority and selector changes must all invalidate it.
export function beforeRanges(config: RoutingConfig) {
  const platforms = Object.fromEntries(
    Object.entries(config.platforms).map(
      ([name, { effortRanges, ...platform }]) => [name, platform],
    ),
  );
  return digest({ ...config, platforms });
}

const assignment = z.object({
  route: key.optional(),
  maxComplexity: z.enum(complexities).optional(),
  model: logicalModel,
  fallbackModels: z.array(logicalModel).default([]),
});

export function capture(raw: unknown, config: RoutingConfig): RoutedAssignment {
  const parsed = assignment.safeParse(raw);
  if (!parsed.success)
    throw Error("Expected a model and optional route and fallbackModels");
  const { model, fallbackModels } = parsed.data;
  const route = parsed.data.route ?? config.defaultRoute;
  if (!route || !Object.hasOwn(config.routes, route))
    throw Error("Choose a configured route or defaultRoute");
  const names = [model, ...fallbackModels];
  if (names.length !== new Set(names).size)
    throw Error("Duplicate assignment model");
  for (const name of names)
    if (
      !config.routes[route].priority.some((id) =>
        Object.hasOwn(config.platforms[id].models, name),
      )
    )
      throw Error("Assignment model is unavailable on this route");
  const { maxComplexity } = parsed.data;
  if (maxComplexity)
    for (const platform of config.routes[route].priority) {
      const p = config.platforms[platform];
      if (
        names.some(
          (name) => Object.hasOwn(p.models, name) && !p.effortRanges?.[name],
        )
      )
        throw Error(
          "Adaptive assignments need an effort range on every target",
        );
    }
  return {
    model,
    fallbackModels,
    route,
    revision: digest(config),
    ...(maxComplexity && { maxComplexity }),
  };
}
