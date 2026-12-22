import type { Quota, CreditLimit } from "../../contracts/quota.ts";

type Gate = {
  blockedAt?: number;
  failures: number;
  retryAt: number;
  // Older builds counted incomplete stream updates as failures.
  failedRead?: true;
  validUntil?: number;
  // The panel can show a prior period without extending its decision clock.
  cachedWindows?: Quota["windows"];
  // Omitted used periods only guard against an unexplained zero. These
  // reset seconds cannot establish availability or extend a decision.
  usedUntil?: [minutes: number, resetsAt: number][];
};

export type Evidence = Gate & {
  sample: Quota;
  credits?: CreditLimit[];
  groups?: Record<string, Gate>;
  // A report can update windows without moving the decision clock.
  latest?: number;
};

const retainedPeriods = 16;

// Two workers may report the same millisecond. Accept only additional
// evidence of a refusal. A replay may name a previously untyped window,
// but cannot replace a measurement, move a reset or refresh the sample.
export function jointRefusal(old: Quota, next: Quota): Quota | undefined {
  if (
    old.state !== "exhausted" ||
    next.state !== "exhausted" ||
    old.checkedAt !== next.checkedAt ||
    old.accountScope !== next.accountScope ||
    old.groups ||
    next.groups ||
    old.setupRequired ||
    next.setupRequired
  )
    return;
  const windows = [...old.windows];
  let changed = false;
  for (const w of next.windows) {
    if (!w.limited || !w.minutes || w.cached) continue;
    const index = windows.findIndex((row) => row.minutes === w.minutes);
    if (index < 0) {
      if (windows.length >= retainedPeriods) continue;
      windows.push(w);
    } else {
      const prior = windows[index];
      if (
        prior.limited ||
        prior.resetsAt !== w.resetsAt ||
        prior.usedPercent !== w.usedPercent
      )
        continue;
      windows[index] = { ...prior, limited: true };
    }
    changed = true;
  }
  if (changed) return { ...old, windows };
}

function reset(q: Quota) {
  const windows = q.groups?.flatMap((g) => g.windows) ?? q.windows;
  return Math.min(...windows.map((w) => (w.resetsAt ?? Infinity) * 1000));
}

function expiry(q: Quota) {
  return Math.min(q.checkedAt + 60000, reset(q));
}

export function fresh(q: Quota, gate?: Gate) {
  return Date.now() < Math.min(gate?.validUntil ?? Infinity, expiry(q));
}

function track(q: Quota, previous?: Gate): Gate {
  const evidence: Gate = {
    blockedAt: previous?.blockedAt,
    failures: 0,
    retryAt: expiry(q),
    validUntil: expiry(q),
  };
  if (q.state === "exhausted") {
    evidence.blockedAt = q.checkedAt;
    const limited = q.windows.filter((w) => w.limited || w.usedPercent === 100);
    // A different period's reset cannot postpone a check for a refused
    // window with an unknown boundary.
    const boundary = limited.length
      ? Math.min(
          ...limited.map((w) =>
            w.resetsAt ? w.resetsAt * 1000 : q.checkedAt + 60000,
          ),
        )
      : reset(q);
    evidence.retryAt =
      Number.isFinite(boundary) && boundary > q.checkedAt
        ? boundary
        : q.checkedAt + 60000;
  } else if (
    q.state === "available" &&
    fresh(q) &&
    q.checkedAt > (previous?.blockedAt ?? 0)
  ) {
    evidence.blockedAt = undefined;
  } else {
    evidence.failures = Math.min(
      5,
      (previous?.failedRead ? previous.failures : 0) + 1,
    );
    evidence.failedRead = true;
    evidence.retryAt =
      q.checkedAt + Math.min(900000, 60000 * 2 ** (evidence.failures - 1));
  }
  return evidence;
}

// Each absent period expires on its own clock. A control query racing a
// report supplies the decision but keeps usage observed since it started.
function windows(next: Quota, old?: Quota, during?: number) {
  const rows = next.windows.map((w) => ({
    ...w,
    observedAt: w.observedAt ?? next.checkedAt,
  }));
  for (const w of old?.windows ?? []) {
    const at = w.observedAt ?? old!.checkedAt;
    if (
      !w.minutes ||
      next.checkedAt - at >= 60000 ||
      (w.resetsAt && w.resetsAt * 1000 <= Date.now())
    )
      continue;
    const i = rows.findIndex((row) => row.minutes === w.minutes);
    if (during !== undefined && at < during) continue;
    if (i < 0) rows.push({ ...w, observedAt: at });
    else if (during !== undefined) rows[i] = { ...w, observedAt: at };
  }
  return rows.sort((a, b) => (a.minutes ?? 0) - (b.minutes ?? 0));
}

function update(
  next: Quota,
  old: Quota | undefined,
  gate: Gate | undefined,
  report: boolean,
  during?: number,
) {
  // Derive the guard from actual observations, never from the UI cache.
  // Existing records without usedUntil still carry their visible windows.
  const used = new Map<number, number>();
  if (old && !next.setupRequired) {
    if (Array.isArray(gate?.usedUntil)) {
      for (const pair of gate.usedUntil) {
        if (!Array.isArray(pair)) continue;
        const [minutes, at] = pair;
        if (
          Number.isFinite(minutes) &&
          minutes > 0 &&
          Number.isSafeInteger(at) &&
          at * 1000 > next.checkedAt
        )
          used.set(minutes, at);
      }
    }
    for (const w of old.windows)
      if (
        w.minutes &&
        w.resetsAt &&
        w.resetsAt * 1000 > next.checkedAt &&
        (w.limited || (w.usedPercent ?? 0) > 0)
      )
        used.set(w.minutes, w.resetsAt);
  }
  const change = merge(next, old, gate, report, during, used);
  const omitted = [...used].filter(
    ([minutes]) =>
      !change.sample.windows.some((w) => w.minutes === minutes && w.resetsAt),
  );
  if (omitted.length)
    change.gate = {
      ...change.gate,
      usedUntil: omitted.slice(-retainedPeriods),
    };
  return change;
}

function merge(
  next: Quota,
  old: Quota | undefined,
  gate: Gate | undefined,
  report: boolean,
  during: number | undefined,
  used: Map<number, number>,
): { sample: Quota; gate: Gate } {
  const boundary = Math.min(
    ...next.windows.flatMap((w) => {
      const at = w.minutes && used.get(w.minutes);
      return at && !w.resetsAt && w.usedPercent === 0 ? [at] : [];
    }),
  );
  if (old && Number.isFinite(boundary) && next.state !== "exhausted") {
    const retryAt = Math.min(next.checkedAt + 15000, boundary * 1000);
    return {
      sample: {
        ...old,
        state: "unknown" as const,
        pendingConfirmation: true as const,
      },
      gate: {
        blockedAt: gate?.blockedAt,
        cachedWindows: gate?.cachedWindows,
        failures: 0,
        retryAt: report ? Math.min(gate?.retryAt ?? retryAt, retryAt) : retryAt,
      },
    };
  }
  // A sparse stream event cannot confirm a quarantined snapshot or
  // discard the period needed to recognize another premature zero.
  if (
    old?.pendingConfirmation &&
    gate &&
    report &&
    next.state !== "exhausted" &&
    !next.setupRequired &&
    (next.state === "unknown" ||
      [...used.keys()].some(
        (minutes) =>
          !next.windows.some(
            (v) => v.minutes === minutes && v.usedPercent !== undefined,
          ),
      ))
  )
    return { sample: { ...old }, gate };
  const partial = report && next.state === "unknown";
  // Keep the observation clock separate from the failed lookup's
  // backoff. Cached windows never authorize a launch.
  if (
    !report &&
    next.state === "unknown" &&
    !next.windows.length &&
    old &&
    !next.setupRequired
  ) {
    return {
      sample: { ...old, state: "unknown" as const },
      gate: { ...track(next, gate), cachedWindows: gate?.cachedWindows },
    };
  }
  const sample = partial && old ? { ...old } : { ...next };
  if (report || during !== undefined)
    sample.windows = windows(
      next,
      next.state === "exhausted" ? undefined : old,
      during,
    );
  if (!partial) {
    const decision = track(sample, gate);
    if (report && old && next.state === "exhausted" && !next.setupRequired) {
      const retained = new Map<number, Quota["windows"][number]>();
      for (const w of [...(gate?.cachedWindows ?? []), ...old.windows]) {
        if (
          !w.minutes ||
          !w.resetsAt ||
          w.resetsAt * 1000 <= next.checkedAt ||
          w.usedPercent === undefined ||
          next.windows.some((n) => n.minutes === w.minutes)
        )
          continue;
        retained.set(w.minutes, {
          ...w,
          observedAt: w.observedAt ?? old.checkedAt,
        });
      }
      if (retained.size)
        decision.cachedWindows = [...retained.values()].slice(-retainedPeriods);
      // A repeated denial cannot postpone a scheduled check, even
      // after its deadline. Only a completed lookup can reschedule it.
      if (gate?.blockedAt !== undefined)
        decision.retryAt = Math.min(decision.retryAt, gate.retryAt);
    }
    return { sample, gate: decision };
  }
  const kept: Gate =
    old && gate
      ? {
          blockedAt: gate.blockedAt,
          failures: gate.failures,
          retryAt: gate.retryAt,
          failedRead: gate.failedRead,
          cachedWindows: gate.cachedWindows,
          validUntil: gate.validUntil ?? expiry(old),
        }
      : { blockedAt: gate?.blockedAt, failures: 0, retryAt: 0 };
  if (sample.state === "available")
    kept.retryAt = Math.min(kept.retryAt, expiry(sample));
  return { sample, gate: kept };
}

// Only the UI projection receives cached rows. They cannot participate
// in a launch, a block, expiry or a handoff decision.
export function displayWindows(q: Pick<Quota, "windows">, gate?: Gate) {
  const now = Date.now();
  const retained = gate?.cachedWindows?.filter(
    (w) =>
      w.resetsAt &&
      w.resetsAt * 1000 > now &&
      !q.windows.some((n) => n.minutes === w.minutes),
  );
  if (!retained?.length) return q.windows;
  return [
    ...q.windows,
    ...retained.map((w) => ({ ...w, cached: true as const })),
  ].sort((a, b) => (a.minutes ?? 0) - (b.minutes ?? 0));
}

// A missing group in a failed control response retains its own block.
// A partial stream report cannot age another family or reset its backoff.
export function combine(
  q: Quota,
  previous?: Evidence,
  report = false,
  during?: number,
): Evidence {
  // A failed probe has no account identity. Keep the last display only,
  // without treating a new observation or a login error as the same account.
  const emptyFailure =
    !report &&
    q.state === "unknown" &&
    !q.accountScope &&
    !q.setupRequired &&
    !q.windows.length &&
    !q.groups &&
    !q.usageCredits;
  if (
    previous?.sample.accountScope &&
    q.accountScope &&
    previous.sample.accountScope !== q.accountScope
  )
    previous = undefined;
  const old =
    !q.setupRequired &&
    (emptyFailure || previous?.sample.accountScope === q.accountScope)
      ? previous?.sample
      : undefined;
  const { sample, gate } = update(q, old, previous, report, during);
  const evidence: Evidence = {
    sample,
    ...gate,
    latest: Math.max(previous?.latest ?? 0, q.checkedAt),
  };
  if (q.groups || previous?.groups) {
    const ids = new Set([
      ...(q.groups ?? []).map((g) => g.id),
      ...Object.keys(previous?.groups ?? {}),
    ]);
    const groups = [];
    const entries: [string, Gate][] = [];
    for (const id of ids) {
      const previousGroup = old?.groups?.find((g) => g.id === id);
      const incoming = q.groups?.find((g) => g.id === id);
      const change = update(
        incoming ?? { state: "unknown", windows: [], checkedAt: q.checkedAt },
        previousGroup,
        previous?.groups?.[id],
        report,
        during,
      );
      entries.push([id, change.gate]);
      const source =
        incoming ??
        (report || (q.state === "unknown" && !q.setupRequired)
          ? previousGroup
          : undefined);
      if (source) groups.push({ ...change.sample, id, name: source.name });
    }
    if (
      groups.some((g) => g.pendingConfirmation) &&
      sample.state === "available"
    ) {
      sample.state = "unknown";
      sample.pendingConfirmation = true;
      evidence.blockedAt = previous?.blockedAt;
    }
    evidence.groups = Object.fromEntries(entries);
    sample.groups = groups.length ? groups : undefined;
  }
  return evidence;
}
