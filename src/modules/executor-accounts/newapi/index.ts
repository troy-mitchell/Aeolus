import { z } from "zod";
import type { NewApiConfig } from "../config.ts";
import { builtinItems, type Item } from "../items.ts";
import { user } from "./config.ts";

const positive = z.number().positive();
const quota = z.int().nonnegative();
const timestamp = z.int().min(0).max(253402300799);
const preferences = {
  subscription_first: "Subscription first",
  wallet_first: "Wallet first",
  subscription_only: "Subscriptions only",
  wallet_only: "Wallet only",
} as const;

const status = z.object({
  quota_display_type: z.enum(["USD", "CNY", "CUSTOM", "TOKENS"]).optional(),
  quota_per_unit: z.number().optional(),
  usd_exchange_rate: z.number().optional(),
  custom_currency_symbol: z.string().optional(),
  custom_currency_exchange_rate: z.number().optional(),
  display_in_currency: z.boolean().optional(),
});
const wallet = z.object({ id: user.optional(), quota });
const subscription = z.object({
  id: user,
  user_id: user.optional(),
  status: z.string().min(1),
  amount_total: quota,
  amount_used: quota,
  start_time: timestamp.optional(),
  end_time: timestamp.optional(),
  next_reset_time: timestamp.optional(),
  allow_wallet_overflow: z.boolean().optional(),
});
const plans = z.array(
  z.union([
    z.object({ subscription }).transform((v) => v.subscription),
    subscription,
  ]),
);
const subscriptions = z.union([
  z.object({
    billing_preference: z
      .enum(Object.keys(preferences) as (keyof typeof preferences)[])
      .optional(),
    subscriptions: plans.optional(),
    all_subscriptions: plans.optional(),
  }),
  plans.transform((subscriptions) => ({
    subscriptions,
    billing_preference: undefined,
    all_subscriptions: undefined,
  })),
]);

function scale(data: z.output<typeof status>) {
  const type = data.quota_display_type;
  if (!type || type === "TOKENS")
    return {
      unit:
        type === "TOKENS" || data.display_in_currency === false
          ? "tokens"
          : "quota",
      convert: (n: number) => n,
    };
  const perUnit = positive.parse(data.quota_per_unit);
  const unit =
    type === "CUSTOM"
      ? z.string().trim().min(1).max(12).parse(data.custom_currency_symbol)
      : type;
  const rate =
    type === "CNY"
      ? positive.parse(data.usd_exchange_rate)
      : type === "CUSTOM"
        ? positive.parse(data.custom_currency_exchange_rate)
        : 1;
  // Keep the original precision until presentation. Rounding a small
  // balance up to a display cent could incorrectly admit a task.
  return { unit, convert: (n: number) => (n * rate) / perUnit };
}

function iso(seconds: number | undefined) {
  if (seconds) return new Date(seconds * 1000).toISOString();
}

export function newApiSnapshot(
  userId: number,
  settings: unknown,
  account: unknown,
  records: unknown,
  now = Date.now(),
) {
  const { unit, convert } = scale(status.parse(settings));
  const balance = wallet.parse(account);
  const data = subscriptions.parse(records);
  const all = data.subscriptions ?? data.all_subscriptions;
  if (!all || (balance.id !== undefined && balance.id !== userId))
    throw Error("Invalid New API account");
  const preference = data.billing_preference;
  const items: Item[] = [];
  let walletBlocked = preference === "subscription_only";
  for (const plan of all) {
    if (plan.user_id !== undefined && plan.user_id !== userId)
      throw Error("Subscription belongs to another account");
    if (
      plan.status !== "active" ||
      (plan.start_time && plan.start_time * 1000 > now) ||
      (plan.end_time !== undefined && plan.end_time * 1000 <= now)
    )
      continue;
    if (
      preference === "subscription_first" &&
      plan.allow_wallet_overflow === false
    )
      walletBlocked = true;
    const common = {
      id: "subscription-" + plan.id,
      name: "Subscription #" + plan.id,
      type: "subscription" as const,
      unit,
      used: convert(plan.amount_used),
      resetAt: iso(plan.next_reset_time),
      expiresAt: iso(plan.end_time),
      displayOnly: preference === "wallet_only" || undefined,
    };
    if (plan.amount_total === 0) items.push({ ...common, unlimited: true });
    else
      items.push({
        ...common,
        total: convert(plan.amount_total),
        remaining: convert(Math.max(0, plan.amount_total - plan.amount_used)),
      });
  }
  items.push({
    id: "wallet",
    name: "Wallet",
    type: "balance",
    unit,
    remaining: convert(balance.quota),
    displayOnly: walletBlocked || undefined,
  });
  return {
    items: builtinItems.parse(items),
    billing: preference && preferences[preference],
  };
}

const maxBytes = 1024 * 1024;
async function get(
  url: string,
  signal: AbortSignal,
  headers?: Record<string, string>,
) {
  const response = await fetch(url, { signal, headers, redirect: "error" });
  if (!response.ok || !response.body) throw Error("New API request failed");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) throw Error("New API response too large");
    chunks.push(chunk);
  }
  const raw = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
  );
  if (!raw || raw.success !== true || raw.data == null)
    throw Error("New API returned no data");
  return raw.data;
}

export async function readNewApi(
  config: NewApiConfig,
  token: string,
  stop: AbortSignal,
) {
  const controller = new AbortController();
  const signal = AbortSignal.any([
    stop,
    controller.signal,
    AbortSignal.timeout(config.timeout),
  ]);
  const root = config.baseUrl + "/api/";
  const headers = {
    Authorization: "Bearer " + token,
    "New-Api-User": String(config.userId),
  };
  try {
    const [settings, account, records] = await Promise.all([
      get(root + "status", signal),
      get(root + "user/self", signal, headers),
      get(root + "subscription/self", signal, headers),
    ]);
    signal.throwIfAborted();
    return newApiSnapshot(config.userId, settings, account, records);
  } finally {
    controller.abort();
  }
}
