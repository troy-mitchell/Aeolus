import type { Quota, CreditLimit } from "../../contracts/quota.ts";

type Gate = {
  blockedAt?: number;
  failures: number;
  retryAt: number;
  // Older builds counted incomplete stream updates as failures.
  failedRead?: true;
  validUntil?: number;
};

export type Evidence = Gate & {
  sample: Quota;
  credits?: CreditLimit[];
  groups?: Record<string, Gate>;
  // A report can update windows without moving the decision clock.
  latest?: number;
};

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
    const boundary = reset(q);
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

// A period with no usage can legitimately lack a reset on first use.
// Once usage has started, an unexplained zero before that boundary
// makes the whole reading suspect, including its other periods.
function prematureZero(next: Quota, old: Quota) {
  return old.windows.find(
    (w) =>
      w.minutes &&
      (w.usedPercent ?? 0) > 0 &&
      w.resetsAt &&
      w.resetsAt * 1000 > next.checkedAt &&
      next.windows.some(
        (v) => v.minutes === w.minutes && v.usedPercent === 0 && !v.resetsAt,
      ),
  );
}

function update(
  next: Quota,
  old: Quota | undefined,
  gate: Gate | undefined,
  report: boolean,
  during?: number,
) {
  const boundary =
    old && !next.setupRequired && prematureZero(next, old)?.resetsAt;
  if (old && boundary && next.state !== "exhausted") {
    const retryAt = Math.min(next.checkedAt + 15000, boundary * 1000);
    return {
      sample: {
        ...old,
        state: "unknown" as const,
        pendingConfirmation: true as const,
      },
      gate: {
        blockedAt: gate?.blockedAt,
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
      old.windows.some(
        (w) =>
          w.resetsAt &&
          w.resetsAt * 1000 > next.checkedAt &&
          !next.windows.some(
            (v) => v.minutes === w.minutes && v.usedPercent !== undefined,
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
      gate: track(next, gate),
    };
  }
  const sample = partial && old ? { ...old } : { ...next };
  if (report || during !== undefined)
    sample.windows = windows(next, old, during);
  if (!partial) return { sample, gate: track(sample, gate) };
  const kept: Gate =
    old && gate
      ? {
          blockedAt: gate.blockedAt,
          failures: gate.failures,
          retryAt: gate.retryAt,
          failedRead: gate.failedRead,
          validUntil: gate.validUntil ?? expiry(old),
        }
      : { blockedAt: gate?.blockedAt, failures: 0, retryAt: 0 };
  if (sample.state === "available")
    kept.retryAt = Math.min(kept.retryAt, expiry(sample));
  return { sample, gate: kept };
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
  const old =
    emptyFailure || previous?.sample.accountScope === q.accountScope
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
