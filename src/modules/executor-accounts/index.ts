import { readCommand } from "./command.ts";
import type { AccountConfig } from "./config.ts";

export type { Item } from "./command.ts";
export type { AccountConfig };

// Preserve the legacy path identity independently of scheduling changes.
export function sourceIdentity(config: AccountConfig) {
  return config.command;
}

export async function readAccount(
  config: AccountConfig,
  dir: string,
  account: string,
  signal: AbortSignal,
) {
  return readCommand(config, dir, account, signal);
}
