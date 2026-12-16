import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { configuration } from "../src/modules/executor-routing/config.ts";
import { Budgets } from "../src/modules/executor-routing/budgets.ts";
import type { Item } from "../src/modules/executor-routing/accounts.ts";

const root = mkdtempSync("/tmp/aeolus-ledger-");
process.env.AEOLUS_HOME = root;
const { Store } = await import("../src/core/db.ts");
const { ExecutorRouting } =
  await import("../src/modules/executor-routing/index.ts");
const db = new Store();
after(() => {
  db.db.close();
  rmSync(root, { recursive: true, force: true });
});
const accounts = { team: { command: "./balance" } };
const at = Date.parse("2026-03-28T09:00:00Z");
const resetAt = "2026-03-31T00:00:00+01:00";
let seq = 0;
function setup(policy: object) {
  const key = "counter-" + ++seq;
  const item: Item = {
    id: key,
    name: "Daily",
    remaining: 30,
    total: 100,
    unit: "requests",
    type: "requests",
    resetAt,
  };
  const rules = configuration(
    {
      accounts,
      budgets: {
        budget: { account: "team", item: key, ...policy },
        open: { strategy: "unlimited" },
      },
    },
    root,
  ).budgets;
  let checks = 0;
  const sample = {
    id: "team",
    items: [item],
    checking: false,
    stale: false,
    failed: false,
    checkedAt: at,
    attemptedAt: at,
    next: at + 1000,
  };
  const create = () =>
    new Budgets(
      db,
      {
        view: () => sample,
        refresh: async () => {
          checks++;
        },
      },
      rules,
    );
  const ledger = create();
  const view = (now = at, emergency = false) =>
    ledger.view("budget", emergency, now);
  const observe = (remaining: number, time = at + 1000) => {
    item.remaining = remaining;
    sample.attemptedAt = sample.checkedAt = time;
    return view(time);
  };
  return { ledger, item, view, sample, observe, create, checks: () => checks };
}
const distributed = {
  strategy: "distribute",
  timezone: "Europe/London",
  emergency: { multiplier: 3 },
};
test("every successful refresh advances the ledger before another query or daemon restart", async () => {
  const policy = configuration(
    {
      accounts,
      budgets: {
        daily: {
          strategy: "fixed",
          limit: 4,
          account: "team",
          item: "available",
        },
      },
    },
    root,
  );
  const start = () =>
    new ExecutorRouting(
      db,
      {
        dir: root,
        architect: { adapter: "claude" },
        executors: {},
      },
      policy,
    );
  const service = start();
  for (const remaining of [100, 98, 101, 99]) {
    const result = {
      version: 1,
      items: [
        {
          id: "available",
          name: "Balance",
          unit: "calls",
          type: "requests",
          remaining,
        },
      ],
    };
    writeFileSync(
      root + "/balance",
      "#!/bin/sh\necho '" + JSON.stringify(result) + "'\n",
      { mode: 0o700 },
    );
    await service.accounts.all();
  }
  service.stop();
  const restarted = start();
  const daily = restarted.budgets.view("daily");
  assert.equal(daily.opening, 100);
  assert.equal(daily.spent, 4);
  assert.equal(daily.remaining, 0);
  assert(!daily.eligible);
  restarted.stop();
});
test("an exact fractional balance can cover the last reservation without rounding up a shortfall", () => {
  const floor = setup({ strategy: "reserve", reserve: 0.1, reservation: 0.2 });
  assert(floor.observe(0.3).eligible);
  assert(!floor.observe(0.299999).eligible);
});
test("metered rules require a single owner per item, a real zone and a bounded strategy", () => {
  const good = {
    strategy: "fixed",
    limit: 2,
    account: "team",
    item: "requests",
  };
  for (const change of [
    { account: "absent" },
    { strategy: "bad" },
    { limit: 0 },
    { reservation: -1 },
    { timezone: "unknown" },
    { period: "hour" },
    { emergency: { multiplier: 1 } },
    { period: "cycle", emergency: { multiplier: 3 } },
  ]) {
    assert.throws(() =>
      configuration(
        { accounts, budgets: { rule: { ...good, ...change } } },
        root,
      ),
    );
  }
  assert.throws(
    () => configuration({ accounts, budgets: { a: good, b: good } }, root),
    /Share/,
  );
  const { ledger } = setup(good);
  assert.throws(() => ledger.view("missing"), /Unknown/);
  assert(ledger.view("open").eligible);
  assert(db.tx(() => ledger.reserve("open", "r", "attempt")).eligible);
  assert.equal(ledger.list("other").length, 0);
});
test("calendar distribution survives DST, restart, credit additions and a reset within the same day", () => {
  const { view, create, observe, item, sample, ledger, checks } =
    setup(distributed);
  const opening = view();
  assert.equal(opening.days, 3);
  assert.equal(opening.allowance, 10);
  assert.equal(observe(20).remaining, 0);
  assert.equal(create().view("budget", true, at + 1000).remaining, 20);
  // The multiplier applies to the original 10, including the 10 already spent.
  assert.equal(observe(25, at + 2000).spent, 10);
  assert.equal(view(at + 2000, true).remaining, 20);
  assert.equal(observe(18, at + 3000).spent, 17);
  assert.equal(view(at + 3000, true).remaining, 13);
  const tomorrow = Date.parse("2026-03-29T00:00:00Z");
  assert.equal(view(tomorrow).reason, "unavailable");
  ledger.tick(tomorrow);
  ledger.tick(tomorrow);
  assert.equal(checks(), 1);
  const day2 = observe(18, tomorrow);
  assert.equal(day2.days, 2);
  assert.equal(day2.allowance, 9);
  const afterDST = Date.parse("2026-03-29T23:01:00Z");
  assert.equal(observe(10, afterDST).days, 1);
  const end = Date.parse(resetAt);
  assert.equal(view(end).reason, "unavailable");
  item.resetAt = "2026-03-31T21:00:00Z";
  assert.equal(observe(8, end).allowance, 8);
  assert.equal(observe(1, end + 3000).spent, 7);
  assert.equal(view(Date.parse(item.resetAt)).eligible, false);
  item.resetAt = "2026-04-03T00:00:00+01:00";
  const fresh = observe(60, Date.parse("2026-03-31T21:01:00Z"));
  assert.equal(fresh.spent, 0);
  assert.equal(fresh.allowance, 20);
  sample.stale = true;
  assert(!view(sample.checkedAt).eligible);
});
test("fixed cycle, reserve, shared hard ceiling and invalid item observations fail closed", () => {
  const fixed = setup({ strategy: "fixed", limit: 75, period: "cycle" });
  assert.equal(fixed.view().remaining, 5);
  assert.equal(fixed.observe(25, at + 86400000).remaining, 0);
  assert(!fixed.view(at + 86400000, true).eligible);
  fixed.item.resetAt = undefined;
  assert(!fixed.view(at + 86400000).eligible);
  const floor = setup({ strategy: "reserve", reserve: 25, reservation: 2.5 });
  floor.item.resetAt = undefined;
  assert.equal(floor.view().remaining, 5);
  assert(floor.observe(27.5).eligible);
  assert(!floor.observe(27.49).eligible);
  assert(!floor.view(at + 1000, true).eligible);
  floor.item.unit = "different";
  assert.equal(floor.view(at + 1000).reason, "unavailable");
  const capped = setup({ ...distributed, hardLimit: 14 });
  assert.equal(capped.view().allowance, 10);
  assert.equal(capped.view(at, true).allowance, 14);
  assert.equal(capped.observe(16).remaining, 0);
  assert(!capped.view(at + 1000, true).eligible);
  const missing = setup(distributed);
  missing.item.resetAt = undefined;
  assert(!missing.view().eligible);
  missing.sample.items = [];
  assert(!missing.view().eligible);
  const late = setup(distributed);
  late.item.resetAt = "2026-03-28T08:00:00Z";
  assert(!late.view().eligible);
  late.item.resetAt = resetAt;
  assert(late.view().eligible);
  late.sample.checkedAt -= 1;
  assert(!late.view().eligible);
});
test("reservations and attempts commit together and survive until a post-completion balance check", () => {
  const { ledger, sample, create, view, checks, observe } = setup({
    strategy: "fixed",
    limit: 2,
  });
  const launch = (run: string, attempt: string) => {
    db.put("runs", { id: run, attempt, status: "running" });
    ledger.reserve("budget", run, attempt, false, at);
  };
  assert.throws(() => ledger.reserve("budget", "r", "a"), /transaction/);
  assert.throws(
    () =>
      db.tx(() => {
        launch("one", "a");
        throw Error("rollback");
      }),
    /rollback/,
  );
  assert.equal(view().reserved, 0);
  db.tx(() => launch("one", "a"));
  assert.throws(() => db.tx(() => launch("one", "a")), /already/);
  db.tx(() => launch("two", "b"));
  assert.throws(() => db.tx(() => launch("three", "c")), /changed/);
  assert.equal(create().view("budget", false, at).reserved, 2);
  db.put("runs", { id: "one", attempt: "a", status: "uncertain" });
  assert(!view().eligible);
  db.put("runs", {
    id: "two",
    attempt: "b",
    status: "completed",
    ended: at + 100,
  });
  sample.checkedAt = at + 300;
  assert.equal(view(at + 400).reserved, 2);
  ledger.tick(at + 1500);
  assert.equal(checks(), 1);
  assert.equal(observe(29, at + 2000).reserved, 1);
  assert.equal(view(at + 2000).remaining, 0);
  db.put("runs", {
    id: "one",
    attempt: "a",
    status: "cancelled",
    ended: at + 2500,
  });
  assert.equal(observe(29, at + 3000).remaining, 1);
  assert.equal(view(at + 3000).reserved, 0);
});
