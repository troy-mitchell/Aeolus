import { z } from "zod";
import type { Store } from "../../core/db.ts";
import { key, type AccountConfig } from "./config.ts";
import { digest, readState, saveState } from "./state.ts";
import { program } from "./program.ts";

const label = z
  .string()
  .trim()
  .min(1)
  .max(96)
  .regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u);
const amount = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER);
const item = z
  .strictObject({
    id: key,
    name: label,
    type: z.enum([
      "subscription",
      "balance",
      "credits",
      "requests",
      "tokens",
      "window",
    ]),
    unit: label,
    remaining: amount,
    total: amount.optional(),
    resetAt: z.iso.datetime({ offset: true }).optional(),
  })
  .refine((i) => i.total === undefined || i.remaining <= i.total);
const response = z.strictObject({
  version: z.literal(1),
  items: z
    .array(item)
    .min(1)
    .max(128)
    .refine((items) => new Set(items.map((i) => i.id)).size === items.length),
});

export type Item = z.output<typeof item>;
export type Observation = {
  items: Item[];
  attemptedAt: number;
  checkedAt: number;
};
type Observer = (account: string, observation: Observation) => void;
type RecordState = {
  source: string;
  items: Item[];
  checkedAt?: number;
  attemptedAt?: number;
  failures: number;
  next: number;
};

export function fresh(item: Item, now: number) {
  return !item.resetAt || Date.parse(item.resetAt) > now;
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
      const source = digest(config.command);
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
        items: view.items.map(({ resetAt, ...item }) => ({
          ...item,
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
    const state = this.cache.get(id);
    if (!state || this.stopSignal.signal.aborted) return Promise.resolve();
    const current = this.pending.get(id);
    if (current) return current;
    const config = this.configs[id];
    const attemptedAt = Date.now();
    const query = async () => {
      let next: RecordState;
      try {
        const raw = await program(
          config.command,
          this.dir,
          { version: 1, account: id },
          config.timeout,
          this.stopSignal.signal,
        );
        const { items } = response.parse(raw);
        const at = Date.now();
        const resets = items.flatMap((i) =>
          i.resetAt && fresh(i, at) ? [Date.parse(i.resetAt)] : [],
        );
        next = {
          source: state.source,
          items,
          attemptedAt,
          checkedAt: at,
          failures: 0,
          next: Math.min(at + config.refresh, ...resets),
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
