import { z } from "zod";
import { key } from "./config.ts";

const label = z
  .string()
  .trim()
  .min(1)
  .max(96)
  .regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u);
export const amount = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER);
const fields = {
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
  resetAt: z.iso.datetime({ offset: true }).optional(),
};
const measured = {
  ...fields,
  remaining: amount,
  total: amount.optional(),
};
export const scriptItem = z
  .strictObject(measured)
  .refine((i) => i.total === undefined || i.remaining <= i.total);

const details = {
  used: amount.optional(),
  expiresAt: z.iso.datetime({ offset: true }).optional(),
  displayOnly: z.literal(true).optional(),
};
const limited = z
  .strictObject({
    ...measured,
    ...details,
    unlimited: z.literal(false).optional(),
  })
  .refine((i) => i.total === undefined || i.remaining <= i.total);
const unlimited = z.strictObject({
  ...fields,
  ...details,
  unlimited: z.literal(true),
});
export type MeasuredItem = z.output<typeof limited>;
export type Item = MeasuredItem | z.output<typeof unlimited>;
export const builtinItems = z
  .array(z.union([limited, unlimited]))
  .min(1)
  .max(128)
  .refine((items) => new Set(items.map((i) => i.id)).size === items.length);
