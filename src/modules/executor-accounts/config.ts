import { z } from "zod";
import { site, user } from "./newapi/config.ts";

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

const schedule = {
  refresh: duration.prefault("10m"),
  timeout: duration.pipe(z.number().max(60000)).prefault("10s"),
};
const copilot = z.strictObject({
  provider: z.literal("github-copilot"),
  credential: key,
  billing: z.enum(["ai-credits", "premium-requests"]).optional(),
  ...schedule,
});
const newapi = z.strictObject({
  provider: z.literal("newapi"),
  credential: key,
  baseUrl: site,
  userId: user,
  ...schedule,
});
export type NewApiConfig = z.output<typeof newapi>;
const script = z.strictObject({ command, ...schedule });
export const account = z.union([script, copilot, newapi]);
export type CopilotConfig = z.output<typeof copilot>;
export type CommandConfig = z.output<typeof script>;
export type AccountConfig = z.output<typeof account>;
