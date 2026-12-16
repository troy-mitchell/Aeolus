import { z } from "zod";
import { runJsonProgram } from "../../core/program.ts";
import { key, type AccountConfig } from "./config.ts";

const label = z
  .string()
  .trim()
  .min(1)
  .max(96)
  .regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u);
const amount = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER);
const item = z
  .strictObject({
    id: key,
    name: label,
    type: z.enum([
      "subscription",
      "balance",
      "credits",
      "requests",
      "tokens",
      "window",
    ]),
    unit: label,
    remaining: amount,
    total: amount.optional(),
    resetAt: z.iso.datetime({ offset: true }).optional(),
  })
  .refine((i) => i.total === undefined || i.remaining <= i.total);
const response = z.strictObject({
  version: z.literal(1),
  items: z
    .array(item)
    .min(1)
    .max(128)
    .refine((items) => new Set(items.map((i) => i.id)).size === items.length),
});

export type Item = z.output<typeof item>;

export async function readCommand(
  config: AccountConfig,
  dir: string,
  account: string,
  signal: AbortSignal,
) {
  const data = await runJsonProgram(
    config.command,
    dir,
    { version: 1, account },
    config.timeout,
    signal,
  );
  return response.parse(data).items;
}
