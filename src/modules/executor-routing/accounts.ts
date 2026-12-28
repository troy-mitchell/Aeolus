import type { Store } from "../../core/db.ts";
import {
  readAccount,
  sourceIdentity,
  type AccountConfig,
  type Item,
} from "../executor-accounts/index.ts";
import type { Quota } from "../../contracts/quota.ts";
import { digest, readState, saveState } from "./state.ts";

export type Observation = {
  items: Item[];
  attemptedAt: number;
  checkedAt: number;
};
type Observer = (account: string, observation: Observation) => void;
type Source = {
  // Milliseconds between two reads.
  refresh: number;
  // Changes with the account. Values of another one do not count.
  identity(): unknown;
  read(signal: AbortSignal): Promise<{ items: Item[]; billing?: string }>;
};
/**
 * The subscription that an executor is signed in to. Nobody configured this
 * account, so it is listed only if there is one, and no budget can use it.
 */
export type Subscription = {
  identity(): unknown;
  windows(signal: AbortSignal): Promise<Quota["windows"]>;
};
type RecordState = {
  source: string;
  billing?: string;
  items: Item[];
  checkedAt?: number;
  attemptedAt?: number;
  failures: number;
  next: number;
};

const subscriptionRefresh = 600000;
// A login can change, but reading it starts the client.
const withoutSubscription = 3600000;

function periodName(minutes: number) {
  if (minutes % 1440 === 0) return minutes / 1440 + "d";
  return minutes % 60 === 0 ? minutes / 60 + "h" : minutes + "m";
}

function windowItems(windows: Quota["windows"]): Item[] {
  return windows.flatMap(({ usedPercent, minutes, resetsAt }, index) =>
    usedPercent === undefined
      ? []
      : [
          {
            id: minutes ? minutes + "m" : "window-" + (index + 1),
            name: minutes ? periodName(minutes) : "Subscription",
            type: "window" as const,
            unit: "%",
            remaining: Number((100 - usedPercent).toFixed(2)),
            total: 100,
            ...(resetsAt && {
              resetAt: new Date(resetsAt * 1000).toISOString(),
            }),
          },
        ],
  );
}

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
  private sources = new Map<string, Source>();
  private subscriptions: Record<string, Subscription>;
  private observe?: Observer;
  constructor(
    db: Store,
    dir: string,
    configs: Record<string, AccountConfig>,
    observe?: Observer,
    subscriptions: Record<string, Subscription> = {},
  ) {
    this.db = db;
    this.observe = observe;
    this.subscriptions = subscriptions;
    for (const [id, { identity, windows }] of Object.entries(subscriptions))
      this.sources.set(id, {
        refresh: subscriptionRefresh,
        identity,
        read: async (signal) => ({ items: windowItems(await windows(signal)) }),
      });
    for (const [id, config] of Object.entries(configs))
      this.sources.set(id, {
        refresh: config.refresh,
        identity: () => sourceIdentity(config, dir),
        read: (signal) => readAccount(config, dir, id, signal),
      });
    for (const [id, { refresh, identity }] of this.sources) {
      const source = digest(identity());
      const saved = readState<RecordState>(db, "account:" + id);
      this.cache.set(
        id,
        saved?.source === source
          ? {
              ...saved,
              next: Math.min(
                saved.next,
                (saved.failures ? saved.attemptedAt! : saved.checkedAt!) +
                  refresh,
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
      now - checkedAt >= this.sources.get(id)!.refresh * 2;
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
    return [...this.cache.keys()].flatMap((id) => {
      const view = this.view(id)!;
      if (
        Object.hasOwn(this.subscriptions, id) &&
        !view.items.length &&
        !view.failed
      )
        return [];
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
    const { refresh, identity, read } = this.sources.get(id)!;
    const source = digest(identity());
    if (source !== state.source) {
      state = { source, items: [], failures: 0, next: 0 };
      this.cache.set(id, state);
    }
    const attemptedAt = Date.now();
    const query = async () => {
      let next: RecordState;
      try {
        const { items, billing } = await read(this.stopSignal.signal);
        if (source !== digest(identity()))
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
          next: Math.min(
            at + (items.length ? refresh : withoutSubscription),
            ...deadlines,
          ),
        };
      } catch {
        const failures = state.failures + 1;
        const delay = Math.min(refresh, 15000 * 2 ** Math.min(failures - 1, 6));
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
