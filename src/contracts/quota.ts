import { createHash } from "node:crypto";

// Bound a live client's silence exemption to a weekly window plus margin.
export const maxNativeRetryMs = 8 * 86400000;

// Only a digest crosses the worker boundary. Never expose it on the API.
export function accountScope(id: unknown) {
  return typeof id === "string" && id.length
    ? createHash("sha256").update(id).digest("hex")
    : undefined;
}

type Window = {
  observedAt?: number;
  // A named subscription period refused use. No measured percentage
  // is implied. Cached rows only appear in the display projection.
  limited?: true;
  cached?: true;
  usedPercent?: number;
  resetsAt?: number;
  minutes?: number;
};
type Capacity = {
  // Display the last observation while a contradictory read awaits verification.
  pendingConfirmation?: true;
  state: "available" | "exhausted" | "unknown";
  checkedAt: number;
  windows: Window[];
};
// Some clients report separate model families in a single account query.
// A window belongs only to its own group, even for equal durations.
export type QuotaGroup = Capacity & { id: string; name: string };
// A credit refusal applies to the selected model, not to subscription periods.
export type CreditLimit = {
  model: string;
  checkedAt: number;
  resetsAt?: number;
};
export const creditKey = (model?: string) =>
  "credits:" + (model || "native default");
export type Quota = Capacity & {
  // Worker evidence and the separately projected list for account display.
  creditLimit?: CreditLimit;
  creditLimits?: CreditLimit[];
  usageCredits?: {
    state: "disabled" | "unavailable" | "limit_reached" | "available";
    checkedAt: number;
  };
  groups?: QuotaGroup[];
  accountScope?: string;
  setupRequired?: true;
};
export const unknown = (): Quota => ({
  state: "unknown",
  checkedAt: Date.now(),
  windows: [],
});

export function forGroup(q: Quota, id?: string): Quota {
  if (id === undefined) return q;
  const group = q.groups?.find((g) => g.id === id);
  return {
    ...q,
    pendingConfirmation: group?.pendingConfirmation,
    checkedAt: group?.checkedAt ?? q.checkedAt,
    state: group?.state ?? "unknown",
    windows: group?.windows ?? [],
  };
}

export function window(
  used: unknown,
  reset: unknown,
  minutes: unknown,
): Window[] {
  const usedPercent =
    typeof used === "number" && used >= 0 && used <= 100 ? used : undefined;
  const resetsAt =
    typeof reset === "number" && Number.isSafeInteger(reset) && reset > 0
      ? reset
      : undefined;
  if (usedPercent === undefined && resetsAt === undefined) return [];
  return [
    {
      usedPercent,
      resetsAt,
      minutes: typeof minutes === "number" && minutes > 0 ? minutes : undefined,
    },
  ];
}
