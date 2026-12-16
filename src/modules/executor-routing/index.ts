import type { Store } from "../../core/db.ts";
import { Accounts } from "./accounts.ts";
import type { RoutingConfig } from "./config.ts";

export class ExecutorRouting {
  readonly accounts: Accounts;
  constructor(db: Store, dir: string, config: RoutingConfig) {
    this.accounts = new Accounts(db, dir, config.accounts);
  }
  tick() {
    this.accounts.tick();
  }
  stop() {
    this.accounts.stop();
  }
}
