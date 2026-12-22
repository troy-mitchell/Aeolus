import type { Store } from "../../core/db.ts";
import { architectModel, type Config } from "../../core/config.ts";
import { Architects } from "../architects/index.ts";
import {
  creditKey,
  forGroup,
  unknown,
  type CreditLimit,
  type Quota,
} from "../../contracts/quota.ts";
export type { Quota } from "../../contracts/quota.ts";

import {
  combine,
  displayWindows,
  fresh,
  jointRefusal,
  type Evidence,
} from "./samples.ts";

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
  started: number;
  task: Promise<void>;
  superseded: boolean;
  allowBusy: boolean;
};

// A fresh subscription balance cannot confirm model credits.
function recovered(q: Quota, c: CreditLimit) {
  return (
    q.usageCredits?.state === "available" &&
    q.usageCredits.checkedAt > c.checkedAt
  );
}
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
    this.store(adapter, q, "report");
  }
  record(adapter: string, q: Quota) {
    this.store(adapter, q, "record");
  }
  private store(
    adapter: string,
    q: Quota,
    source: "report" | "record" | "lookup",
    during?: number,
  ) {
    const report = source === "report";
    const previous = this.values.get(adapter);
    const denied = q.creditLimit;
    if (denied) {
      const old = previous?.credits?.find((c) => c.model === denied.model);
      if (old && old.checkedAt >= denied.checkedAt) return;
      if (
        previous?.sample.accountScope &&
        q.accountScope &&
        previous.sample.accountScope !== q.accountScope &&
        previous.sample.checkedAt >= q.checkedAt
      )
        return;
      if (
        previous &&
        recovered(previous.sample, denied) &&
        (!previous.sample.accountScope ||
          !q.accountScope ||
          previous.sample.accountScope === q.accountScope)
      )
        return;
      // Keep the account evidence independent, even on repeated worker reads.
      const same =
        !q.accountScope ||
        !previous?.sample.accountScope ||
        previous.sample.accountScope === q.accountScope;
      const base = same ? previous : undefined;
      const evidence =
        base && (!q.windows.length || base.sample.checkedAt >= q.checkedAt)
          ? base
          : combine(
              {
                ...unknown(),
                checkedAt: q.checkedAt,
                accountScope: q.accountScope ?? base?.sample.accountScope,
                windows: q.windows,
              },
              base,
              true,
            );
      const credits = [
        ...(evidence.credits ?? []).filter((c) => c.model !== denied.model),
        denied,
      ];
      this.persist(adapter, { ...evidence, credits });
      return;
    }
    const last = previous?.latest ?? previous?.sample.checkedAt;
    const joined =
      report && previous && last === q.checkedAt
        ? jointRefusal(previous.sample, q)
        : undefined;
    if (joined) q = joined;
    const partial =
      report &&
      q.state === "unknown" &&
      !q.groups?.some((g) => g.state !== "unknown");
    // Only a completed lookup can settle a due check in the same
    // millisecond as a refusal. A replayed worker receipt cannot do so.
    const settling =
      source === "lookup" &&
      previous &&
      previous.sample.state === "exhausted" &&
      last === q.checkedAt &&
      previous.sample.checkedAt === q.checkedAt &&
      previous.retryAt <= q.checkedAt;
    // A tie cannot confirm recovery. Treat a contradictory result as
    // inconclusive and use the ordinary lookup backoff for each pool.
    if (settling && q.state === "available")
      q = { ...unknown(), checkedAt: q.checkedAt };
    if (
      previous &&
      last !== undefined &&
      ((q.checkedAt < last &&
        (during === undefined ||
          q.checkedAt < during ||
          q.checkedAt <= previous.sample.checkedAt)) ||
        (q.checkedAt === last &&
          !settling &&
          !joined &&
          ((previous.sample.state === "exhausted" &&
            previous.sample.checkedAt === last) ||
            (q.state !== "exhausted" &&
              (partial ||
                (previous.sample.checkedAt === last &&
                  previous.sample.state !== "unknown"))))))
    )
      return;
    const evidence = combine(q, previous, report, during);
    if (
      previous &&
      !(
        previous.sample.accountScope &&
        q.accountScope &&
        previous.sample.accountScope !== q.accountScope
      )
    ) {
      const keep = previous.credits?.filter(
        (c) => evidence.sample.pendingConfirmation || !recovered(q, c),
      );
      if (keep?.length) evidence.credits = keep;
      if (report && previous.sample.usageCredits && !q.usageCredits)
        evidence.sample.usageCredits = previous.sample.usageCredits;
    }
    this.persist(adapter, evidence);
    const lookup = this.pending.get(adapter);
    if (
      lookup &&
      ((!partial && !evidence.sample.pendingConfirmation) ||
        (previous && previous.sample.accountScope !== q.accountScope))
    )
      lookup.superseded = true;
  }
  private persist(adapter: string, evidence: Evidence) {
    this.storage?.db
      .prepare(
        "INSERT INTO quota_state VALUES(?,?) ON CONFLICT(adapter) DO UPDATE SET body=excluded.body",
      )
      .run(adapter, JSON.stringify(evidence));
    this.values.set(adapter, evidence);
  }
  credit(adapter: string, group?: string) {
    return this.values
      .get(adapter)
      ?.credits?.find((c) => creditKey(c.model) === group);
  }
  current(adapter: string, group?: string): Quota {
    const stored = this.values.get(adapter);
    if (!stored) return unknown();
    const { accountScope, ...q } = stored.sample;
    const sample = fresh(q, stored) ? q : { ...q, state: "unknown" as const };
    if (group?.startsWith("credits:"))
      return this.credit(adapter, group)
        ? { ...sample, state: "exhausted" }
        : sample;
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
    return (
      !!this.credit(adapter, group) ||
      this.gate(adapter, group)?.blockedAt !== undefined
    );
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
  // A balance sampled before the failure cannot explain it. Join a newer
  // control query or let the older request drain before sharing a fresh one.
  async afterFailure(cfg: Config, adapter: string, at: number) {
    const pending = this.pending.get(adapter);
    if (pending && pending.started < at) await pending.task;
    await this.refresh(cfg, adapter);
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
      adapters.map(async ({ id: adapter, readQuota, concurrentQuota }) => {
        if (only !== undefined && adapter !== only) return;
        const required = demand !== undefined && only === adapter;
        const busy = this.active(adapter);
        if (busy && !concurrentQuota) return;
        if (required && !this.due(adapter, demand.group, true)) return;
        const pending = this.pending.get(adapter);
        if (pending) {
          pending.allowBusy ||= busy;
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
        // A new turn can supersede an idle probe. Only an independent
        // read requested alongside active work may cross that boundary.
        const lookup: Lookup = {
          started: start,
          superseded: false,
          allowBusy: busy || required,
          task: Promise.resolve(),
        };
        this.pending.set(adapter, lookup);
        lookup.task = lookupQuota((s) => readQuota(cfg, s), signal)
          .then((q) => {
            if (
              signal.aborted ||
              lookup.superseded ||
              (!lookup.allowBusy && this.active(adapter))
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
              "lookup",
              current !== previous ? start : undefined,
            );
          })
          .finally(() => this.pending.delete(adapter));
        return lookup.task;
      }),
    );
    return this.snapshot(cfg);
  }
  snapshot(cfg: Config) {
    return Object.fromEntries(
      this.catalog.enabled(cfg).map(({ id, quotaGroup }) => {
        const group = quotaGroup?.(architectModel(cfg, id));
        const q = this.current(id, group);
        const evidence = this.values.get(id);
        return [
          id,
          {
            ...q,
            windows: displayWindows(q, this.gate(id, group)),
            ...(q.groups
              ? {
                  groups: q.groups.map((g) => ({
                    ...g,
                    windows: displayWindows(g, evidence?.groups?.[g.id]),
                  })),
                }
              : {}),
            ...(evidence?.credits ? { creditLimits: evidence.credits } : {}),
          },
        ];
      }),
    );
  }
}
