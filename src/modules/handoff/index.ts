import { architectModel, type Config } from "../../core/config.ts";
import { pause, verify } from "./wait.ts";
import { Scans } from "./scans.ts";
import { Architects } from "../architects/index.ts";
import type { Store, Subject, Run } from "../../core/db.ts";
import { select, adopt } from "../sessions/index.ts";
import { record } from "../sessions/work.ts";
import { revision } from "../recovery/workspace.ts";
import { base, read } from "../../control/inputs.ts";
import type { Quotas, Quota } from "../quota/index.ts";

const ranks = { high: 2, medium: 1, low: 0 };
export function order(cfg: Config, enabled: string[], incumbent: string) {
  const rank = (name: string) =>
    ranks[cfg.architect.priorities?.[name] ?? "medium"];
  return [...enabled].sort(
    (a, b) =>
      rank(b) - rank(a) || Number(b === incumbent) - Number(a === incumbent),
  );
}

// A probe only updates quota evidence. All decisions are repeated on the
// dispatcher tick that acquires the workspace and commits the next attempt.
export class Handoffs {
  readonly scans = new Scans();
  private catalog: Architects;
  constructor(catalog = new Architects()) {
    this.catalog = catalog;
  }
  private checks = new Map<string, Set<string>>();
  private failures = new Map<string, { complete: boolean }>();
  prune(active: Run[]) {
    this.scans.prune(active);
    for (const attempt of this.failures.keys())
      if (!active.some((r) => r.attempt === attempt && r.status === "running"))
        this.failures.delete(attempt);
    for (const key of this.checks.keys())
      if (
        !active.some(
          (r) =>
            r.id === key &&
            (r.status === "queued" || r.status === "waiting_quota"),
        )
      )
        this.checks.delete(key);
  }
  private checking(
    cfg: Config,
    quotas: Quotas,
    r: Run,
    adapter: string,
    group?: string,
  ) {
    let pending = this.checks.get(r.id);
    if (pending?.has(adapter)) return true;
    if (!quotas.due(adapter, group, true)) return false;
    if (!pending) {
      pending = new Set();
      this.checks.set(r.id, pending);
    }
    pending.add(adapter);
    void quotas
      .refresh(cfg, adapter, false, { group })
      .catch(() => {
        if (!quotas.due(adapter, group, true)) return;
        quotas.record(adapter, {
          state: "unknown",
          checkedAt: Date.now(),
          windows: [],
        });
      })
      .finally(() => pending.delete(adapter));
    return true;
  }
  private group(name: string, model?: string) {
    const client = this.catalog.get(name);
    return (client.quotaGroup ?? client.creditKey)?.(model);
  }
  // Keep the writer until the independent check settles. The callback
  // cannot change a run. The next tick rechecks ownership and cancellation.
  confirmExhaustion(
    cfg: Config,
    quotas: Quotas,
    s: Subject,
    attempt: string,
    at: number,
  ): Quota | "checking" | undefined {
    if (!this.catalog.get(s.adapter).concurrentQuota) return;
    const check = this.failures.get(attempt);
    if (!check) {
      const pending = { complete: false };
      this.failures.set(attempt, pending);
      void quotas
        .afterFailure(cfg, s.adapter, at)
        .catch(() => {})
        .finally(() => {
          pending.complete = true;
        });
      return "checking";
    }
    if (!check.complete) return "checking";
    // Attribute a failure to the model used by that worker, even if the
    // configured model changed while the daemon was down.
    const sample = quotas.current(
      s.adapter,
      this.group(s.adapter, s.model ?? undefined),
    );
    if (sample.checkedAt >= at && sample.state === "exhausted") return sample;
  }
  ready(cfg: Config, quotas: Quotas, enabled: string[], r: Run) {
    if (this.scans.has(r)) return true;
    if ((r.quotaWait?.workspaceRetryAt ?? 0) > Date.now()) return false;
    return (
      enabled.some((name) => {
        const group = this.group(name, architectModel(cfg, name));
        // A later observation can move the next check forward while
        // a run is asleep. Republish that deadline without probing early.
        const at = quotas.retryAt(name, group);
        return (
          (at !== undefined &&
            at > Date.now() &&
            r.quotaWait?.checkAt !== undefined &&
            at < r.quotaWait.checkAt) ||
          (quotas.current(name, group).state === "available" &&
            !quotas.blocked(name, group)) ||
          quotas.due(name, group, true)
        );
      }) ||
      (r.quotaWait?.checkAt !== undefined && r.quotaWait.checkAt <= Date.now())
    );
  }
  prepare(db: Store, cfg: Config, quotas: Quotas, s: Subject, r: Run) {
    if (r.parent) return true;
    if (r.cancel) return false;
    if (!cfg.architect.autoHandoff) {
      if (r.handoffPending)
        throw Error("Quota exhausted. Automatic handoff disabled.");
      return true;
    }
    const from = s.adapter;
    if (r.handoffPending) {
      const evidence = read<Quota>(base(r) + ".quota");
      if (!r.exhaustedAt) {
        // Older attempts recorded only a worker receipt. Validate it once
        // before an asynchronous lookup or durable wait can outlive it.
        const now = Date.now();
        if (
          evidence?.state !== "exhausted" ||
          !Number.isSafeInteger(evidence.checkedAt) ||
          evidence.checkedAt > now ||
          now - evidence.checkedAt > 60000
        )
          throw Error("Quota evidence expired. Inspect the failed attempt.");
        r.exhaustedAt = evidence.checkedAt;
        r.exhaustedCredit = evidence.creditLimit;
        db.put("runs", r);
      }
      if (evidence?.state === "exhausted") quotas.record(from, evidence);
      // The independent query already persisted each model family's gate.
      // Replaying its timestamp as an account-wide denial would lose scope.
      else if (!this.catalog.get(from).quotaGroup)
        quotas.record(from, {
          state: "exhausted",
          checkedAt: r.exhaustedAt,
          creditLimit: r.exhaustedCredit,
          windows: [],
        });
    }
    const enabled = this.catalog.enabled(cfg).map((a) => a.id);
    const group = (name: string) => this.group(name, architectModel(cfg, name));
    if (!r.quotaWait && this.scans.has(r)) {
      pause(db, s, r, quotas, enabled, group, this.scans);
      return false;
    }
    const credit = quotas.credit(from, group(from));
    const blocked = quotas.blocked(from, group(from));
    const candidates = order(cfg, enabled, from);
    // A confirmed receiver can proceed without waiting for an unknown
    // higher-ranked account. Never probe a busy client just to promote it.
    const confirmed = candidates.some(
      (name) =>
        quotas.current(name, group(name)).state === "available" &&
        !quotas.blocked(name, group(name)),
    );
    const direct =
      !blocked &&
      !r.handoffPending &&
      !r.quotaWait &&
      !this.catalog.get(from).quotaGroup;
    for (const to of candidates) {
      const family = group(to);
      // A grouped account can lack native per-turn limit events. Check the
      // next model before an idle launch when handoff is enabled.
      if (
        to === from &&
        !confirmed &&
        this.catalog.get(to).quotaGroup &&
        this.checking(cfg, quotas, r, to, family)
      )
        return false;
      const state = quotas.current(to, family).state;
      if (to === from && !blocked && (direct || state === "available")) {
        this.checks.delete(r.id);
        if (!verify(db, s, r, this.scans)) return false;
        r.handoffPending = undefined;
        return true;
      }
      if (state !== "available" || quotas.blocked(to, family)) {
        if (
          !confirmed &&
          (!direct || quotas.due(to, family)) &&
          this.checking(cfg, quotas, r, to, family)
        )
          return false;
        continue;
      }
      this.checks.delete(r.id);
      if (!verify(db, s, r, this.scans)) return false;
      db.tx(() => {
        const session = s.session;
        adopt(db, s);
        const head = (s.resume || r.attempt) && revision(s);
        if (head)
          record(db, r, {
            source: "revision:" + r.id + ":" + (r.attempt ?? "preflight"),
            origin: "daemon",
            kind: "workspace",
            text: "Git HEAD " + head + ". Verify local edits separately.",
          });
        select(db, s, to, architectModel(cfg, to) ?? null);
        const reason = blocked || r.handoffPending ? "quota" : "priority";
        r.handoff = {
          from,
          to,
          session,
          attempt: r.attempt,
          at: Date.now(),
          reason,
        };
        r.handoffPending = undefined;
        db.put("runs", r);
        const message =
          from +
          " → " +
          to +
          " · " +
          (reason === "quota"
            ? credit
              ? credit.model + " requires usage credits"
              : "quota exhausted"
            : "higher priority available");
        db.entry(
          s.id,
          { role: "Architect handoff", kind: "status" },
          message,
          r.id,
        );
        if (r.notify)
          db.entry("main", { role: s.title, kind: "status" }, message, r.id);
        db.event("run.architect_changed", r.id);
      });
      return true;
    }
    this.checks.delete(r.id);
    if (
      !r.attempt ||
      r.handoffPending ||
      r.quotaWait ||
      credit ||
      enabled.every((name) => quotas.blocked(name, group(name)))
    ) {
      pause(db, s, r, quotas, enabled, group, this.scans);
      return false;
    }
    throw Error("Architect availability unknown. No handoff.");
  }
}
