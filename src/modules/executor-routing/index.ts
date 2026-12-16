import type { Store, Run, Subject } from "../../core/db.ts";
import { home, id, type Config } from "../../core/config.ts";
import { executors } from "../executors/index.ts";
import { candidates } from "./selection.ts";
import { digest } from "./state.ts";
import { wait, verify } from "./wait.ts";
import { Accounts } from "./accounts.ts";
import { Budgets } from "./budgets.ts";
import type { RoutingConfig } from "./config.ts";

export class ExecutorRouting {
  readonly accounts: Accounts;
  readonly budgets: Budgets;
  private db: Store;
  private cfg: Config;
  private policy: RoutingConfig;
  private revision: string;
  constructor(db: Store, cfg: Config, config: RoutingConfig) {
    this.db = db;
    this.cfg = cfg;
    this.policy = config;
    this.revision = digest(config);
    this.accounts = new Accounts(db, cfg.dir, config.accounts);
    this.budgets = new Budgets(db, this.accounts, config.budgets);
  }
  prepare(s: Subject, r: Run, attempt: string) {
    const assignment = r.executorRoute!;
    if (assignment.revision !== this.revision)
      throw Error(
        "Executor routing changed. Restart the daemon and review the assignment.",
      );
    const route = this.policy.routes[assignment.route];
    const choice = candidates(this.policy, this.budgets, r)[0];
    if (!choice) {
      if (route.onUnavailable === "ask")
        throw Error("No eligible executor for this assignment.");
      const due = Math.min(
        ...route.priority.map((id) => {
          const name = this.policy.platforms[id].account;
          return name ? this.accounts.view(name)!.next : Infinity;
        }),
      );
      wait(
        this.db,
        s,
        r,
        Number.isFinite(due) && due > Date.now() ? due : undefined,
      );
      return false;
    }
    verify(this.db, s, r);
    const { executor, reason, budget, ...target } = choice;
    const options = this.cfg.executors[executor];
    const binding = executors.binding(executor, options, home, target);
    if (
      r.executorResume &&
      (!r.executorSession || binding !== r.executorBinding)
    )
      throw Error("Executor configuration changed before revision");
    r.executor = executor;
    r.executorTarget = target;
    r.executorBinding = binding;
    if (!r.executorResume)
      r.executorSession = executors.get(options).resumable ? id() : undefined;
    if (budget) this.budgets.reserve(budget.id, r.id, attempt);
    r.executorDecision = {
      reason,
      route: assignment.route,
      budget: budget?.id,
      reservation: budget?.reservation,
    };
    return true;
  }
  usage() {
    return this.accounts.list().map((account) => ({
      ...account,
      budgets: this.budgets.list(account.id),
    }));
  }
  tick() {
    this.accounts.tick();
    this.budgets.tick();
  }
  stop() {
    this.accounts.stop();
  }
}
