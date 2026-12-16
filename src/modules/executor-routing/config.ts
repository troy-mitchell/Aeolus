import { resolve } from "node:path";
import { z } from "zod";
import type {
  ExecutorConfig,
  RoutedAssignment,
} from "../../contracts/executor.ts";
import { executors } from "../executors/index.ts";
import { digest } from "./state.ts";

export const key = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/);
export const command = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[^\0\r\n]+$/);
export const duration = z
  .string()
  .regex(/^[1-9][0-9]{0,6}[smhd]$/)
  .transform(
    (text) =>
      Number(text.slice(0, -1)) *
      (
        { s: 1000, m: 60000, h: 3600000, d: 86400000 } as Record<string, number>
      )[text.slice(-1)],
  )
  .pipe(z.number().max(86400000 * 30));

const account = z.strictObject({
  command,
  refresh: duration.prefault("10m"),
  timeout: duration.pipe(z.number().max(60000)).prefault("10s"),
});
export type AccountConfig = z.output<typeof account>;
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
const logicalModel = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:/@+-]{0,127}$/);
const platform = z.strictObject({
  executor: z.string().min(1),
  account: key.optional(),
  budget: key.optional(),
  models: z
    .record(logicalModel, z.string().min(1))
    .refine((m) => Object.keys(m).length > 0),
});
const priority = z
  .array(key)
  .min(1)
  .refine((v) => v.length === new Set(v).size);
const route = z.strictObject({
  priority,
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
    account.command = resolve(dir, account.command);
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
    for (const id of Object.values(p.models)) adapter.validateModel(id);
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
    if (entry.priority.some((id) => !Object.hasOwn(config.platforms, id)))
      throw Error("Unknown route platform");
  }
  const names = Object.keys(config.routes);
  if (!config.defaultRoute && names.length === 1)
    config.defaultRoute = names[0];
  if (config.defaultRoute && !Object.hasOwn(config.routes, config.defaultRoute))
    throw Error("Unknown default route");
  return config;
}
export type RoutingConfig = ReturnType<typeof configuration>;

const assignment = z.object({
  route: key.optional(),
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
  return { model, fallbackModels, route, revision: digest(config) };
}
