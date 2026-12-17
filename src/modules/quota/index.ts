import type { Store } from "../../core/db.ts";
import { architectModel, type Config } from "../../core/config.ts";
import { Architects } from "../architects/index.ts";
import { forGroup, unknown, type Quota } from "../../contracts/quota.ts";
export type { Quota } from "../../contracts/quota.ts";

import { combine, fresh, type Evidence } from "./samples.ts";

// Native deadlines are shorter. Keep the shared slot bounded even if
// a reader disconnects without settling its promise.
async function lookupQuota(
  read: (signal: AbortSignal) => Promise<Quota>,
  shutdown: AbortSignal,
) {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), 16000);
  const signal = AbortSignal.any([shutdown, deadline.signal]);
  try {
    if (signal.aborted) return unknown();
    return await Promise.race([
      new Promise<Quota>((resolve) =>
        signal.addEventListener("abort", () => resolve(unknown()), {
          once: true,
        }),
      ),
      read(signal),
    ]);
  } catch {
    return unknown();
  } finally {
    clearTimeout(timer);
  }
}

type Lookup = {
  task: Promise<void>;
  superseded: boolean;
  demand: boolean;
};

export class Quotas {
  private values = new Map<string, Evidence>();
  private storage?: Store;
  private controller = new AbortController();
  stop() {
    this.controller.abort();
  }
  private pending = new Map<string, Lookup>();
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
  observe(adapter: string, q: Quota) {
    this.store(adapter, q, true);
  }
  record(adapter: string, q: Quota) {
    this.store(adapter, q, false);
  }
  private store(adapter: string, q: Quota, report: boolean, during?: number) {
    const previous = this.values.get(adapter);
    const last = previous?.latest ?? previous?.sample.checkedAt;
    const partial =
      report &&
      q.state === "unknown" &&
      !q.groups?.some((g) => g.state !== "unknown");
    if (
      previous &&
      last !== undefined &&
      ((q.checkedAt < last &&
        (during === undefined ||
          q.checkedAt < during ||
          q.checkedAt <= previous.sample.checkedAt)) ||
        (q.checkedAt === last &&
          ((previous.sample.state === "exhausted" &&
            previous.sample.checkedAt === last) ||
            (q.state !== "exhausted" &&
              (partial ||
                (previous.sample.checkedAt === last &&
                  previous.sample.state !== "unknown"))))))
    )
      return;
    const evidence = combine(q, previous, report, during);
    this.storage?.db
      .prepare(
        "INSERT INTO quota_state VALUES(?,?) ON CONFLICT(adapter) DO UPDATE SET body=excluded.body",
      )
      .run(adapter, JSON.stringify(evidence));
    this.values.set(adapter, evidence);
    const lookup = this.pending.get(adapter);
    if (
      lookup &&
      (!partial ||
        (previous && previous.sample.accountScope !== q.accountScope))
    )
      lookup.superseded = true;
  }
  current(adapter: string, group?: string): Quota {
    const stored = this.values.get(adapter);
    if (!stored) return unknown();
    const { accountScope, ...q } = stored.sample;
    const sample = fresh(q, stored) ? q : { ...q, state: "unknown" as const };
    if (!q.groups) return forGroup(sample, group);
    const groups = q.groups.map((g) =>
      fresh(g, stored.groups?.[g.id]) ? g : { ...g, state: "unknown" as const },
    );
    return forGroup({ ...sample, groups }, group);
  }
  private gate(adapter: string, group?: string) {
    const evidence = this.values.get(adapter);
    return group === undefined
      ? evidence
      : (evidence?.groups?.[group] ?? evidence);
  }
  blocked(adapter: string, group?: string) {
    return this.gate(adapter, group)?.blockedAt !== undefined;
  }
  needsSetup(adapter: string, group?: string) {
    return (
      this.values.get(adapter)?.sample.setupRequired === true ||
      (this.gate(adapter, group)?.failures ?? 0) >= 3
    );
  }
  due(adapter: string, group?: string, demand = false) {
    const gate = this.gate(adapter, group);
    if (this.active(adapter)) {
      if (!demand || !this.catalog.get(adapter).concurrentQuota) return false;
      // Disregard legacy failure counters from sparse worker updates once.
      if (gate?.failures && !gate.failedRead && !gate.blockedAt) return true;
    }
    return (gate?.retryAt ?? 0) <= Date.now();
  }
  retryAt(adapter: string, group?: string) {
    return this.gate(adapter, group)?.retryAt;
  }
  async refresh(
    cfg: Config,
    only?: string,
    automatic = false,
    demand?: { group?: string },
  ) {
    const { signal } = this.controller;
    signal.throwIfAborted();
    const adapters = this.catalog.enabled(cfg);
    await Promise.all(
      adapters.map(async ({ id: adapter, readQuota }) => {
        if (only !== undefined && adapter !== only) return;
        const required = demand !== undefined && only === adapter;
        if (
          required
            ? !this.due(adapter, demand.group, true)
            : this.active(adapter)
        )
          return;
        const pending = this.pending.get(adapter);
        if (pending) {
          pending.demand ||= required;
          return pending.task;
        }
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
        const start = Date.now();
        // Native readers bound their own I/O and honor shutdown. Keep
        // ordinary background refreshes suppressed if a turn starts.
        const lookup: Lookup = {
          superseded: false,
          demand: required,
          task: Promise.resolve(),
        };
        this.pending.set(adapter, lookup);
        lookup.task = lookupQuota((s) => readQuota(cfg, s), signal)
          .then((q) => {
            if (
              signal.aborted ||
              lookup.superseded ||
              (!lookup.demand && this.active(adapter))
            )
              return;
            const current = this.values.get(adapter);
            if (
              current !== previous &&
              current?.sample.accountScope !== undefined &&
              q.accountScope !== undefined &&
              current.sample.accountScope !== q.accountScope
            )
              return;
            this.store(
              adapter,
              q,
              false,
              current !== previous ? start : undefined,
            );
          })
          .finally(() => this.pending.delete(adapter));
        return lookup.task;
      }),
    );
    return Object.fromEntries(
      adapters.map(({ id, quotaGroup }) => [
        id,
        this.current(id, quotaGroup?.(architectModel(cfg, id))),
      ]),
    );
  }
}
