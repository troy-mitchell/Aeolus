import type { Store } from "../../core/db.ts";
import { Accounts } from "./accounts.ts";
import { Budgets } from "./budgets.ts";
import type { RoutingConfig } from "./config.ts";

export class ExecutorRouting {
  readonly accounts: Accounts;
  readonly budgets: Budgets;
  constructor(db: Store, dir: string, config: RoutingConfig) {
    this.accounts = new Accounts(db, dir, config.accounts);
    this.budgets = new Budgets(db, this.accounts, config.budgets);
  }
  usage() {
    return this.accounts
      .list()
      .map((account) => ({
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
