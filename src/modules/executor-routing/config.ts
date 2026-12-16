import { resolve } from "node:path";
import { z } from "zod";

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
export const routingSchema = z.strictObject({
  accounts: z.record(key, account).default({}),
  budgets: z.record(key, budget).default({}),
});

export function configuration(raw: unknown, dir: string) {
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
  return config;
}
export type RoutingConfig = ReturnType<typeof configuration>;
