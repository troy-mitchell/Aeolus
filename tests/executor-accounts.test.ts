import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { setup } from "./fixture.ts";
import { Accounts, fresh } from "../src/modules/executor-routing/accounts.ts";
import { runJsonProgram } from "../src/core/program.ts";
import { configuration } from "../src/modules/executor-routing/config.ts";
import type { Quota } from "../src/contracts/quota.ts";
import {
  digest,
  readState,
  saveState,
} from "../src/modules/executor-routing/state.ts";
const root = mkdtempSync("/tmp/aeolus-accounts-");
process.env.AEOLUS_HOME = root;
const { Store } = await import("../src/core/db.ts");
const db = new Store();
after(() => {
  db.db.close();
  rmSync(root, { recursive: true, force: true });
});
const file = join(root, "lookup script");
const script = (body: string, path = file) =>
  writeFileSync(path, "#!/bin/sh\n" + body + "\n", { mode: 0o700 });
const item = {
  id: "allowance",
  name: "Allowance",
  type: "subscription" as const,
  unit: "credits",
  remaining: 10,
  total: 25,
  resetAt: "2099-04-01T00:00:00Z",
};
const money = {
  id: "cash",
  name: "Funds",
  type: "balance" as const,
  unit: "USD",
  remaining: 2.75,
};
const sample = { version: 1, items: [item, money] };
const output = (v: unknown) => "echo '" + JSON.stringify(v) + "'";
const config = configuration(
  { accounts: { shared: { command: "./lookup script", refresh: "2m" } } },
  root,
);
const create = () => new Accounts(db, root, config.accounts);
test("account paths resolve from configuration and invalid scripts never start", () => {
  assert.deepEqual(config.accounts.shared, {
    command: file,
    refresh: 120000,
    timeout: 10000,
  });
  for (const entry of [
    null,
    {},
    { command: "" },
    { command: "bad\nfile" },
    { command: "a", args: ["b"] },
    { command: "a", refresh: "0s" },
    { command: "a", timeout: "2m" },
    { command: "a", refresh: "31d" },
  ])
    assert.throws(
      () => configuration({ accounts: { a: entry } }, root),
      /Invalid/,
    );
  assert.throws(() =>
    configuration({ accounts: { "a b": { command: "a" } } }, root),
  );
  assert.equal(fresh(money, Date.now()), true);
  assert.equal(fresh(item, Date.parse(item.resetAt)), false);
});
test("the previous command policy and cached snapshot survive source extraction", () => {
  // Hashes captured from the v0.1.4 command configuration and cache writer.
  const policy = configuration(
    { accounts: { shared: { command: "./read", refresh: "2m" } } },
    "/config",
  );
  assert.equal(
    digest(policy),
    "f7166dd20448f112aa1895448384c997c5019c51e49c459d5b6b23ecdf4f6707",
  );
  const at = Date.now();
  const saved = {
    source: "ea9fa687b5e8b904542079a0f0e8268b464772ab4197cd50ed1b8a6c82bf9885",
    items: [item, money],
    checkedAt: at,
    attemptedAt: at,
    failures: 0,
    next: at + 120000,
  };
  saveState(db, "account:legacy", saved);
  const accounts = new Accounts(db, "/config", {
    legacy: policy.accounts.shared,
  });
  assert.deepEqual(accounts.view("legacy")!.items, saved.items);
  assert.equal(accounts.view("legacy")!.stale, false);
  accounts.stop();
  assert.deepEqual(readState(db, "account:legacy"), saved);
});
test("refreshes coalesce, preserve units and times, survive restart and ignore a changed source", async () => {
  const a = create();
  assert.equal(a.view("missing"), undefined);
  await a.refresh("missing");
  assert(a.enabled && a.view("shared")!.stale);
  process.env.AEOLUS_FIXTURE_ACCOUNT_SECRET = "do-not-forward";
  script(
    'test -z "$AEOLUS_FIXTURE_ACCOUNT_SECRET" || exit 1\ncat >> calls\n' +
      output(sample),
  );
  a.tick();
  assert(a.view("shared")!.checking);
  await Promise.all([a.all(), a.refresh("shared")]);
  const call = () =>
    readFileSync(join(root, "calls"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  assert.deepEqual(call(), [{ version: 1, account: "shared" }]);
  const view = a.view("shared")!;
  assert(!view.stale && !view.checking && !view.failed);
  assert.deepEqual(view.items, sample.items);
  assert.equal(a.list()[0].items[0].resetsAt, Date.parse(item.resetAt) / 1000);
  assert(a.view("shared", view.checkedAt! + 240000)!.stale);
  a.stop();
  const saved = create();
  saved.tick();
  assert.deepEqual(saved.view("shared"), view);
  assert.equal(call().length, 1);
  const changed = new Accounts(db, root, {
    shared: { ...config.accounts.shared, command: "/bin/false" },
  });
  assert.equal(changed.view("shared")!.checkedAt, undefined);
  saved.tick(view.next);
  await saved.all();
  assert.equal(call().length, 2);
  saved.stop();
});
test("invalid samples and errors retain the last good values, mark them stale and back off", async () => {
  const a = create();
  script(output(sample));
  await a.all();
  const before = a.view("shared")!;
  for (const bad of [
    {},
    { ...sample, version: 2 },
    { ...sample, private: "internal text" },
    { version: 1, items: [] },
    { version: 1, items: [item, item] },
    ...[
      { remaining: -1 },
      { remaining: 26 },
      { remaining: "x" },
      { type: "custom" },
      { name: "Bad\nText" },
      { resetAt: "invalid" },
    ].map((change) => ({ version: 1, items: [{ ...item, ...change }] })),
  ]) {
    script(output(bad));
    await a.all();
    const after = a.view("shared")!;
    assert(after.stale && after.failed);
    assert.equal(after.checkedAt, before.checkedAt);
    assert(after.next > after.attemptedAt!);
    assert.deepEqual(after.items, sample.items);
    assert(
      !JSON.stringify(readState(db, "account:shared")).includes(
        "internal text",
      ),
    );
  }
  script("echo secret >&2; exit 2");
  await a.all();
  const failed = create();
  failed.tick();
  assert(failed.view("shared")!.failed && !failed.view("shared")!.checking);
  const due = new Date(Date.now() + 60000).toISOString();
  script(output({ version: 1, items: [{ ...item, resetAt: due }] }));
  await failed.all();
  assert.equal(failed.view("shared")!.next, Date.parse(due));
  assert(!failed.view("shared")!.failed);
  failed.stop();
});
test("a subscription is listed while there is one and gives way to a configured account", async () => {
  let login = "a";
  let windows: Quota["windows"] | Error = [];
  const subscription = {
    identity: () => login,
    async windows() {
      if (windows instanceof Error) throw windows;
      return windows;
    },
  };
  const create = () =>
    new Accounts(db, root, config.accounts, undefined, {
      plan: subscription,
      shared: subscription,
    });
  const a = create();
  const listed = () => a.list().map((x) => x.id);
  // An API login has nothing to list, and starting the client costs time.
  assert.deepEqual(listed(), ["shared"]);
  await a.refresh("plan");
  assert.deepEqual(listed(), ["shared"]);
  assert(a.view("plan")!.next > Date.now() + 3000000);

  const resetsAt = Math.floor(Date.now() / 1000) + 300;
  windows = [
    { usedPercent: 12.3, minutes: 300, resetsAt },
    { usedPercent: 40, minutes: 10080 },
    { minutes: 90 },
  ];
  await a.refresh("plan");
  const kind = { type: "window", unit: "%", total: 100 };
  const items = [
    { ...kind, id: "300m", name: "5h", remaining: 87.7, resetsAt },
    { ...kind, id: "10080m", name: "7d", remaining: 60 },
  ];
  const view = (x = a) =>
    JSON.parse(JSON.stringify(x.list().find((v) => v.id === "plan")));
  assert.deepEqual(view().items, items);
  assert.equal(view().stale, false);
  assert.equal(view().next, resetsAt * 1000);

  windows = Error("PRIVATE");
  await a.refresh("plan");
  assert.deepEqual(view().items, items);
  assert.equal(view().failed, true);
  a.stop();
  const again = create();
  assert.deepEqual(view(again).items, items);
  again.stop();
  // Values of an earlier login say nothing about the present one.
  login = "b";
  const changed = create();
  assert.deepEqual(changed.view("plan")!.items, []);
  await changed.refresh("plan");
  assert.equal(view(changed).failed, true);
  changed.stop();
});
test("script runner bounds output and process lifetime and disposal ignores late results", async () => {
  const ac = new AbortController();
  const run = (timeout = 1500) =>
    runJsonProgram(file, root, {}, timeout, ac.signal);
  for (const command of [
    "echo garbage",
    'echo "{}"; exit 4',
    "head -c 65537 /dev/zero",
    String.raw`printf '\377'`,
  ]) {
    script(command);
    await assert.rejects(run(), /unavailable/);
  }
  await assert.rejects(
    runJsonProgram(file + ".absent", root, {}, 1000, ac.signal),
  );
  script("(sleep .3; echo orphan > orphan) & wait");
  await assert.rejects(run(75), /unavailable/);
  await delay(400);
  assert(!existsSync(join(root, "orphan")));
  ac.abort();
  await assert.rejects(run(), /Stopped/);
  const a = create();
  const before = readState(db, "account:shared");
  script("sleep 5\n" + output(sample));
  const pending = a.all();
  a.stop();
  await pending;
  await a.all();
  assert.deepEqual(readState(db, "account:shared"), before);
});
test("the daemon polls executor accounts independently and never runs them when delegation is disabled", async (t) => {
  const modules = { quota: { enabled: false }, mainstage: { enabled: false } };
  const f = await setup({ modules });
  t.after(f.close);
  writeFileSync(
    f.dir + "/config/delegation.yaml",
    "accounts:\n  external:\n    command: ./check\n",
  );
  script(
    "echo invoked >> observed\n" + output(sample),
    f.dir + "/config/check",
  );
  await f.restart();
  const count = () =>
    readFileSync(f.dir + "/config/observed", "utf8")
      .trim()
      .split("\n").length;
  assert((await f.api()).quotaEnabled);
  for (
    let i = 0;
    i < 2000 && (await f.api("quota?poll=1")).executorAccounts[0].checking;
    i++
  )
    await delay(10);
  const cache = await f.api("quota?poll=1");
  assert.equal(cache.executorAccounts[0].items.length, 2);
  assert.equal(count(), 1);
  await assert.rejects(f.api("quota?architect=codex"), /Invalid usage target/);
  await assert.rejects(f.api("quota?account=missing"), /Invalid usage target/);
  assert.equal(count(), 1);
  const refreshed = await f.api("quota?account=external");
  assert.equal(refreshed.executorAccounts[0].items[1].remaining, 2.75);
  assert.equal(count(), 2);
  await f.restart();
  assert.equal(
    (await f.api("quota?poll=1")).executorAccounts[0].checkedAt,
    refreshed.executorAccounts[0].checkedAt,
  );
  writeFileSync(
    f.dir + "/config/config.json",
    JSON.stringify({ modules: { ...modules, delegation: { enabled: false } } }),
  );
  await f.restart();
  await assert.rejects(f.api("quota"), /disabled/);
  assert.equal(count(), 2);
});
