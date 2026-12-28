import type { Store, Run, Subject } from "../../core/db.ts";
import { home, id, type Config } from "../../core/config.ts";
import { executors, executorIssue } from "../executors/index.ts";
import { candidates } from "./selection.ts";
import { Selectors } from "./selector.ts";
import { digest } from "./state.ts";
import { wait, verify } from "./wait.ts";
import { Accounts, type Subscription } from "./accounts.ts";
import { Budgets } from "./budgets.ts";
import type { RoutingConfig } from "./config.ts";
import { HealthChecks } from "./health.ts";
import { Probes, profile } from "./probes.ts";
import { fingerprint } from "../recovery/workspace.ts";
import type {
  Admission,
  ExecutorObservation,
} from "../../contracts/executor.ts";
import type { Outcome } from "../../contracts/architect.ts";

// Clients that can tell what is left of the subscription they are signed in
// to. An account that the user configured for a platform replaces this.
function subscriptions(cfg: Config, config: RoutingConfig) {
  const found: Record<string, Subscription> = {};
  for (const { executor: alias, account } of Object.values(config.platforms)) {
    const options = cfg.executors[alias];
    const { id, readUsage, fingerprint } = executors.get(options);
    if (!readUsage || account || Object.hasOwn(config.accounts, alias)) continue;
    found[alias] = {
      identity: () => [
        id,
        options,
        fingerprint?.(alias, home, undefined, options),
      ],
      windows: (signal) => readUsage(alias, options, home, cfg, signal),
    };
  }
  return found;
}

export class ExecutorRouting {
  readonly accounts: Accounts;
  readonly budgets: Budgets;
  readonly health: HealthChecks;
  readonly probes: Probes;
  private selectors: Selectors;
  private reconcileAt = 0;
  private db: Store;
  private cfg: Config;
  private policy: RoutingConfig;
  readonly revision: string;
  private profiles: Record<string, string>;
  constructor(db: Store, cfg: Config, config: RoutingConfig) {
    this.db = db;
    this.cfg = cfg;
    this.policy = config;
    this.revision = digest(config);
    this.accounts = new Accounts(
      db,
      cfg.dir,
      config.accounts,
      (account, observation) => this.budgets.observe(account, observation),
      subscriptions(cfg, config),
    );
    this.budgets = new Budgets(db, this.accounts, config.budgets);
    this.profiles = Object.fromEntries(
      Object.keys(config.platforms).map((name) => [
        name,
        profile(cfg, config, name),
      ]),
    );
    this.health = new HealthChecks(db, config.platforms, this.profiles);
    this.selectors = new Selectors({
      db,
      cfg,
      accounts: this.accounts,
      health: this.health,
    });
    this.probes = new Probes({
      db,
      cfg,
      config,
      health: this.health,
      budgets: this.budgets,
      profiles: this.profiles,
    });
  }
  prepare(
    s: Subject,
    r: Run,
    attempt: string,
    available?: (executor: string, account?: string) => boolean,
  ) {
    const assignment = r.executorRoute!;
    if (assignment.revision !== this.revision)
      throw Error(
        "Executor routing changed. Restart the daemon and review the assignment.",
      );
    if ((r.quotaWait?.workspaceRetryAt ?? 0) > Date.now()) return;
    const route = this.policy.routes[assignment.route];
    if (
      r.quotaWait?.selector === "paused" &&
      (r.quotaWait.checkAt ?? 0) > Date.now()
    )
      return;
    const usable = new Set<string>();
    for (const id of route.priority) {
      const p = this.policy.platforms[id];
      if (r.executorResume && r.executorTarget?.platform !== id) continue;
      if (![assignment.model, ...assignment.fallbackModels].some(
        (model) => Object.hasOwn(p.models, model),
      )) continue;
      if (!executorIssue(this.cfg, p.executor, true, home)) usable.add(id);
    }
    if (!usable.size) {
      this.selectors.cancel(r.id);
      throw Error("Executor configuration changed. Run aeolus doctor and review the assignment.");
    }
    const choices = candidates(this.policy, this.budgets, r, this.health)
      .filter((c) => usable.has(c.platform));
    if (!choices.length) {
      this.selectors.cancel(r.id);
      if (route.onUnavailable === "ask")
        throw Error("No eligible executor for this assignment.");
      const checks = route.priority.flatMap((platform) => {
        const p = this.policy.platforms[platform];
        return [
          p.account ? this.accounts.view(p.account)!.next : undefined,
          this.health.view({ platform }).next,
          ...Object.values(p.models).map(
            (modelId) => this.health.view({ platform, modelId }).next,
          ),
        ];
      });
      const due = Math.min(
        ...checks.filter(
          (time): time is number => time !== undefined && time > Date.now(),
        ),
      );
      wait(
        this.db,
        s,
        r,
        Number.isFinite(due) && due > Date.now() ? due : undefined,
      );
      return;
    }
    let choice = choices[0];
    let explanation: string | undefined;
    if (route.selector) {
      const selection = this.selectors.select(r, route.selector, choices);
      if (!selection?.choice) {
        wait(this.db, s, r, selection?.until, selection ? "paused" : "pending");
        return;
      }
      choice = selection.choice;
      explanation = selection.explanation;
    }
    if (available && !available(choice.executor, choice.account)) return;
    if (!verify(this.db, s, r)) return;
    const { executor, reason, budget, ...target } = choice;
    const options = this.cfg.executors[executor];
    const binding = executors.binding(executor, options, home, target);
    if (
      profile(this.cfg, this.policy, target.platform) !==
        this.profiles[target.platform] ||
      (r.executorResume &&
        (!r.executorSession ||
          executors.queuedBinding(binding, r.resumeFrom) !== r.executorBinding))
    )
      throw Error(
        "Executor configuration changed. Restart the daemon and review the assignment.",
      );
    r.executor = executor;
    r.executorTarget = target;
    r.executorBinding = binding;
    if (!r.executorResume)
      r.executorSession = executors.get(options).resumable ? id() : undefined;
    const admission = this.health.begin(target, r.id, attempt);
    if (!r.executorResume) admission.workspace = fingerprint(s);
    if (budget)
      this.budgets.reserve(budget.id, r.id, attempt, budget.emergency);
    r.executorDecision = {
      reason,
      route: assignment.route,
      budget: budget?.id,
      reservation: budget?.reservation,
      emergency: budget?.emergency,
      trial: admission.trial,
      selected: route.selector ? true : undefined,
      explanation,
    };
    return admission;
  }
  complete(
    s: Subject,
    r: Run,
    admission: Admission,
    out: Outcome,
    evidence: ExecutorObservation | undefined,
  ) {
    if (
      r.executorRoute?.revision !== this.revision ||
      admission.attempt !== r.attempt
    )
      return false;
    const target = r.executorTarget!;
    // A worker can outlive the daemon. Its result still belongs to the
    // original job, but its transport evidence must not affect a new profile.
    const options = this.cfg.executors[r.executor!];
    if (
      executors.binding(r.executor!, options, home, target) !==
      r.executorBinding
    )
      return false;
    if (r.cancel || out.unconfirmed || out.issue) evidence = undefined;
    this.health.finish(target, admission, evidence);
    if (
      !evidence?.rejected ||
      !out.error ||
      out.result ||
      r.executorResume ||
      r.interrupt?.attempt === r.attempt ||
      r.status !== "running" ||
      !admission.workspace ||
      fingerprint(s) !== admission.workspace
    )
      return false;
    r.executorDeclines = [
      ...(r.executorDeclines ?? []),
      { platform: target.platform, modelId: target.modelId },
    ];
    if (!candidates(this.policy, this.budgets, r, this.health).length)
      return false;
    r.executorTarget = undefined;
    r.executorDecision = undefined;
    r.executor = undefined;
    r.executorSession = undefined;
    r.executorBinding = undefined;
    r.attempt = undefined;
    r.status = "queued";
    r.quotaWait = { workspace: admission.workspace, since: Date.now() };
    r.progress = undefined;
    this.db.put("runs", r);
    this.db.entry(
      s.id,
      { role: "Delegation", kind: "status" },
      "Executor declined before work started. Trying another eligible target.",
      r.id,
    );
    this.db.event("delegation.reselect", r.id);
    return true;
  }
  usage() {
    const { platforms, routes } = this.policy;
    const emergency = new Set<string>();
    for (const route of Object.values(routes)) {
      const trigger = route.emergency;
      if (!trigger) continue;
      const p = platforms[trigger.use];
      if (
        Object.keys(p.models).some((model) =>
          this.health.outage(trigger.when.split(".")[0], model),
        )
      )
        emergency.add(p.budget!);
    }
    return this.accounts.list().map((account) => ({
      ...account,
      budgets: this.budgets.list(account.id).map((value) => ({
        ...value,
        emergencyRemaining: emergency.has(value.id)
          ? this.budgets.view(value.id, true).remaining
          : undefined,
      })),
    }));
  }
  get hasPlatforms() {
    return Object.keys(this.policy.platforms).length > 0;
  }
  platforms() {
    return Object.entries(this.policy.platforms).map(([platform, p]) => ({
      id: platform,
      mode: p.health.recovery.mode,
      ...this.health.view({ platform }),
      models: Array.from(new Set(Object.values(p.models)), (modelId) => ({
        id: modelId,
        ...this.health.view({ platform, modelId }),
      })),
    }));
  }
  tick() {
    this.accounts.tick();
    this.budgets.tick();
    if (Date.now() >= this.reconcileAt) {
      this.reconcileAt = Date.now() + 1000;
      this.health.reconcile();
      this.probes.tick();
    }
  }
  stop() {
    this.selectors.stop();
    this.probes.stop();
    this.accounts.stop();
  }
  cancel(run: string) {
    this.selectors.cancel(run);
  }
}
