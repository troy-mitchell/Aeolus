import type { Store } from "../../core/db.ts";
import { fresh, type Accounts, type Observation } from "./accounts.ts";
import type { MeasuredItem } from "../executor-accounts/items.ts";
import type { Budget } from "./config.ts";
import { readState, saveState } from "./state.ts";

type Metered = Exclude<Budget, { strategy: "unlimited" }>;
type Hold = { run: string; attempt: string; amount: number; finished?: number };
type Book = {
  at: number;
  day: number;
  unit: string;
  reset?: number;
  last: number;
  opening: number;
  days: number;
  spent: number;
  holds: Hold[];
};
export type Allowance = {
  id: string;
  eligible: boolean;
  reason: "unlimited" | "available" | "unavailable" | "limit";
  item?: string;
  unit?: string;
  opening?: number;
  days?: number;
  allowance?: number;
  spent?: number;
  reserved?: number;
  reservation?: number;
  remaining?: number;
  emergency?: boolean;
};

// Calendar dates are ordinal days. A daylight-saving transition can make
// the elapsed time between adjacent midnights 23 or 25 hours.
const calendars = new Map<string, Intl.DateTimeFormat>();
function day(ms: number, zone: string) {
  let calendar = calendars.get(zone);
  if (!calendar) {
    calendar = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
    });
    calendars.set(zone, calendar);
  }
  const { year, month, day } = Object.fromEntries(
    calendar.formatToParts(ms).map((p) => [p.type, Number(p.value)]),
  );
  return Date.UTC(year, month - 1, day) / 86400000;
}

function cycle(rule: Metered) {
  return rule.strategy === "fixed" && rule.period === "cycle";
}
function accountKey(rule: Metered) {
  return "budget:" + rule.account + ":" + rule.item;
}
function advance(
  rule: Metered,
  previous: Book | undefined,
  item: MeasuredItem,
  at: number,
) {
  const today = day(at, rule.timezone);
  const reset = item.resetAt ? Date.parse(item.resetAt) : undefined;
  const renewed = previous?.reset !== undefined && at >= previous.reset;
  if (!previous || renewed || (!cycle(rule) && today !== previous.day)) {
    const opening = cycle(rule)
      ? (item.total ?? item.remaining)
      : item.remaining;
    const days =
      rule.strategy === "distribute"
        ? Math.max(1, day(reset!, rule.timezone) - today)
        : 1;
    return {
      at,
      day: today,
      unit: item.unit,
      reset,
      last: item.remaining,
      opening,
      days,
      spent: opening - item.remaining,
      holds: previous?.holds ?? [],
    };
  }
  // Credits added during a period must not erase previously observed usage.
  return {
    ...previous,
    at,
    reset,
    last: item.remaining,
    spent: previous.spent + Math.max(0, previous.last - item.remaining),
  };
}

function allowance(
  id: string,
  rule: Metered,
  book: Book,
  emergency: boolean,
): Allowance {
  const reserved = book.holds.reduce((sum, h) => sum + h.amount, 0);
  const { opening, spent, days, last, unit } = book;
  const floor = rule.strategy === "reserve" ? rule.reserve : 0;
  const base =
    rule.strategy === "fixed"
      ? rule.limit
      : rule.strategy === "distribute"
        ? opening / days
        : Infinity;
  const multiplier =
    emergency && rule.strategy !== "reserve"
      ? (rule.emergency?.multiplier ?? 1)
      : 1;
  const limit = Math.min(base * multiplier, rule.hardLimit ?? Infinity);
  const available = Math.max(
    0,
    Math.min(last - floor, limit - spent) - reserved,
  );
  // Permit an exact decimal boundary such as 0.3 - 0.1 = 0.2. Bound
  // the tolerance by the reservation, even for a large account.
  const remaining =
    Math.abs(available - rule.reservation) <=
    16 * Number.EPSILON * rule.reservation
      ? rule.reservation
      : available;
  const eligible = remaining >= rule.reservation;
  return {
    id,
    eligible,
    reason: eligible ? "available" : "limit",
    item: rule.item,
    unit,
    opening,
    days,
    allowance: Number.isFinite(limit) ? limit : undefined,
    spent,
    reserved,
    reservation: rule.reservation,
    remaining,
    emergency: multiplier > 1,
  };
}

export class Budgets {
  private db: Store;
  private accounts: Pick<Accounts, "view" | "refresh">;
  private rules: Record<string, Budget>;
  private next = 0;

  constructor(
    db: Store,
    accounts: Pick<Accounts, "view" | "refresh">,
    rules: Record<string, Budget>,
  ) {
    this.db = db;
    this.accounts = accounts;
    this.rules = rules;
  }

  // A finishing task may overlap a balance request. Retain its reservation
  // until a successful observation that STARTED after it finished.
  private reconcile(holds: Hold[], now: number, observed: number) {
    for (const h of holds) {
      if (h.finished !== undefined) continue;
      const row = this.db.db
        .prepare(
          "SELECT json_extract(body,'$.status') AS status,json_extract(body,'$.attempt') AS attempt,json_extract(body,'$.ended') AS ended FROM runs WHERE id=?",
        )
        .get(h.run);
      if (
        row?.attempt === h.attempt &&
        (row.status === "running" || row.status === "uncertain")
      )
        continue;
      h.finished = Number(row?.ended ?? now);
    }
    return holds.filter(
      (h) => h.finished === undefined || observed <= h.finished,
    );
  }
  observe(account: string, observation: Observation) {
    for (const rule of Object.values(this.rules))
      if (rule.strategy !== "unlimited" && rule.account === account)
        this.update(rule, observation, observation.checkedAt, false);
  }
  private sync(rule: Metered, now: number, scheduled: boolean) {
    const q = this.accounts.view(rule.account, now);
    if (
      !q ||
      q.stale ||
      q.attemptedAt === undefined ||
      q.checkedAt === undefined
    )
      return;
    return this.update(
      rule,
      { items: q.items, attemptedAt: q.attemptedAt, checkedAt: q.checkedAt },
      now,
      scheduled,
    );
  }
  private update(
    rule: Metered,
    q: Observation,
    now: number,
    scheduled: boolean,
  ) {
    const item = q.items.find((i) => i.id === rule.item);
    if (!item || item.unlimited || item.displayOnly) return;
    const key = accountKey(rule);
    const prior = readState<Book>(this.db, key);
    if (prior && (prior.at > q.checkedAt || prior.unit !== item.unit)) return;
    const expired =
      prior?.reset !== undefined &&
      prior.reset <= now &&
      q.attemptedAt < prior.reset;
    const midnight =
      !cycle(rule) &&
      day(q.attemptedAt, rule.timezone) !== day(now, rule.timezone);
    if (expired || midnight) {
      if (scheduled) void this.accounts.refresh(rule.account);
      return;
    }
    if (
      !fresh(item, now) ||
      ((cycle(rule) || rule.strategy === "distribute") && !item.resetAt)
    )
      return;
    const book = advance(rule, prior, item, q.checkedAt);
    const before = JSON.stringify(prior);
    book.holds = this.reconcile(book.holds, now, q.attemptedAt);
    if (before !== JSON.stringify(book)) saveState(this.db, key, book);
    if (
      scheduled &&
      book.holds.some(
        (h) => h.finished !== undefined && now - h.finished >= 1000,
      )
    )
      void this.accounts.refresh(rule.account);
    return book;
  }

  tick(now = Date.now()) {
    if (now < this.next) return;
    this.next = now + 1000;
    for (const rule of Object.values(this.rules))
      if (rule.strategy !== "unlimited") this.sync(rule, now, true);
  }

  view(id: string, emergency = false, now = Date.now()): Allowance {
    if (!Object.hasOwn(this.rules, id)) throw Error("Unknown executor budget");
    const rule = this.rules[id];
    if (rule.strategy === "unlimited")
      return { id, reason: "unlimited", eligible: true };
    const book = this.sync(rule, now, false);
    if (!book)
      return { id, eligible: false, reason: "unavailable", item: rule.item };
    return allowance(id, rule, book, emergency);
  }
  list(account: string) {
    return Object.entries(this.rules)
      .filter(
        ([, rule]) => rule.strategy !== "unlimited" && rule.account === account,
      )
      .map(([id]) => this.view(id));
  }
  reserve(
    id: string,
    run: string,
    attempt: string,
    emergency = false,
    now = Date.now(),
    probeDeadline?: number,
  ) {
    if (!this.db.db.isTransaction)
      throw Error("Reserve with the launch transaction");
    const view = this.view(id, emergency, now);
    if (!view.eligible) throw Error("Executor allowance changed");
    const rule = this.rules[id];
    if (rule.strategy === "unlimited") return view;
    const key = accountKey(rule);
    const book = readState<Book>(this.db, key)!;
    if (book.holds.some((h) => h.attempt === attempt))
      throw Error("Attempt already reserved");
    // Synthetic checks have no project run. Keep their estimate through
    // the process deadline even if the daemon restarts during the check.
    book.holds.push({
      run,
      attempt,
      amount: rule.reservation,
      finished: probeDeadline,
    });
    saveState(this.db, key, book);
    return view;
  }
}
