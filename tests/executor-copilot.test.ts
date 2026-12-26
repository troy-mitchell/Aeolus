import { after, mock, test } from "node:test";
import assert from "node:assert/strict";
import childProcess, { type SpawnOptions } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Run } from "../src/core/db.ts";
import { candidates } from "../src/modules/executor-routing/selection.ts";
import { configuration } from "../src/modules/executor-routing/config.ts";
import { readState } from "../src/modules/executor-routing/state.ts";
import { credential } from "../src/modules/executor-accounts/credential.ts";
import { copilotItems } from "../src/modules/executor-accounts/copilot/index.ts";
import { builtinItems } from "../src/modules/executor-accounts/items.ts";

const root = mkdtempSync("/tmp/aeolus-test-accounts-");
process.env.AEOLUS_HOME = join(root, "state");
mkdirSync(process.env.AEOLUS_HOME, { mode: 0o700 });
const { loadPolicy } = await import("../src/modules/delegation/policy.ts");
const { Store } = await import("../src/core/db.ts");
const db = new Store();
after(() => {
  db.db.close();
  rmSync(root, { recursive: true, force: true });
});

const source = { provider: "github-copilot", credential: "personal" };
const parse = (change: object = {}) =>
  configuration({ accounts: { code: { ...source, ...change } } }, root);
const snapshot = {
  entitlementRequests: 500,
  usedRequests: 120,
  remainingPercentage: 76,
  isUnlimitedEntitlement: false,
  resetDate: "2099-01-01T00:00:00Z",
};
const premium = { premium_interactions: snapshot };
const credentials = join(root, "credentials");
mkdirSync(credentials, { mode: 0o700 });
const file = join(credentials, "personal.token");
function save(value: string) {
  writeFileSync(file, value, { mode: 0o600 });
}

// Redirect only the helper entry point. Exercise the actual account service
// and run the unchanged helper against an isolated local SDK.
const project = join(import.meta.dirname, "..");
const helper = join(project, "src/modules/executor-accounts/copilot/sdk.ts");
const local = join(root, "sdk.ts");
copyFileSync(helper, local);
const sdk = join(root, "node_modules/@microsoft/copilot-sdk");
mkdirSync(sdk, { recursive: true });
writeFileSync(join(root, "package.json"), '{"type":"module"}');
writeFileSync(
  join(sdk, "package.json"),
  '{"type":"module","exports":"./stub.js"}',
);
const events = join(root, "events");
const mode = join(root, "mode");
const calls = () =>
  readFileSync(events, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
writeFileSync(
  join(sdk, "stub.js"),
  `
  import assert from "node:assert/strict";
  import { appendFileSync, readFileSync } from "node:fs";
  const log = name => appendFileSync(${JSON.stringify(events)}, JSON.stringify([name, process.cwd()])+"\\n");
  export const RuntimeConnection = {forInProcess: options => options};
  export class CopilotClient {
    constructor(options) {
      assert.equal(options.mode, "empty");
      assert.equal(options.github.useLoggedInUser, false);
      assert.equal(options.observability.logLevel, "none");
      assert.equal(options.runtime.baseDirectory, process.cwd());
      assert.equal(process.env.HOME, process.cwd());
      assert.equal(process.env.COPILOT_TELEMETRY_DISABLED, "true");
      assert.equal(process.env.GH_TOKEN, undefined);
      assert(!JSON.stringify([process.argv,process.env]).includes("synthetic"));
    }
    async start() {}
    async stop() { log("stop") }
    rpc = {account: {getQuota: async args => {
      assert.deepEqual(args,{gitHubToken:"synthetic"});
      log("query");
      const action=readFileSync(${JSON.stringify(mode)},"utf8");
      if(action==="spent") return {quotaSnapshots:{premium_interactions:{...${JSON.stringify(snapshot)}, usedRequests:160,remainingPercentage:68}}};
      if(action==="hang") return new Promise(()=>setInterval(()=>{},500));
      if(action==="error") throw Error("private response");
      if(action==="oversize") return {quotaSnapshots:{data:"x".repeat(70000)}};
      if(action==="wait") await new Promise(r=>setTimeout(r,500));
      return {quotaSnapshots: {...${JSON.stringify(premium)},chat:{...${JSON.stringify(snapshot)}, isUnlimitedEntitlement:true}, private:"ignored"}};
    }}};
  }
`,
);
const spawn = childProcess.spawn;
const launch = mock.method(
  childProcess,
  "spawn",
  (file: string, args: string[], options: SpawnOptions) => {
    assert.equal(file, process.execPath);
    assert.deepEqual(args, [helper]);
    return spawn(file, [local], options);
  },
);
syncBuiltinESMExports();
after(() => {
  launch.mock.restore();
  syncBuiltinESMExports();
});
const { ExecutorRouting } =
  await import("../src/modules/executor-routing/index.ts");
const create = (change: object = {}) =>
  new ExecutorRouting(
    db,
    { dir: root, architect: { adapter: "claude" }, executors: {} },
    configuration(
      {
        accounts: { code: { ...source, billing: "ai-credits", ...change } },
        budgets: {
          daily: {
            strategy: "distribute",
            account: "code",
            item: "ai-credits",
            reservation: 0.001,
          },
          other: {
            strategy: "reserve",
            account: "code",
            item: "chat",
            reserve: 0,
          },
        },
      },
      root,
    ),
  );
test("Copilot config accepts private references only and never guesses a billing plan", () => {
  assert.deepEqual(parse().accounts.code, {
    ...source,
    refresh: 600000,
    timeout: 10000,
  });
  for (const change of [
    { provider: "unknown" },
    { credential: undefined },
    { credential: "../path" },
    { token: "private" },
    { command: "./tool" },
    { baseUrl: "http://example.test" },
    { billing: "usd" },
    { refresh: "0s" },
    { timeout: "61s" },
  ])
    assert.throws(() => parse(change), /Invalid delegation.yaml/);
  const [raw] = copilotItems(premium, undefined);
  assert.equal(raw.id, "premium");
  assert.equal(raw.unit, "units");
  const [requests] = copilotItems(premium, "premium-requests");
  assert.equal(requests.id, "premium-requests");
  assert.equal(requests.unit, "requests");
  const [credits] = copilotItems(premium, "ai-credits");
  assert.deepEqual(credits, {
    id: "ai-credits",
    name: "Premium",
    type: "credits",
    unit: "AI credits",
    total: 500,
    used: 120,
    remaining: 380,
    resetAt: snapshot.resetDate,
  });
});

test("private credential files reject missing, shared, invalid and linked inputs", () => {
  const read = () => credential(root, "personal");
  assert.throws(read);
  for (const token of [
    "",
    "space inside",
    "several\nlines",
    "x".repeat(16385),
    "bad\0",
  ]) {
    save(token);
    assert.throws(read);
  }
  save("synthetic\r\n");
  assert.equal(read(), "synthetic");
  assert.throws(() => credential(root, "../personal"));
  chmodSync(file, 0o640);
  assert.throws(read);
  chmodSync(file, 0o600);
  chmodSync(credentials, 0o755);
  assert.throws(read);
  chmodSync(credentials, 0o700);
  symlinkSync(file, join(credentials, "link.token"));
  assert.throws(() => credential(root, "link"));
  mkdirSync(join(credentials, "folder.token"));
  assert.throws(() => credential(root, "folder"));
  const alternate = join(root, "other");
  mkdirSync(alternate);
  symlinkSync(credentials, join(alternate, "credentials"));
  assert.throws(() => credential(alternate, "personal"));
});

test("Copilot validates quantities and reset windows independently of overage permissions", () => {
  const read = (fields: object) =>
    builtinItems.parse(
      copilotItems(
        {
          premium_interactions: { ...snapshot, ...fields },
        },
        "ai-credits",
      ),
    )[0];
  for (const invalid of [
    { entitlementRequests: -2 },
    { usedRequests: -1 },
    { usedRequests: "3" },
    { remainingPercentage: 30 },
    { remainingPercentage: 110 },
    { resetDate: "tomorrow" },
  ])
    assert.throws(() => read(invalid));
  assert.throws(() =>
    builtinItems.parse(copilotItems({ other: snapshot }, undefined)),
  );
  const limited = read({
    usedRequests: 600,
    remainingPercentage: 0,
    overageAllowedWithExhaustedQuota: true,
    overage: 100,
  });
  assert(!limited.unlimited);
  assert.equal(limited.remaining, 0);
  assert.equal(read({ resetDate: undefined }).resetAt, undefined);
  const windows = copilotItems(
    {
      chat: {
        ...snapshot,
        isUnlimitedEntitlement: true,
        entitlementRequests: 0,
      },
      completions: { ...snapshot, entitlementRequests: -1 },
    },
    undefined,
  );
  assert.deepEqual(
    windows.map((i) => [i.id, i.unlimited]),
    [
      ["chat", true],
      ["completions", true],
    ],
  );
  assert(windows.every((i) => !("remaining" in i)));
});

test("one account RPC feeds the cache and ledger without ambient login, project data or secrets", async () => {
  save("synthetic\n");
  writeFileSync(mode, "ready");
  process.env.GH_TOKEN = "ambient";
  const service = create();
  await Promise.all([service.accounts.all(), service.accounts.refresh("code")]);
  delete process.env.GH_TOKEN;
  assert.deepEqual(
    calls().map((c) => c[0]),
    ["query", "stop"],
  );
  assert(!existsSync(calls()[0][1]));
  assert.equal(service.budgets.view("daily").opening, 380);
  assert.equal(service.budgets.view("other").reason, "unavailable");
  const [q] = service.usage();
  assert.equal(q.failed, false);
  assert.equal(q.items.length, 2);
  assert.doesNotMatch(
    JSON.stringify([q, readState(db, "account:code")]),
    /synthetic|personal|ignored|private/,
  );
  service.stop();
  const cached = create({ refresh: "15m" });
  assert.deepEqual(cached.usage()[0].items, q.items);
  cached.stop();
  const different = create({ billing: "premium-requests" });
  assert.equal(different.usage()[0].items.length, 0);
  different.stop();
  for (const action of ["error", "oversize", "hang"]) {
    writeFileSync(mode, action);
    const failed = create({ timeout: "1s" });
    await failed.accounts.all();
    assert(failed.usage()[0].stale && failed.usage()[0].failed);
    assert.deepEqual(failed.usage()[0].items, q.items);
    assert.equal(failed.budgets.view("daily").reason, "unavailable");
    assert(!existsSync(calls().at(-1)[1]));
    failed.stop();
  }
  assert.equal(calls().filter((c) => c[0] === "query").length, 4);
});

test("rotation invalidates an in-flight reply and stopping the reader reaps its helper", async () => {
  for (const cancel of [false, true]) {
    save("synthetic");
    writeFileSync(mode, cancel ? "hang" : "wait");
    writeFileSync(events, "");
    const service = create();
    const pending = service.accounts.all();
    for (let i = 0; i < 2000 && !readFileSync(events, "utf8"); i++)
      await delay(10);
    assert.equal(calls()[0][0], "query");
    if (cancel) service.stop();
    else save("replacement");
    await pending;
    assert(!existsSync(calls()[0][1]));
    assert(!service.budgets.view("daily").eligible);
    service.stop();
  }
});

test("removing a credential drops cached capacity without starting a helper", async (t) => {
  save("synthetic");
  writeFileSync(mode, "ready");
  const service = create();
  t.after(() => service.stop());
  await service.accounts.all();
  assert(service.budgets.view("daily").eligible);
  const before = calls();
  rmSync(file);
  const reopened = create();
  t.after(() => reopened.stop());
  assert.deepEqual(reopened.usage()[0].items, []);
  await service.accounts.all();
  assert.deepEqual(service.usage()[0].items, []);
  assert.equal(service.budgets.view("daily").reason, "unavailable");
  assert.deepEqual(calls(), before);
});

test("the published daily route shares usage, switches on exhaustion and retires emergency capacity on recovery", async (t) => {
  const start = Date.parse("2098-12-22T12:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const guide = readFileSync(
    join(project, "docs/guide/executor-routing.md"),
    "utf8",
  );
  const yaml = guide
    .split("## Prefer a daily allowance")[1]
    .split("```yaml")[1]
    .split("```")[0];
  writeFileSync(join(root, "delegation.yaml"), yaml);
  const cfg = {
    dir: root,
    architect: { adapter: "claude" },
    executors: {
      "pi-copilot": { adapter: "pi" },
      "pi-endpoint": { adapter: "pi" },
    },
  };
  for (const [alias, defaultProvider] of [
    ["pi-copilot", "github-copilot"],
    ["pi-endpoint", "fixture"],
  ]) {
    const dir = join(process.env.AEOLUS_HOME!, "executors/pi", alias);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "settings.json"),
      JSON.stringify({ defaultProvider }),
    );
  }
  const { routing, policy } = loadPolicy(cfg);
  assert.doesNotMatch(
    policy.instructions!,
    /github-copilot|personal|example.org|pi-endpoint/,
  );
  // Fail closed if a future edit to the guide points the fixture elsewhere.
  assert.deepEqual(routing.accounts.copilot, {
    ...source,
    billing: "ai-credits",
    refresh: 600000,
    timeout: 10000,
  });
  assert.deepEqual(routing.accounts.site, {
    provider: "newapi",
    credential: "platform",
    baseUrl: "https://api.example.org",
    userId: 123,
    refresh: 600000,
    timeout: 10000,
  });
  const requests = t.mock.method(globalThis, "fetch", () => {
    throw Error("The guide must not contact a real account");
  });
  const service = new ExecutorRouting(db, cfg, routing);
  t.after(() => service.stop());
  const select = (category: string) =>
    candidates(
      routing,
      service.budgets,
      { executorRoute: policy.targets[category] } as Run,
      service.health,
    )[0];
  save("synthetic");
  writeFileSync(mode, "ready");
  await service.accounts.refresh("copilot");
  assert.equal(service.budgets.view("daily").allowance, 38);
  assert.equal(select("code").executor, "pi-copilot");
  assert.equal(select("tests").executor, "pi-copilot");
  writeFileSync(mode, "spent");
  await service.accounts.refresh("copilot");
  const secondary = select("tests");
  assert.equal(secondary.executor, "pi-endpoint");
  // Missing account credentials affect display, not service health.
  await service.accounts.refresh("site");
  assert(service.accounts.view("site")!.failed);
  assert.equal(requests.mock.callCount(), 0);
  assert.equal(select("code").reason, "alternate platform");
  const submit = (kind: "platform" | "success") => {
    const ticket = service.health.begin(secondary, "job", crypto.randomUUID());
    service.health.finish(secondary, ticket, { kind, rejected: false });
  };
  for (let i = 0; i < 3; i++) submit("platform");
  const fallback = select("code");
  assert.equal(fallback.executor, "pi-copilot");
  assert.equal(fallback.reason, "emergency");
  assert.equal(fallback.budget?.remaining, 74);
  assert.equal(service.usage()[0].budgets[0].emergencyRemaining, 74);
  t.mock.timers.setTime(start + 600001);
  for (let i = 0; i < 3; i++) submit("success");
  assert.equal(select("tests").executor, "pi-endpoint");
  assert.equal(service.usage()[0].budgets[0].emergencyRemaining, undefined);
  assert.equal(fallback.executor, "pi-copilot");
  writeFileSync(mode, "error");
  await service.accounts.refresh("copilot");
  for (let i = 0; i < 3; i++) submit("platform");
  assert.equal(select("tests"), undefined);
});
