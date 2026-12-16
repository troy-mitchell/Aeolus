import { readCommand } from "./command.ts";
import type { AccountConfig } from "./config.ts";
import { credential, revision } from "./credential.ts";
import { readNewApi } from "./newapi/index.ts";
import { readCopilot } from "./copilot/index.ts";
import { builtinItems, type Item } from "./items.ts";

export type { Item } from "./items.ts";
export type { AccountConfig };

// Preserve the legacy path identity independently of scheduling changes.
export function sourceIdentity(config: AccountConfig, dir: string) {
  if ("command" in config) return config.command;
  const { refresh, timeout, ...source } = config;
  return [source, revision(dir, source.credential)];
}

export async function readAccount(
  config: AccountConfig,
  dir: string,
  account: string,
  signal: AbortSignal,
): Promise<{ items: Item[]; billing?: string }> {
  signal.throwIfAborted();
  if ("command" in config)
    return { items: await readCommand(config, dir, account, signal) };
  const token = credential(dir, config.credential);
  if (config.provider === "newapi") return readNewApi(config, token, signal);
  const items = await readCopilot(config, token, signal);
  return { items: builtinItems.parse(items) };
}
