type Window = {
  observedAt?: number;
  usedPercent?: number;
  resetsAt?: number;
  minutes?: number;
};
type Capacity = {
  state: "available" | "exhausted" | "unknown";
  checkedAt: number;
  windows: Window[];
};
// Some clients report separate model families in a single account query.
// A window belongs only to its own group, even for equal durations.
export type QuotaGroup = Capacity & { id: string; name: string };
export type Quota = Capacity & { groups?: QuotaGroup[] };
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
