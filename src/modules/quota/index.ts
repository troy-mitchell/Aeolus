import type { Store } from "../../core/db.ts";
import type { Config } from "../../core/config.ts";
import { Architects } from "../architects/index.ts";
import { forGroup, unknown, type Quota } from "../../contracts/quota.ts";
export type { Quota } from "../../contracts/quota.ts";

type Gate = {
  blockedAt?: number;
  failures: number;
  retryAt: number;
};

type Evidence = Gate & {
  sample: Quota;
  groups?: Record<string, Gate>;
};

function reset(q: Quota) {
  const windows = q.groups?.flatMap((g) => g.windows) ?? q.windows;
  return Math.min(...windows.map((w) => (w.resetsAt ?? Infinity) * 1000));
}
function fresh(q: Quota) {
  return Date.now() - q.checkedAt <= 60000 && reset(q) > Date.now();
}

function track(q: Quota, previous?: Gate): Gate {
  const evidence: Gate = {
    blockedAt: previous?.blockedAt,
    failures: 0,
    retryAt: Math.min(q.checkedAt + 60000, reset(q)),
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
    evidence.failures = Math.min(5, (previous?.failures ?? 0) + 1);
    evidence.retryAt =
      q.checkedAt + Math.min(900000, 60000 * 2 ** (evidence.failures - 1));
  }
  return evidence;
}

export class Quotas {
  private values = new Map<string, Evidence>();
  private storage?: Store;
  private controller = new AbortController();
  stop() {
    this.controller.abort();
  }
  private pending = new Map<string, Promise<void>>();
  private active: (adapter: string) => boolean;
  private catalog: Architects;
  constructor(
    active: (adapter: string) => boolean = () => false,
    catalog = new Architects(),
    storage?: Store,
  ) {
    this.storage = storage;
    if (storage)
      for (const row of storage.db.prepare("SELECT * FROM quota_state").all())
        this.values.set(String(row.adapter), JSON.parse(String(row.body)));
    this.catalog = catalog;
    this.active = active;
  }
  // Rolling updates can omit a window. Keep only unexpired evidence from the same account view.
  observe(adapter: string, q: Quota) {
    const old = this.values.get(adapter)?.sample;
    if (
      old &&
      (old.checkedAt > q.checkedAt ||
        (old.checkedAt === q.checkedAt &&
          (old.state === "exhausted" || q.state !== "exhausted")))
    )
      return;
    const windows = [...q.windows];
    if (old && q.checkedAt - old.checkedAt < 60000) {
      for (const w of old.windows)
        if (
          q.checkedAt - (w.observedAt ?? old.checkedAt) < 60000 &&
          w.minutes &&
          !windows.some((next) => next.minutes === w.minutes) &&
          (!w.resetsAt || w.resetsAt > Date.now() / 1000)
        )
          windows.push({ ...w, observedAt: w.observedAt ?? old.checkedAt });
    }
    windows.sort((a, b) => (a.minutes ?? 0) - (b.minutes ?? 0));
    this.record(adapter, { ...q, windows });
  }
  record(adapter: string, q: Quota) {
    const previous = this.values.get(adapter);
    if (
      previous &&
      (q.checkedAt < previous.sample.checkedAt ||
        (q.checkedAt === previous.sample.checkedAt &&
          (previous.sample.state === "exhausted" || q.state !== "exhausted")))
    )
      return;
    const evidence: Evidence = { sample: q, ...track(q, previous) };
    // Update all families in one write. Failed probes preserve each block,
    // even if the account response no longer includes the affected family.
    if (q.groups || previous?.groups) {
      const ids = new Set([
        ...(q.groups ?? []).map((g) => g.id),
        ...Object.keys(previous?.groups ?? {}),
      ]);
      evidence.groups = Object.fromEntries(
        [...ids].map((id) => {
          const group = forGroup(q, id);
          return [
            id,
            track({ ...group, groups: undefined }, previous?.groups?.[id]),
          ];
        }),
      );
    }
    this.storage?.db
      .prepare(
        "INSERT INTO quota_state VALUES(?,?) ON CONFLICT(adapter) DO UPDATE SET body=excluded.body",
      )
      .run(adapter, JSON.stringify(evidence));
    this.values.set(adapter, evidence);
  }
  current(adapter: string, group?: string): Quota {
    const q = this.values.get(adapter)?.sample;
    if (!q) return unknown();
    const sample = fresh(q) ? q : { ...q, state: "unknown" as const };
    if (!q.groups) return forGroup(sample, group);
    const groups = q.groups.map((g) =>
      fresh(g) ? g : { ...g, state: "unknown" as const },
    );
    return forGroup({ ...sample, groups }, group);
  }
  private gate(adapter: string, group?: string): Gate | undefined {
    const evidence = this.values.get(adapter);
    return group === undefined
      ? evidence
      : (evidence?.groups?.[group] ?? evidence);
  }
  blocked(adapter: string, group?: string) {
    return this.gate(adapter, group)?.blockedAt !== undefined;
  }
  due(adapter: string, group?: string) {
    return (
      (this.retryAt(adapter, group) ?? 0) <= Date.now() && !this.active(adapter)
    );
  }
  retryAt(adapter: string, group?: string) {
    return this.gate(adapter, group)?.retryAt;
  }
  async refresh(cfg: Config, only?: string, automatic = false) {
    const { signal } = this.controller;
    signal.throwIfAborted();
    const adapters = this.catalog.enabled(cfg);
    await Promise.all(
      adapters.map(async ({ id: adapter, readQuota }) => {
        if (only !== undefined && adapter !== only) return;
        if (this.active(adapter)) return;
        const pending = this.pending.get(adapter);
        if (pending) return pending;
        const previous = this.values.get(adapter);
        if (
          automatic &&
          previous &&
          previous.retryAt > Date.now() &&
          Object.values(previous.groups ?? {}).every(
            (g) => g.retryAt > Date.now(),
          )
        )
          return;
        const task = readQuota(cfg, signal)
          .catch(unknown)
          .then((q) => {
            // A worker may have started and reported a newer observation during the lookup.
            if (
              !signal.aborted &&
              this.values.get(adapter) === previous &&
              !this.active(adapter)
            )
              this.record(adapter, q);
          })
          .finally(() => this.pending.delete(adapter));
        this.pending.set(adapter, task);
        return task;
      }),
    );
    return Object.fromEntries(
      adapters.map(({ id, quotaGroup }) => [
        id,
        this.current(
          id,
          quotaGroup?.(
            id === cfg.architect.adapter ? cfg.architect.model : undefined,
          ),
        ),
      ]),
    );
  }
}
