import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  existsSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { setup } from "./fixture.ts";
import type { Config } from "../src/core/config.ts";

const root = mkdtempSync("/tmp/aeolus-quota-");
process.env.AEOLUS_HOME = root;
const { codexQuota, readCodex } =
  await import("../src/modules/architects/codex/quota.ts");
const { claudeQuota, claudeUsage, readClaude } =
  await import("../src/modules/architects/claude/quota.ts");
const { Quotas } = await import("../src/modules/quota/index.ts");
after(() => rmSync(root, { recursive: true, force: true }));

test("only structured subscription evidence is actionable and snapshots expire", () => {
  assert.equal(
    codexQuota({ rateLimits: { rateLimitReachedType: {} } }).state,
    "unknown",
  );
  const cache = new Quotas();
  assert.equal(cache.current("claude").state, "unknown");
  for (const q of [null, {}, { status: "rejected", rateLimitType: "other" }])
    assert.equal(claudeQuota(q).state, "unknown");
  const q = claudeQuota({
    status: "allowed_warning",
    rateLimitType: "five_hour",
    utilization: 0.751,
    resetsAt: 2000000000,
  });
  assert.equal(q.state, "available");
  assert.equal(q.windows[0].usedPercent, 75.1);
  cache.record("claude", q);
  cache.record("claude", {
    ...q,
    state: "exhausted",
    checkedAt: q.checkedAt - 1,
  });
  assert.deepEqual(cache.current("claude"), q);
  assert.equal(
    claudeQuota({ status: "rejected", rateLimitType: "seven_day" }).state,
    "exhausted",
  );
  assert.equal(
    claudeQuota({ status: "rejected", errorCode: "credits_required" }).state,
    "exhausted",
  );
  cache.record("past", { ...q, checkedAt: Date.now() - 61000 });
  assert.equal(cache.current("past").state, "unknown");
  cache.record(
    "elapsed",
    claudeQuota({ status: "allowed", utilization: 0.5, resetsAt: 1 }),
  );
  assert.equal(cache.current("elapsed").state, "unknown");
  const data = {
    ordinaryUsageAllowed: true,
    accountId: "private",
    rateLimitsByLimitId: {
      codex: {
        primary: { usedPercent: 27, windowDurationMins: 300 },
        secondary: { usedPercent: 101 },
      },
    },
  };
  const snapshot = codexQuota(data);
  assert.equal(snapshot.state, "available");
  assert.equal(snapshot.windows.length, 1);
  assert(!JSON.stringify(snapshot).includes("private"));
  for (const x of [
    { ordinaryUsageAllowed: false },
    { rateLimits: { spendControlReached: true } },
    { rateLimits: { rateLimitReachedType: "rate_limit_reached" } },
  ])
    assert.equal(codexQuota(x).state, "exhausted");
  for (const x of [null, { rateLimits: { primary: { usedPercent: 0 } } }])
    assert.equal(codexQuota(x).state, "unknown");
});
test("quota RPC is bounded, excludes secrets and combines overlapping requests", async (t) => {
  const path = process.env.PATH;
  t.after(() => {
    process.env.PATH = path;
    delete process.env.TEST_SECRET;
  });
  process.env.PATH = root;
  process.env.TEST_SECRET = "secret";
  const cfg = { models: { secretNames: ["TEST_SECRET"] } } as unknown as Config;
  const stub = (body: string) =>
    writeFileSync(root + "/codex", "#!" + process.execPath + "\n" + body, {
      mode: 0o700,
    });
  assert.equal((await readCodex(cfg)).state, "unknown");
  stub("setInterval(()=>{},1000)");
  assert.equal((await readCodex(cfg, 40)).state, "unknown");
  for (const src of [
    'console.log("x".repeat(1200000))',
    'console.log(JSON.stringify({id:"init",error:{}}))',
    "process.exit(1)",
  ]) {
    stub(src);
    assert.equal((await readCodex(cfg)).state, "unknown");
  }
  stub(`if(process.env.TEST_SECRET)process.exit(1);
 require("node:fs").appendFileSync("count","x");
 console.log("broken");console.log("null");console.log('{"method":"notice"}');
 process.stdin.on("data",b=>{
 const msg=JSON.parse(b.toString().trim().split("\\n").at(-1));
 console.log(JSON.stringify({id:msg.id,result:{ordinaryUsageAllowed:true}}))
 })`);
  const cache = new Quotas();
  const out = await Promise.all([cache.refresh(cfg), cache.refresh(cfg)]);
  assert.equal(out[0].codex.state, "available");
  assert.equal(readFileSync(root + "/count", "utf8"), "x");
});
test("daemon quota query does not create a conversation or expose account details", async (t) => {
  const { follow, api, dir, close, cwd, until } = await setup();
  t.after(close);
  writeFileSync(
    dir + "/codex",
    "#!/usr/bin/env node\n" + readFileSync("tests/fixtures/codex.cjs", "utf8"),
    { mode: 0o700 },
  );
  assert.equal((await api("quota")).codex.windows[0].usedPercent, 16);
  assert.equal((await api()).runs.length, 0);
  await follow("quota-report");
  await until((s) => s.runs[0]?.status === "completed");
  assert.equal((await api("quota")).claude.state, "available");
});
test("an elapsed reset expires observations even when utilization is missing", () => {
  const q = new Quotas();
  q.record(
    "claude",
    claudeQuota({
      status: "rejected",
      rateLimitType: "five_hour",
      resetsAt: 1,
    }),
  );
  q.record(
    "codex",
    codexQuota({
      ordinaryUsageAllowed: true,
      rateLimits: { primary: { usedPercent: -1, resetsAt: 1 } },
    }),
  );
  for (const name of ["claude", "codex"])
    assert.equal(q.current(name).state, "unknown");
});

test("Claude subscription windows use percent for control replies and fractions for events", async () => {
  for (const data of [
    null,
    { rate_limits_available: true },
    {
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 12 },
        seven_day: { resets_at: "2040-01-01T00:00:00Z" },
      },
    },
  ])
    assert.equal(claudeUsage(data).state, "unknown");
  const limits = {
    five_hour: { utilization: 0 },
    seven_day: { utilization: 66, resets_at: "2040-01-01T00:00:00Z" },
  };
  const q = claudeUsage({ rate_limits_available: true, rate_limits: limits });
  assert.equal(q.state, "available");
  assert.deepEqual(
    q.windows.map((w) => w.usedPercent),
    [0, 66],
  );
  assert.equal(q.windows[1].resetsAt, 2208988800);
  limits.seven_day.utilization = 100;
  assert.equal(
    claudeUsage({ rate_limits_available: true, rate_limits: limits }).state,
    "exhausted",
  );
  const event = claudeQuota({
    status: "allowed",
    unifiedWindows: {
      five_hour: { utilization: 0.21 },
      seven_day: { utilization: 1, status: "rejected" },
    },
  });
  assert.equal(event.state, "exhausted");
  assert.deepEqual(
    event.windows.map((w) => w.usedPercent),
    [21, 100],
  );
});

test("sparse updates never renew an omitted window indefinitely", () => {
  const cache = new Quotas();
  const now = Date.now();
  const first = codexQuota({
    ordinaryUsageAllowed: true,
    rateLimits: {
      primary: { usedPercent: 9, windowDurationMins: 300 },
      secondary: { usedPercent: 53, windowDurationMins: 10080 },
    },
  });
  cache.record("codex", { ...first, checkedAt: now - 61000 });
  const second = codexQuota({
    rateLimits: { primary: { usedPercent: 17, windowDurationMins: 300 } },
  });
  cache.observe("codex", { ...second, checkedAt: now - 30000 });
  assert.deepEqual(
    cache.current("codex").windows.map((w) => w.usedPercent),
    [17, 53],
  );
  cache.observe("codex", { ...second, checkedAt: now });
  assert.equal(cache.current("codex").windows.length, 1);
  cache.observe("codex", { ...first, checkedAt: now - 1 });
  assert.equal(cache.current("codex").state, "unknown");
  cache.observe("codex", { ...first, checkedAt: now + 61000 });
  assert.equal(cache.current("codex").windows.length, 2);
});

test("Claude quota disables personal hooks and tools and ignores unrelated frames, errors and malformed replies", async () => {
  const path = process.env.PATH;
  process.env.PATH = root;
  try {
    const cfg = {} as Config;
    for (const ok of [true, false]) {
      writeFileSync(
        root + "/claude",
        "#!" +
          process.execPath +
          "\n" +
          `
 const args=process.argv.slice(2);
 for(const flag of ["--safe-mode","--restricted","--no-session-persistence","--disable-slash-commands","--strict-mcp-config","--tools"])
   if(!args.includes(flag))process.exit(1);
 if(args[args.indexOf("--tools")+1]!==""||args.includes("--plugin-dir")||args.includes("--mcp-config"))process.exit(1);
 const log=o=>console.log(JSON.stringify(o));
 require("node:readline").createInterface({input:process.stdin}).on("line",l=>{
 const {type,request_id,request}=JSON.parse(l);
 if(type!=="control_request" || request.subtype!==(request_id==="init"?"initialize":"get_usage"))process.exit(1);
 log({type:"system"});log({type:"control_response",response:{request_id:"other"}});
 log({type:"control_response",response:{request_id,subtype:"${ok ? "success" : "error"}",response:{rate_limits_available:true,rate_limits:{five_hour:{utilization:11},seven_day:{utilization:22}}}}});
 });`,
        { mode: 0o700 },
      );
      assert.equal((await readClaude(cfg)).state, ok ? "available" : "unknown");
    }
  } finally {
    process.env.PATH = path;
  }
});

test("independent reads refresh busy clients and automatic polls reuse the cache", async (t) => {
  const { follow, api, dir, close, cwd, until } = await setup();
  t.after(close);
  const codex = readFileSync("tests/fixtures/codex.cjs", "utf8")
    .replace(
      'if (method === "account/rateLimits/read")',
      'if(method==="account/rateLimits/read")fs.appendFileSync("requests","x"); if (method === "account/rateLimits/read")',
    )
    .replace(
      'if (params.input[0].text === "slow")',
      'if(params.input[0].text==="slow") log({method:"account/rateLimits/updated",params:{rateLimits:{limitId:"codex",primary:{usedPercent:39,windowDurationMins:300}}}}); if (params.input[0].text === "slow")',
    );
  writeFileSync(dir + "/codex", "#!/usr/bin/env node\n" + codex, {
    mode: 0o700,
  });
  const state = dir + "/state/";
  const count = () => readFileSync(state + "requests", "utf8").length;
  const first = await api("quota?poll=1");
  assert.equal(first.claude.windows[1].usedPercent, 52);
  await api("quota?poll=1");
  assert.equal(count(), 1);
  const only = await api("quota?architect=claude");
  assert.deepEqual(only.codex, first.codex);
  for (const query of [
    "architect=missing",
    "architect=codex&account=missing",
    "account=absent",
    "poll=1&architect=codex",
  ])
    await assert.rejects(api("quota?" + query), /Invalid usage target/);
  assert.equal(count(), 1);
  const run = await follow("slow", "codex");
  await until((s) => s.runs[0]?.progress === "commandExecution");
  assert.equal((await api("quota?poll=1")).codex.windows[0].usedPercent, 39);
  assert.equal(count(), 1);
  const update = await api("quota");
  assert.equal(count(), 2);
  assert.equal(update.codex.windows[0].usedPercent, 16);
  assert.equal(update.claude.state, "available");
  await api("runs/" + run.runId + "/cancel", {});
  await until((s) => s.runs[0]?.status === "cancelled");
  await api("quota");
  assert.equal(count(), 3);
  const other = await follow("block", "claude");
  await until((s) => s.runs[1]?.progress === "read");
  writeFileSync(dir + "/claude", "#!/usr/bin/env node\nprocess.exit(1)");
  const failed = (await api("quota")).claude;
  assert.equal(failed.state, "unknown");
  assert.equal(failed.windows[1].usedPercent, 52);
  assert.equal(count(), 4);
  await api("runs/" + other.runId + "/cancel", {});
});

test("Codex account events reject unrelated buckets and late lookups cannot replace live evidence", async () => {
  const { codex } = await import("../src/modules/architects/codex/adapter.ts");
  const rpc = codex.open({
    adapter: "codex",
    prompt: "inspect",
    commandId: "current",
    session: "",
    resume: false,
    timeoutMs: 500,
  });
  const update = (rateLimits: unknown) =>
    rpc.read(
      JSON.stringify({
        method: "account/rateLimits/updated",
        params: { rateLimits },
      }),
    );
  assert.equal(update(null), undefined);
  assert.equal(update({ limitId: "different" }), undefined);
  assert.equal(update({ primary: { usedPercent: 10 } })?.type, "quota");
  const path = process.env.PATH;
  process.env.PATH = root;
  try {
    const cache = new Quotas();
    const req = cache.refresh({} as Config, "claude");
    cache.observe("claude", {
      checkedAt: Date.now(),
      state: "available",
      windows: [{ minutes: 300, usedPercent: 15 }, { usedPercent: 10 }],
    });
    assert.equal((await req).claude.state, "available");
    const q = cache.current("claude");
    cache.observe("claude", {
      checkedAt: q.checkedAt + 5,
      state: "available",
      windows: [{ usedPercent: 23 }],
    });
    assert.equal(cache.current("claude").windows.length, 2);
  } finally {
    process.env.PATH = path;
  }
});

test("quota discovery follows the configured order and never starts a disabled adapter", async (t) => {
  const { api, dir, close } = await setup({
    architect: { adapter: "claude", enabled: ["claude"] },
  });
  t.after(close);
  writeFileSync(
    dir + "/codex",
    '#!/usr/bin/env node\nrequire("node:fs").writeFileSync("unexpected","")',
    { mode: 0o700 },
  );
  for (const path of ["quota", "quota?poll=1"])
    assert.deepEqual(Object.keys(await api(path)), ["claude"]);
  assert.throws(() => readFileSync(dir + "/state/unexpected"), {
    code: "ENOENT",
  });
  const cache = new Quotas(() => true);
  const originalPath = process.env.PATH;
  process.env.PATH = dir;
  t.after(() => {
    process.env.PATH = originalPath;
  });
  const cfg = {
    architect: { adapter: "codex", enabled: ["codex", "claude"] },
    executors: {},
    dir,
  };
  assert.deepEqual(Object.keys(await cache.refresh(cfg)), ["codex", "claude"]);
  cfg.architect.enabled.push("unsupported");
  await assert.rejects(cache.refresh(cfg), /Unknown architect adapter/);
});

test("stopping quota cancels native probes before they can update a closed store", async () => {
  const path = process.env.PATH;
  process.env.PATH = root;
  try {
    writeFileSync(
      root + "/claude",
      "#!" + process.execPath + "\nsetInterval(()=>{},10000)",
      { mode: 0o700 },
    );
    const cfg = {
      architect: { adapter: "claude", enabled: ["claude"] },
    } as Config;
    const cache = new Quotas();
    const pending = cache.refresh(cfg);
    cache.stop();
    assert.equal((await pending).claude.state, "unknown");
    await assert.rejects(cache.refresh(cfg), /abort/i);
  } finally {
    process.env.PATH = path;
  }
});

test("window reports retain but never extend an explicit decision or count as failed queries", (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  const q = new Quotas(() => true);
  const start = now;
  q.record("codex", codexQuota({ ordinaryUsageAllowed: true }));
  for (const age of [1, 15000, 30000, 59999, 60001, 120000]) {
    now = start + age;
    q.observe(
      "codex",
      codexQuota({
        rateLimits: { primary: { usedPercent: 42, windowDurationMins: 300 } },
      }),
    );
    const value = q.current("codex");
    assert.equal(value.state, age < 60000 ? "available" : "unknown");
    assert.equal(value.checkedAt, start);
    assert.equal(value.windows[0].usedPercent, 42);
    assert.equal(q.retryAt("codex"), start + 60000);
  }
});

for (const fresh of [true, false])
  test(
    "two projects share " +
      (fresh ? "fresh evidence without probing" : "one on-demand read") +
      " while another architect only reports usage",
    async (t) => {
      const f = await setup({
        architect: {
          adapter: "claude",
          enabled: ["claude", "codex"],
          autoHandoff: true,
        },
        timeoutMs: 30000,
      });
      const { api, follow, until, dir } = f;
      const state = dir + "/state/";
      const requests = () =>
        existsSync(state + "reads")
          ? readFileSync(state + "reads", "utf8").length
          : 0;
      writeFileSync(
        dir + "/claude",
        readFileSync(dir + "/claude", "utf8").replace(
          "utilization:13",
          "utilization:100",
        ),
      );
      const stub = readFileSync("tests/fixtures/codex.cjs", "utf8")
        .replace(
          'if (method === "account/rateLimits/read")',
          [
            'if(method==="account/rateLimits/read"){',
            'fs.appendFileSync("reads","x");',
            'if(!fs.existsSync("release")){const timer=setInterval(()=>{if(fs.existsSync("release")){clearInterval(timer);reply({ordinaryUsageAllowed:true})}},10);return}',
            "}",
            'if (method === "account/rateLimits/read")',
          ].join("\n"),
        )
        .replace(
          'if (params.input[0].text === "slow")',
          'if(prompt==="slow")log({method:"account/rateLimits/updated",params:{rateLimits:{primary:{usedPercent:37,windowDurationMins:300}}}}); if(prompt==="slow")',
        );
      writeFileSync(dir + "/codex", "#!/usr/bin/env node\n" + stub, {
        mode: 0o700,
      });
      if (fresh) {
        writeFileSync(state + "release", "");
        assert.equal((await api("quota")).codex.state, "available");
      }
      const a = await follow("slow", "codex");
      t.after(async () => {
        try {
          if ((await api()).runs[0].status === "running") {
            await api("runs/" + a.runId + "/cancel", {});
            await until((s) => s.runs[0].status === "cancelled");
          }
        } finally {
          await f.close();
        }
      });
      const initial = await until(
        (s) => s.runs[0]?.progress === "commandExecution",
      );
      const panel = api("quota?poll=1");
      if (!fresh) {
        await until(() => requests() === 1);
        // Joins the lookup under way. Without its answer the tasks below
        // would start on this client at once, because nothing speaks against it.
        const { claude } = await api("quota?architect=claude");
        assert.equal(claude.state, "exhausted");
      } else assert.equal((await panel).codex.windows[0].usedPercent, 37);
      assert.equal(requests(), 1);
      const paths = ["next", "parallel"].map((name) => dir + "/" + name);
      for (const path of paths) mkdirSync(path);
      const tasks = await Promise.all(
        paths.map((path) => follow("check", "claude", path)),
      );
      if (!fresh) {
        writeFileSync(state + "release", "");
      }
      assert.equal((await panel).claude.state, "exhausted");
      const final = await until((s) =>
        s.runs.slice(1).every((r: any) => r.status === "completed"),
      );
      assert.equal(requests(), 1);
      assert.equal(final.runs[0].attempt, initial.runs[0].attempt);
      assert.equal(final.runs[0].status, "running");
      for (const [i, path] of paths.entries()) {
        assert.equal(
          final.runs.find((r: any) => r.id === tasks[i].runId).handoff.to,
          "codex",
        );
        assert.equal(
          readFileSync(path + "/codex-inputs", "utf8")
            .trim()
            .split("\n").length,
          1,
        );
        assert(!existsSync(path + "/calls"));
      }
      await api("runs/" + a.runId + "/cancel", {});
      await until((s) => s.runs[0].status === "cancelled");
    },
  );

test("model credit denials survive subscription queries without poisoning other models", async () => {
  const { creditKey } = await import("../src/contracts/quota.ts");
  const q = new Quotas(),
    now = Date.now(),
    reset = Math.floor(now / 1000) + 3600;
  const account = {
    state: "available" as const,
    checkedAt: now - 10,
    windows: [
      { minutes: 300, usedPercent: 14 },
      { minutes: 10080, usedPercent: 41 },
    ],
  };
  q.record("claude", account);
  const denied = claudeQuota(
    { status: "rejected", errorCode: "credits_required", resetsAt: reset },
    "premium",
  );
  q.observe("claude", denied);
  q.observe("claude", denied);
  const group = creditKey("premium");
  assert.deepEqual(q.current("claude"), account);
  assert.ok(q.blocked("claude", group));
  assert.ok(!q.blocked("claude", creditKey("other")));
  assert.equal(q.current("claude", creditKey("other")).state, "available");
  assert.equal(q.current("claude", group).state, "exhausted");
  assert.equal(q.retryAt("claude", group), q.retryAt("claude"));
  assert.equal(q.due("claude", group, true), false);
  q.record("claude", { ...account, checkedAt: now + 10 });
  assert.ok(q.blocked("claude", group));
  q.record("claude", { ...account, checkedAt: reset * 1000 + 1 });
  assert.ok(q.blocked("claude", group));
  q.record("claude", {
    ...account,
    checkedAt: reset * 1000 + 2,
    usageCredits: { state: "available", checkedAt: reset * 1000 + 2 },
  });
  assert.ok(!q.blocked("claude", group));
  q.observe("claude", denied);
  assert.ok(!q.blocked("claude", group));
  const both = claudeQuota(
    {
      status: "rejected",
      errorCode: "credits_required",
      unifiedWindows: { five_hour: { status: "rejected", utilization: 1 } },
    },
    "premium",
  );
  assert.equal(both.creditLimit, undefined);
  assert.equal(both.state, "exhausted");
});

test("only positive credit evidence clears a denial, independent of subscription health", async () => {
  const { creditKey } = await import("../src/contracts/quota.ts");
  const q = new Quotas(),
    key = creditKey("premium");
  const denied = claudeQuota(
    { status: "rejected", errorCode: "credits_required" },
    "premium",
  );
  q.observe("claude", denied);
  let tick = denied.checkedAt;
  for (const [extra, state] of [
    [{ is_enabled: false, credits_can_pay: "no" }, "disabled"],
    [{ is_enabled: true, credits_can_pay: "no" }, "unavailable"],
    [
      { is_enabled: true, spend_limit_reached: true, credits_can_pay: "yes" },
      "limit_reached",
    ],
    [{ is_enabled: true, credits_can_pay: "unknown" }, undefined],
    [{ is_enabled: true, credits_can_pay: "yes" }, "available"],
  ] as const) {
    const sample = claudeUsage({
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 14 },
        seven_day: { utilization: 41 },
        extra_usage: extra,
      },
    });
    assert.equal(sample.usageCredits?.state, state);
    sample.checkedAt = ++tick;
    if (sample.usageCredits) sample.usageCredits.checkedAt = tick;
    q.record("claude", sample);
    assert.equal(q.current("claude").state, "available");
    assert.equal(q.blocked("claude", key), state !== "available");
  }
});

test("stream fractions near either endpoint cannot invent a full or empty period", (t) => {
  const now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  const usage = claudeQuota({
    status: "rejected",
    rateLimitType: "seven_day",
    unifiedWindows: {
      five_hour: { utilization: 0.99999, resetsAt: now / 1000 + 10 },
      seven_day: { resetsAt: now / 1000 + 3600 },
    },
  });
  const q = new Quotas();
  q.observe("claude", usage);
  assert.equal(q.retryAt("claude"), now + 3600000);
  assert.equal(usage.windows[0].usedPercent, 0.99999 * 100);
  assert.equal(
    claudeQuota({
      status: "allowed",
      rateLimitType: "five_hour",
      utilization: 0.00001,
    }).windows[0].usedPercent,
    0.001,
  );
});
