import { z } from "zod";
import { runJsonProgram } from "../../core/program.ts";
import type { CommandConfig } from "./config.ts";
import { scriptItem } from "./items.ts";

const response = z.strictObject({
  version: z.literal(1),
  items: z
    .array(scriptItem)
    .min(1)
    .max(128)
    .refine((items) => new Set(items.map((i) => i.id)).size === items.length),
});

export async function readCommand(
  config: CommandConfig,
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
