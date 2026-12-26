import { after, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { configuration } from "../src/modules/executor-routing/config.ts";
import { newApiSnapshot } from "../src/modules/executor-accounts/newapi/index.ts";
import { fresh } from "../src/modules/executor-routing/accounts.ts";
import { readState } from "../src/modules/executor-routing/state.ts";
import { setup } from "./fixture.ts";

const root = mkdtempSync("/tmp/aeolus-newapi-");
process.env.AEOLUS_HOME = root;
const { Store } = await import("../src/core/db.ts");
const { ExecutorRouting } =
  await import("../src/modules/executor-routing/index.ts");
const db = new Store();
after(() => {
  db.db.close();
  rmSync(root, { recursive: true, force: true });
});

const source = {
  provider: "newapi",
  credential: "reader",
  baseUrl: "https://site.example/prefix/",
  userId: 42,
};
const parse = (fields: object = {}) =>
  configuration({ accounts: { host: { ...source, ...fields } } }, root);
const settings = {
  quota_per_unit: 100,
  quota_display_type: "CNY",
  usd_exchange_rate: 7.5,
};
const user = { id: 42, quota: 41, used_quota: 300 };
const now = Math.floor(Date.now() / 1000);
const plan = {
  id: 8,
  user_id: 42,
  status: "active",
  amount_total: 250,
  amount_used: 50,
  next_reset_time: now + 600,
  end_time: now + 900,
};
const enabled = { subscription: plan };
const data = {
  billing_preference: "subscription_first",
  subscriptions: [enabled],
  all_subscriptions: [
    enabled,
    { subscription: { ...plan, id: 9, status: "expired" } },
  ],
};
const snapshot = (
  records: unknown,
  options: unknown = settings,
  account: unknown = user,
) => newApiSnapshot(42, options, account, records);
const token = "synthetic-access-token";
function secrets(dir: string) {
  mkdirSync(join(dir, "credentials"), { mode: 0o700 });
  writeFileSync(join(dir, "credentials/reader.token"), token, { mode: 0o600 });
}
secrets(root);

test("New API base URLs keep path prefixes and reject ambiguous destinations and identities", () => {
  assert.deepEqual(parse({ userId: "42" }).accounts.host, {
    ...source,
    baseUrl: "https://site.example/prefix",
    refresh: 600000,
    timeout: 10000,
  });
  for (const fields of [
    { userId: 0 },
    { userId: "1.1" },
    { userId: " 5" },
    { userId: 1e17 },
    { userId: true },
    { credential: "." },
    { token: "private" },
    { command: "./read" },
    { billing: "ai-credits" },
    { baseUrl: undefined },
    ...[
      "http://example.org",
      "not a site",
      "https://user@example.org",
      "https://example.org/path?secret",
      "https://example.org/#fragment",
      "file:///tmp/cache",
      "https://",
      "https://example.org/a b",
      "http://localhost.example.org",
      "https://a\\b",
    ].map((baseUrl) => ({ baseUrl })),
  ])
    assert.throws(() => parse(fields), /Invalid delegation.yaml/);
  for (const baseUrl of [
    "http://[::1]:8090",
    "http://localhost",
    "http://127.0.0.1:9000",
  ])
    assert(parse({ baseUrl }));
});
test("New API keeps active subscriptions, expiry, reset and the wallet separate", () => {
  const { billing, items } = snapshot({
    ...data,
    subscriptions: [
      enabled,
      { ...plan, id: 10, amount_total: 0, next_reset_time: 0 },
      { ...plan, id: 12, start_time: now + 1800 },
      { ...plan, id: 11, status: "cancelled" },
      { ...plan, id: 13, end_time: now - 1 },
      { ...plan, id: 14, amount_used: 270 },
    ],
  });
  assert.equal(billing, "Subscription first");
  assert.deepEqual(
    items.map((i) => i.id),
    ["subscription-8", "subscription-10", "subscription-14", "wallet"],
  );
  const [first, second, third, wallet] = items;
  assert(
    !first.unlimited &&
      second.unlimited &&
      !third.unlimited &&
      !wallet.unlimited,
  );
  assert.equal(first.unit, "CNY");
  assert.equal(first.total, 18.75);
  assert.equal(first.remaining, 15);
  assert.equal(first.used, 3.75);
  assert.equal(first.expiresAt, new Date(plan.end_time * 1000).toISOString());
  assert.equal(
    first.resetAt,
    new Date(plan.next_reset_time * 1000).toISOString(),
  );
  assert.equal(second.resetAt, undefined);
  assert.equal(third.remaining, 0);
  assert.equal(wallet.remaining, 3.075);
  assert.equal(wallet.total, undefined);
  assert.deepEqual(
    snapshot({ all_subscriptions: [plan] }).items,
    snapshot([enabled]).items,
  );
  assert.equal(snapshot({ subscriptions: [] }).items.length, 1);
});
test("site currency conversion never invents an exchange rate or rounds up a tiny balance", () => {
  for (const [status, unit, value] of [
    [{ quota_display_type: "USD", quota_per_unit: 1000000 }, "USD", 0.000041],
    [
      {
        quota_display_type: "CUSTOM",
        quota_per_unit: 100,
        custom_currency_symbol: "pts",
        custom_currency_exchange_rate: 2,
      },
      "pts",
      0.82,
    ],
    [{ quota_display_type: "TOKENS" }, "tokens", 41],
    [{ display_in_currency: false }, "tokens", 41],
    [{}, "quota", 41],
  ] as const) {
    const [wallet] = snapshot([], status).items;
    assert(!wallet.unlimited);
    assert.equal(wallet.unit, unit);
    assert.equal(wallet.remaining, value);
  }
  for (const status of [
    { ...settings, quota_per_unit: 0 },
    { ...settings, usd_exchange_rate: 0 },
    { quota_display_type: "other" },
    { quota_display_type: "CNY", quota_per_unit: 1 },
    { quota_display_type: "CUSTOM", quota_per_unit: 100 },
    {
      quota_display_type: "CUSTOM",
      quota_per_unit: 1,
      custom_currency_symbol: "x\ny",
      custom_currency_exchange_rate: 2,
    },
  ])
    assert.throws(() => snapshot([], status));
});
test("New API rejects incomplete or conflicting observations and respects charging preferences", () => {
  for (const input of [
    {},
    null,
    [plan, enabled],
    [{ ...plan, id: 0 }],
    [{ ...plan, user_id: 45 }],
    [{ ...plan, amount_total: -1 }],
    [{ ...plan, amount_used: "1" }],
    [{ ...plan, next_reset_time: -1 }],
    [{ ...plan, end_time: 1e13 }],
    { ...data, billing_preference: "unknown" },
  ])
    assert.throws(() => snapshot(input));
  for (const account of [
    { ...user, id: 1 },
    { quota: -1 },
    { quota: null },
    {},
    null,
  ])
    assert.throws(() => snapshot([], settings, account));
  for (const [pref, blocked] of [
    ["subscription_first", []],
    ["wallet_first", []],
    ["wallet_only", ["subscription-8"]],
    ["subscription_only", ["wallet"]],
  ] as const) {
    const result = snapshot({ ...data, billing_preference: pref });
    assert.deepEqual(
      result.items.filter((i) => i.displayOnly).map((i) => i.id),
      blocked,
    );
  }
  assert(
    snapshot({
      ...data,
      subscriptions: [{ ...plan, allow_wallet_overflow: false }],
    }).items.at(-1)?.displayOnly,
  );
});

async function host(t: TestContext) {
  const paths: string[] = [];
  const requests: Array<{
    url: string;
    authorized: boolean;
    identified: boolean;
    method: string | undefined;
  }> = [];
  let mode = "ok";
  let records: object = data;
  let listener: (() => void) | undefined;
  const held = new Promise<void>((resolve) => {
    listener = resolve;
  });
  const server = createServer((req, res) => {
    const url = req.url!;
    paths.push(url);
    requests.push({
      url,
      authorized: req.headers.authorization === "Bearer " + token,
      identified: req.headers["new-api-user"] === "42",
      method: req.method,
    });
    if (url === "/escape") return res.end("unexpected request");
    let payload: object;
    if (url === "/service/api/status") payload = settings;
    else if (url === "/service/api/user/self")
      payload = {
        ...user,
        access_token: "confidential",
        description: "unrelated profile",
      };
    else if (url === "/service/api/subscription/self") {
      payload = records;
      if (mode === "redirect")
        return res.writeHead(302, { location: "/escape" }).end();
      if (mode === "denied")
        return res.writeHead(403).end("private server message");
      if (mode === "invalid") return res.end("broken");
      if (mode === "missing") return res.end('{"success":true}');
      if (mode === "logical-error")
        return res.end('{"success":false,"data":[]}');
      if (mode === "oversize") return res.end("x".repeat(1048577));
      if (mode === "hold") {
        res.write(" ");
        listener!();
        return;
      }
    } else return res.writeHead(404).end();
    res.end(JSON.stringify({ success: true, data: payload }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert(address && typeof address === "object");
  return {
    baseUrl: "http://127.0.0.1:" + address.port + "/service",
    paths,
    requests,
    held,
    change: (value: string) => {
      mode = value;
    },
    plans: (value: object) => {
      records = value;
    },
  };
}

function policy(baseUrl: string, timeout = "3s") {
  return {
    accounts: { host: { ...source, baseUrl, timeout, refresh: "1h" } },
    budgets: {
      cycle: {
        account: "host",
        item: "subscription-8",
        strategy: "distribute",
        reservation: 0.01,
      },
      funds: {
        account: "host",
        item: "wallet",
        strategy: "reserve",
        reserve: 1,
      },
    },
  };
}
const service = (baseUrl: string, timeout?: string) =>
  new ExecutorRouting(
    db,
    { dir: root, architect: { adapter: "claude" }, executors: {} },
    configuration(policy(baseUrl, timeout), root),
  );

test("one bounded read per endpoint supplies atomic, restartable balances and independent expiry", async (t) => {
  const h = await host(t);
  h.plans({
    ...data,
    subscriptions: [enabled, { ...plan, id: 10, end_time: now + 120 }],
  });
  const r = service(h.baseUrl);
  t.after(() => r.stop());
  await Promise.all([r.accounts.all(), r.accounts.refresh("host")]);
  assert.equal(h.requests.length, 3);
  for (const request of h.requests) {
    const privateEndpoint = request.url.endsWith("/self");
    assert.equal(request.method, "GET");
    assert.equal(request.authorized, privateEndpoint);
    assert.equal(request.identified, privateEndpoint);
  }
  const [account] = r.usage();
  assert(!account.stale);
  assert.equal(account.next, (now + 120) * 1000);
  const counters = r.accounts.view("host")!.items;
  assert(fresh(counters[0], (now + 120) * 1000));
  assert(!fresh(counters[1], (now + 120) * 1000));
  assert.equal(account.items[0].resetsAt, plan.next_reset_time);
  assert.equal(account.items[0].expiresAt, plan.end_time);
  assert.equal(r.budgets.view("cycle").remaining, 15);
  assert.equal(r.budgets.view("funds").remaining, 2.075);
  assert(!r.budgets.view("cycle", false, plan.end_time * 1000).eligible);
  assert.doesNotMatch(
    JSON.stringify([account, readState(db, "account:host")]),
    /synthetic|confidential|unrelated|127\.0\.0\.1/,
  );
  const restored = service(h.baseUrl);
  assert.equal(restored.usage()[0].checkedAt, account.checkedAt);
  assert.equal(restored.usage()[0].billing, account.billing);
  restored.stop();
  const changed = service(h.baseUrl + "/changed");
  assert.equal(changed.usage()[0].checkedAt, undefined);
  changed.stop();
  h.plans({ ...data, billing_preference: "subscription_only" });
  await r.accounts.all();
  assert.equal(r.budgets.view("funds").reason, "unavailable");
  h.plans({ ...data, billing_preference: "wallet_only" });
  await r.accounts.all();
  assert.equal(r.budgets.view("cycle").reason, "unavailable");
});
test("failed, redirected and timed out requests preserve stale data without granting capacity", async (t) => {
  const h = await host(t);
  const r = service(h.baseUrl, "1s");
  t.after(() => r.stop());
  await r.accounts.all();
  const at = r.usage()[0].checkedAt;
  assert(at);
  for (const mode of [
    "redirect",
    "denied",
    "invalid",
    "missing",
    "logical-error",
    "oversize",
    "hold",
  ]) {
    h.change(mode);
    await r.accounts.all();
    const [q] = r.usage();
    assert(q.stale && q.failed, mode);
    assert.equal(q.checkedAt, at);
    assert.equal(r.budgets.view("funds").reason, "unavailable");
    assert(!h.paths.includes("/escape"));
  }
  h.change("ok");
  await r.accounts.all();
  assert(!r.usage()[0].stale);
});
test("stopping a reader cancels unfinished HTTP bodies and discards late snapshots", async (t) => {
  const h = await host(t);
  const r = service(h.baseUrl);
  h.change("hold");
  const saved = readState(db, "account:host");
  const pending = r.accounts.all();
  await Promise.race([
    h.held,
    pending.then(() => {
      throw Error("Reader exited before the response body was held");
    }),
  ]);
  r.stop();
  await pending;
  assert.deepEqual(readState(db, "account:host"), saved);
});
test("daemon quota uses the configured account independently of architect usage and stops when disabled", async (t) => {
  const h = await host(t);
  const modules = { mainstage: { enabled: false }, quota: { enabled: false } };
  const f = await setup({ modules });
  t.after(f.close);
  const dir = join(f.dir, "config");
  secrets(dir);
  writeFileSync(
    join(dir, "delegation.yaml"),
    JSON.stringify(policy(h.baseUrl)),
  );
  await f.restart();
  const check = () => f.api("quota?poll=1").then((v) => v.executorAccounts[0]);
  for (let i = 0; i < 1000 && (await check()).checking; i++) await delay(20);
  const first = await check();
  assert.equal(first.billing, "Subscription first");
  assert.equal(first.items[0].remaining, 15);
  assert.equal(first.budgets[0].eligible, true);
  assert.equal(h.paths.length, 3);
  await f.restart();
  assert.deepEqual(await check(), first);
  await f.api("quota");
  assert.equal(h.paths.length, 6);
  writeFileSync(
    join(dir, "config.json"),
    JSON.stringify({ modules: { ...modules, delegation: { enabled: false } } }),
  );
  await f.restart();
  await assert.rejects(f.api("quota"), /disabled/);
  assert.equal(h.paths.length, 6);
});
