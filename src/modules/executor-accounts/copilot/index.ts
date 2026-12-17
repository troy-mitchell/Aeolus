import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { runBounded } from "../../../core/program.ts";
import type { CopilotConfig } from "../config.ts";
import { amount, type Item } from "../items.ts";

const snapshot = z.object({
  entitlementRequests: z.union([z.literal(-1), amount]),
  usedRequests: amount,
  remainingPercentage: z.number().min(0).max(100),
  isUnlimitedEntitlement: z.boolean(),
  resetDate: z.iso.datetime({ offset: true }).optional(),
});
const quotas = z.object({
  premium_interactions: snapshot.optional(),
  chat: snapshot.optional(),
  completions: snapshot.optional(),
});

export function copilotItems(data: unknown, billing: CopilotConfig["billing"]) {
  const values = quotas.parse(data);
  const items: Item[] = [];
  // The SDK calls the field "requests" on credit plans too. The numeric
  // value alone cannot identify a billing plan or a dollar amount.
  for (const key of ["premium_interactions", "chat", "completions"] as const) {
    const value = values[key];
    if (!value) continue;
    const premium = key === "premium_interactions";
    const credits = premium && billing === "ai-credits";
    const item = {
      id: premium ? (billing ?? "premium") : key,
      name: premium ? "Premium" : key === "chat" ? "Chat" : "Completions",
      type: credits
        ? "credits"
        : premium && !billing
          ? "subscription"
          : "requests",
      unit: credits ? "AI credits" : premium && !billing ? "units" : "requests",
      resetAt: value.resetDate,
      used: value.usedRequests,
    } as const;
    const total = value.entitlementRequests;
    if (value.isUnlimitedEntitlement || total === -1) {
      items.push({ ...item, unlimited: true });
      continue;
    }
    // Overage permissions never extend the included allowance.
    const remaining = Math.max(0, total - value.usedRequests);
    if (
      total &&
      Math.abs((remaining * 100) / total - value.remainingPercentage) > 1
    )
      throw Error("Inconsistent Copilot quota");
    items.push({ ...item, total, remaining });
  }
  return items;
}

export async function readCopilot(
  config: CopilotConfig,
  token: string,
  signal: AbortSignal,
) {
  const home = await mkdtemp(join(tmpdir(), "aeolus-account-"));
  try {
    const { code, stdout } = await runBounded(
      process.execPath,
      [fileURLToPath(new URL("./sdk.ts", import.meta.url))],
      home,
      token,
      config.timeout,
      signal,
      { HOME: home, TMPDIR: home, COPILOT_TELEMETRY_DISABLED: "true" },
    );
    if (code !== 0) throw Error("Copilot quota unavailable");
    return copilotItems(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(stdout)),
      config.billing,
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}
