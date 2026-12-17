import type { Store } from "../../core/db.ts";
import {
  readAccount,
  sourceIdentity,
  type AccountConfig,
  type Item,
} from "../executor-accounts/index.ts";
import { digest, readState, saveState } from "./state.ts";

export type Observation = {
  items: Item[];
  attemptedAt: number;
  checkedAt: number;
};
type Observer = (account: string, observation: Observation) => void;
type RecordState = {
  source: string;
  billing?: string;
  items: Item[];
  checkedAt?: number;
  attemptedAt?: number;
  failures: number;
  next: number;
};

export function fresh(item: Item, now: number) {
  return (
    (!item.resetAt || Date.parse(item.resetAt) > now) &&
    (!item.expiresAt || Date.parse(item.expiresAt) > now)
  );
}

export class Accounts {
  private stopSignal = new AbortController();
  private pending = new Map<string, Promise<void>>();
  private cache = new Map<string, RecordState>();
  private db: Store;
  private dir: string;
  private configs: Record<string, AccountConfig>;
  private observe?: Observer;
  constructor(
    db: Store,
    dir: string,
    configs: Record<string, AccountConfig>,
    observe?: Observer,
  ) {
    this.db = db;
    this.dir = dir;
    this.configs = configs;
    this.observe = observe;
    for (const [id, config] of Object.entries(configs)) {
      const source = digest(sourceIdentity(config, dir));
      const saved = readState<RecordState>(db, "account:" + id);
      this.cache.set(
        id,
        saved?.source === source
          ? {
              ...saved,
              next: Math.min(
                saved.next,
                (saved.failures ? saved.attemptedAt! : saved.checkedAt!) +
                  config.refresh,
              ),
            }
          : { source, items: [], failures: 0, next: 0 },
      );
    }
  }

  get enabled() {
    return this.cache.size > 0;
  }
  view(id: string, now = Date.now()) {
    const state = this.cache.get(id);
    if (!state) return;
    const { checkedAt, attemptedAt, items, failures, next } = state;
    const expired =
      checkedAt === undefined ||
      checkedAt > now ||
      now - checkedAt >= this.configs[id].refresh * 2;
    return {
      id,
      checkedAt,
      attemptedAt,
      items,
      ...(state.billing ? { billing: state.billing } : {}),
      next,
      checking: this.pending.has(id),
      failed: failures > 0,
      stale: expired || failures > 0,
    };
  }

  list() {
    return Array.from(this.cache.keys(), (id) => {
      const view = this.view(id)!;
      return {
        ...view,
        items: view.items.map(({ resetAt, expiresAt, ...item }) => ({
          ...item,
          expiresAt: expiresAt ? Date.parse(expiresAt) / 1000 : undefined,
          resetsAt: resetAt ? Date.parse(resetAt) / 1000 : undefined,
        })),
      };
    });
  }
  tick(now = Date.now()) {
    for (const [id, state] of this.cache) {
      if (
        now >= state.next ||
        (state.attemptedAt !== undefined && state.attemptedAt > now)
      )
        void this.refresh(id);
    }
  }
  async all() {
    await Promise.all(Array.from(this.cache.keys(), (id) => this.refresh(id)));
  }
  refresh(id: string): Promise<void> {
    let state = this.cache.get(id);
    if (!state || this.stopSignal.signal.aborted) return Promise.resolve();
    const current = this.pending.get(id);
    if (current) return current;
    const config = this.configs[id];
    const source = digest(sourceIdentity(config, this.dir));
    if (source !== state.source) {
      state = { source, items: [], failures: 0, next: 0 };
      this.cache.set(id, state);
    }
    const attemptedAt = Date.now();
    const query = async () => {
      let next: RecordState;
      try {
        const { items, billing } = await readAccount(
          config,
          this.dir,
          id,
          this.stopSignal.signal,
        );
        if (source !== digest(sourceIdentity(config, this.dir)))
          throw Error("Account credentials changed during refresh");
        const at = Date.now();
        const deadlines = items
          .flatMap((i) => [i.resetAt, i.expiresAt])
          .flatMap((date) => (date ? [Date.parse(date)] : []))
          .filter((deadline) => deadline > at);
        next = {
          source: state.source,
          items,
          billing,
          attemptedAt,
          checkedAt: at,
          failures: 0,
          next: Math.min(at + config.refresh, ...deadlines),
        };
      } catch {
        const failures = state.failures + 1;
        const delay = Math.min(
          config.refresh,
          15000 * 2 ** Math.min(failures - 1, 6),
        );
        next = { ...state, attemptedAt, failures, next: Date.now() + delay };
      }
      if (this.stopSignal.signal.aborted) return;
      this.db.tx(() => {
        saveState(this.db, "account:" + id, next);
        // Another manual refresh may arrive before the next scheduler
        // tick. Commit the balance and its ledger change together.
        if (!next.failures)
          this.observe?.(id, {
            items: next.items,
            attemptedAt,
            checkedAt: next.checkedAt!,
          });
      });
      this.cache.set(id, next);
    };
    const pending = query().finally(() => this.pending.delete(id));
    this.pending.set(id, pending);
    return pending;
  }
  stop() {
    this.stopSignal.abort();
  }
}
