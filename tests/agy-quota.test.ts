import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
  existsSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Config } from "../src/core/config.ts";
import { fixtureModels, setup } from "./fixture.ts";

const root = mkdtempSync(join(tmpdir(), "aeolus-agy-quota-"));
process.env.HOME = process.env.AEOLUS_HOME = root;
after(() => rmSync(root, { recursive: true, force: true }));
const { Architects } = await import("../src/modules/architects/index.ts");
const { Quotas } = await import("../src/modules/quota/index.ts");
const gemini = "gemini-4-hydrogen-low";
const opus = "claude-opus-5-5-medium";
function settings(model?: string): Config {
  return {
    dir: root,
    executors: {},
    architect: { adapter: "agy", enabled: ["agy"], model },
  };
}
function usage() {
  const group = (id: string, name: string, short: number, long: number) => ({
    name,
    description: "private account identifier",
    buckets: [
      {
        id: id + "-weekly",
        window: "weekly",
        remaining_fraction: long,
        reset_time: "2040-01-01T00:00:00Z",
      },
      {
        id: id + "-5h",
        window: "5h",
        remaining_fraction: short,
        reset_time: "1970-01-01T00:00:00Z",
      },
    ],
  });
  return {
    status: "SUCCESS",
    num_turns: 0,
    response: "private tool output",
    command: {
      name: "usage",
      data: {
        groups: [
          group("gemini", "Gemini Models", 0.9757289886474609, 0.77),
          group("3p", "Claude and GPT models", 1, 0),
        ],
      },
    },
  };
}

test("Agy is opt-in and can be selected without adding it to existing installations", () => {
  const clients = new Architects();
  const ids = (architect: Config["architect"]) =>
    clients.enabled({ ...settings(), architect }).map((c) => c.id);
  assert.deepEqual(ids({ adapter: "claude" }), ["claude", "codex"]);
  assert.deepEqual(ids({ adapter: "codex" }), ["claude", "codex"]);
  assert(ids({ adapter: "agy" }).includes("agy"));
  assert.deepEqual(
    ids({ adapter: "agy", enabled: ["agy"], efforts: { agy: "low" } }),
    ["agy"],
  );
  assert.deepEqual(ids({ adapter: "claude", enabled: ["agy", "claude"] }), [
    "agy",
    "claude",
  ]);
  assert.throws(
    () =>
      ids({ adapter: "agy", enabled: ["agy"], efforts: { agy: "invalid" } }),
    /effort/,
  );
});

test("one Agy query distinguishes Gemini from Claude and GPT without creating a session", async (t) => {
  const f = await setup({ architect: settings(opus).architect });
  t.after(f.close);
  const data = usage();
  writeFileSync(
    join(f.dir, "agy"),
    "#!" +
      process.execPath +
      "\n" +
      [
        'const fs=require("node:fs");',
        'fs.appendFileSync("calls",JSON.stringify(process.argv.slice(2))+"\\n");',
        'if(process.argv.slice(2).join(" ")!=="usage --json")process.exit(2);',
        "console.log(" + JSON.stringify(JSON.stringify(data)) + ");",
      ].join("\n"),
    { mode: 0o700 },
  );
  const q = (await f.api("quota")).agy;
  assert.equal(q.state, "exhausted");
  assert.deepEqual(
    q.windows.map((w: any) => w.minutes),
    [300, 10080],
  );
  assert.deepEqual(
    q.windows.map((w: any) => w.usedPercent),
    [0, 100],
  );
  assert(!q.windows[0].resetsAt);
  assert.equal(q.windows[1].resetsAt, 2208988800);
  assert.deepEqual(
    q.groups.map((g: any) => [g.name, g.state]),
    [
      ["Gemini", "available"],
      ["Claude / GPT", "exhausted"],
    ],
  );
  assert.equal(q.groups[0].windows[1].usedPercent, 23);
  assert(Math.abs(q.groups[0].windows[0].usedPercent - 2.4271) < 0.001);
  assert(!JSON.stringify(q).includes("private"));
  assert.deepEqual((await f.api("quota?poll=1")).agy, q);
  assert.equal(
    readFileSync(join(f.dir, "state", "calls"), "utf8"),
    '["usage","--json"]\n',
  );
  const state = await f.api();
  assert.deepEqual([state.subjects, state.exchanges, state.runs], [[], [], []]);
});

test("Agy quota uses raw remaining fractions, validates both periods and keeps groups separate", async () => {
  const { agyUsage } = await import("../src/modules/architects/agy/quota.ts");
  const data = usage();
  const [g, c] = data.command.data.groups;
  data.command.data.groups.reverse();
  assert.equal(agyUsage(data, gemini).state, "available");
  for (const model of [opus, "gpt-6", "claude-sonnet-5-5-low"])
    assert.equal(agyUsage(data, model).state, "exhausted");
  assert.equal(agyUsage(data).state, "unknown");
  assert.equal(agyUsage(data, "other").state, "unknown");
  for (const invalid of [
    null,
    {},
    [],
    { ...data, status: "FAILED" },
    { ...data, num_turns: 1 },
    { ...data, command: { ...data.command, name: "another" } },
  ]) {
    const q = agyUsage(invalid, gemini);
    assert.equal(q.state, "unknown");
    assert.equal(q.windows.length, 0);
  }
  const bucket = c.buckets[0];
  bucket.remaining_fraction = 0.0000001;
  const tiny = agyUsage(data, opus);
  assert.equal(tiny.state, "available");
  assert(tiny.windows[1].usedPercent! < 100);
  for (const n of [-1, 1.01, Infinity, NaN, "0", null]) {
    bucket.remaining_fraction = n as number;
    assert.equal(agyUsage(data, opus).state, "unknown");
    assert.equal(agyUsage(data, gemini).state, "available");
  }
  bucket.remaining_fraction = 0.2;
  bucket.reset_time = "2000-01-01T00:00:00Z";
  assert.equal(agyUsage(data, opus).state, "unknown");
  bucket.reset_time = "not a date";
  assert.equal(agyUsage(data, opus).state, "unknown");
  bucket.reset_time = "2040-01-01T00:00:00Z";
  assert.equal(agyUsage(data).state, "available");
  c.buckets.push({ ...bucket });
  assert.equal(agyUsage(data, opus).state, "unknown");
  c.buckets.pop();
  c.buckets.splice(0, 1);
  assert.equal(agyUsage(data, opus).state, "unknown");
  g.buckets[1].remaining_fraction = 0;
  assert.equal(agyUsage(data, gemini).state, "exhausted");
  assert.equal(agyUsage(data, opus).state, "unknown");
  data.command.data.groups.push(g);
  assert.equal(agyUsage(data, gemini).state, "unknown");
});

test("Agy control calls omit model secrets and fail closed on errors, cancellation and timeout", async (t) => {
  const { readAgy } = await import("../src/modules/architects/agy/quota.ts");
  const old = process.env.PATH;
  t.after(() => {
    process.env.PATH = old;
    delete process.env.AGY_TEST_SECRET;
  });
  process.env.PATH = root;
  process.env.AGY_TEST_SECRET = "private";
  const cfg = settings(gemini);
  cfg.models = {
    secretNames: ["AGY_TEST_SECRET"],
  } as unknown as Config["models"];
  const stub = (body: string) =>
    writeFileSync(join(root, "agy"), "#!" + process.execPath + "\n" + body, {
      mode: 0o700,
    });
  assert.equal((await readAgy(cfg)).state, "unknown");
  const reply =
    "process.stdout.write(" +
    JSON.stringify(JSON.stringify(usage(), null, 2)) +
    ");";
  stub("if(process.env.AGY_TEST_SECRET)process.exit(1);" + reply);
  const cache = new Quotas();
  assert.equal((await cache.refresh(cfg)).agy.state, "available");
  for (const body of [
    reply + "process.exitCode=1;",
    'console.log("not json")',
    'console.log("x".repeat(1200000))',
  ]) {
    stub(body);
    assert.equal((await readAgy(cfg)).state, "unknown");
  }
  stub("setInterval(()=>{},5000)");
  assert.equal((await readAgy(cfg, 50)).state, "unknown");
  const c = new AbortController();
  const pending = readAgy(cfg, 5000, c.signal);
  c.abort();
  assert.equal((await pending).state, "unknown");
  assert.equal((await readAgy(cfg, 5000, c.signal)).state, "unknown");
});

test("a mixed Agy snapshot applies durable blocks to the current launch model for active and parked sessions", async () => {
  const { Store } = await import("../src/core/db.ts");
  const { Handoffs } = await import("../src/modules/handoff/index.ts");
  const { agyUsage } = await import("../src/modules/architects/agy/quota.ts");
  const cfg = settings(opus);
  cfg.architect.enabled = ["agy", "claude"];
  cfg.architect.autoHandoff = true;
  const now = Date.now();
  const data = usage();
  const sample = agyUsage(data);
  let db = new Store();
  const close = () => {
    db.db.exec("DELETE FROM owner");
    db.db.close();
  };
  try {
    const handoffs = new Handoffs();
    let q = new Quotas(undefined, undefined, db);
    q.record("claude", { state: "available", windows: [], checkedAt: now });
    q.record("agy", sample);
    const seed = (model: string) => {
      const s = {
        id: crypto.randomUUID(),
        adapter: "agy",
        model,
        session: crypto.randomUUID(),
        resume: true,
        cwd: root,
        key: root,
        title: "test",
        turns: 1,
      };
      db.create(s);
      return { s, r: db.run(db.enqueue(s, "next").runId) };
    };
    cfg.architect.model = gemini;
    const first = seed(opus);
    assert(handoffs.prepare(db, cfg, q, first.s, first.r));
    assert.equal(first.s.adapter, "agy");
    cfg.architect.model = opus;
    const second = seed(opus),
      original = second.s.session;
    assert(handoffs.prepare(db, cfg, q, second.s, second.r));
    assert.equal(second.s.adapter, "claude");
    assert.equal(q.current("agy", "gemini").state, "available");
    assert.equal(q.current("agy", "3p").state, "exhausted");
    assert.equal(q.retryAt("agy", "3p"), 2208988800000);
    assert.equal(q.retryAt("agy", "gemini"), sample.checkedAt + 60000);
    q.record("agy", {
      state: "unknown",
      checkedAt: sample.checkedAt + 1,
      windows: [],
    });
    close();
    db = new Store();
    q = new Quotas(undefined, undefined, db);
    assert(q.blocked("agy", "3p"));
    assert(!q.blocked("agy", "gemini"));
    assert.equal(q.current("agy", "3p").state, "unknown");
    // The current default changes while the original Agy session is parked.
    cfg.architect.model = gemini;
    cfg.architect.priorities = { agy: "high" };
    q.record("agy", { ...sample, checkedAt: sample.checkedAt + 2 });
    assert(handoffs.prepare(db, cfg, q, second.s, second.r));
    assert.deepEqual([second.s.adapter, second.s.session], ["agy", original]);
    assert(q.blocked("agy", "3p"));
    assert.equal(q.current("agy", "gemini").state, "available");
    data.command.data.groups[1].buckets[0].remaining_fraction = 0.2;
    q.record("agy", { ...agyUsage(data), checkedAt: sample.checkedAt + 3 });
    assert(handoffs.prepare(db, cfg, q, second.s, second.r));
    assert.deepEqual(
      [second.s.adapter, second.s.session, second.s.model],
      ["agy", original, opus],
    );
    assert(!q.blocked("agy", "3p"));
  } finally {
    close();
  }
});

test("failure confirmation checks the running model even after the configured pool changes", async (t) => {
  const { Handoffs } = await import("../src/modules/handoff/index.ts");
  const { agyUsage } = await import("../src/modules/architects/agy/quota.ts");
  const handoffs = new Handoffs();
  const cfg = settings(gemini);
  const quotas = new Quotas();
  const sample = agyUsage(usage());
  quotas.record("agy", sample);
  t.mock.method(quotas, "afterFailure", async () => sample);
  const s = {
    id: "s",
    cwd: root,
    key: root,
    title: "test",
    session: "thread",
    adapter: "agy",
    resume: true,
    turns: 1,
    model: opus,
  };
  const check = () =>
    handoffs.confirmExhaustion(cfg, quotas, s, "attempt", sample.checkedAt);
  assert.equal(check(), "checking");
  await new Promise((resolve) => setImmediate(resolve));
  const blocked = check();
  assert(blocked && blocked !== "checking");
  assert.equal(blocked.state, "exhausted");
  s.model = gemini;
  cfg.architect.model = opus;
  assert.equal(check(), undefined);
});

test("automatic handoff checks an idle Agy binding before launching a depleted model and waits across restart", async (t) => {
  const cfg = settings(opus);
  cfg.architect.autoHandoff = true;
  const f = await setup({ architect: cfg.architect });
  t.after(f.close);
  const data = usage();
  writeFileSync(
    join(f.dir, "agy"),
    "#!" +
      process.execPath +
      "\n" +
      [
        'const fs=require("node:fs");',
        'fs.appendFileSync(process.env.HOME+"/calls",process.argv[2]+"\\n");',
        'if(process.argv[2]!=="usage")process.exit(1);',
        "console.log(" + JSON.stringify(JSON.stringify(data)) + ");",
      ].join("\n"),
    { mode: 0o700 },
  );
  const a = await f.follow("one");
  const waiting = await f.until((v) => v.runs[0]?.status === "waiting_quota");
  assert.equal(waiting.runs[0].quotaWait.checkAt, 2208988800000);
  await f.restart();
  assert.equal((await f.api()).runs[0].status, "waiting_quota");
  assert.equal(readFileSync(join(f.dir, "calls"), "utf8"), "usage\n");
  await f.api("runs/" + a.runId + "/cancel", {});
  await f.until((v) => v.runs[0].status === "cancelled");
});

function namespaces() {
  return (
    existsSync("/usr/bin/bwrap") &&
    spawnSync("/usr/bin/bwrap", ["--ro-bind", "/", "/", "--", "/bin/true"])
      .status === 0
  );
}

test("a late ACP error after a transfer checks the bound pool, waits across restart and continues once on recovery", async (t) => {
  if (!namespaces())
    return t.skip("Linux user namespaces and Bubblewrap required");
  const f = await setup({
    architect: {
      adapter: "codex",
      enabled: ["codex", "agy"],
      models: { agy: gemini },
      autoHandoff: true,
    },
  });
  t.after(f.close);
  for (const [name, script] of [
    ["agy", "agy-terminal"],
    ["codex", "codex"],
  ]) {
    writeFileSync(
      join(f.dir, name),
      "#!" +
        process.execPath +
        "\n" +
        readFileSync("tests/fixtures/" + script + ".cjs", "utf8"),
      { mode: 0o700 },
    );
  }
  const data = usage();
  data.command.data.groups[1].buckets[0].remaining_fraction = 0.9;
  writeFileSync(join(f.dir, "initial"), JSON.stringify(data));
  data.command.data.groups[0].buckets[0].remaining_fraction = 0;
  writeFileSync(join(f.dir, "limited"), JSON.stringify(data));
  assert.equal((await f.api("quota")).agy.state, "available");
  const { runId, subjectId } = await f.follow("codex-limit");
  const snap = await f.until(
    (s) => s.runs[0]?.status === "waiting_quota" || s.runs[0]?.ended,
  );
  const turn = snap.runs[0];
  assert.equal(turn.status, "waiting_quota", turn.result);
  assert.equal(turn.id, runId);
  assert.equal(turn.handoff.to, "agy");
  assert(!JSON.stringify(snap).includes("private generation diagnostic"));
  assert.equal(
    readFileSync(join(f.dir, "client.log"), "utf8"),
    "available\nprompt\ncommit\ndenied\n",
  );
  await f.restart();
  assert.equal((await f.api()).runs[0].status, "waiting_quota");
  const q = await f.api("quota");
  assert.equal(q.agy.state, "exhausted");
  assert.equal(q.agy.groups[1].state, "available");
  const done = await f.until((s) => s.runs[0]?.status === "completed");
  assert.equal(done.runs.length, 1);
  assert.equal(done.runs[0].subject, subjectId);
  assert.equal(done.subjects[0].adapter, "codex");
  const sent = readFileSync(join(f.cwd, "codex-inputs"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(sent.length, 2);
  assert.equal(sent[0], "codex-limit");
  assert.match(sent[1], /Continue the interrupted request/);
  assert.match(sent[1], /Agy tool/);
  assert(!sent[1].includes("private generation diagnostic"));
  assert.equal(
    readFileSync(join(f.dir, "client.log"), "utf8").split("prompt").length,
    2,
  );
});

test("usage cannot launch personal tools or change native state, while project sessions remain writable", async (t) => {
  const user = mkdtempSync(join(root, "profile-"));
  const old = process.env.PATH;
  t.after(() => {
    process.env.HOME = root;
    process.env.PATH = old;
  });
  process.env.HOME = process.env.PATH = user;
  const global = join(user, ".gemini/config"),
    native = join(user, ".gemini/antigravity-cli");
  mkdirSync(global, { recursive: true });
  mkdirSync(native, { recursive: true });
  mkdirSync(join(user, ".agents/skills"), { recursive: true });
  writeFileSync(join(global, "mcp_config.json"), "private");
  writeFileSync(join(user, ".agents/skills", "personal"), "private");
  writeFileSync(join(native, "state"), "login");
  const script = [
    "#!" + process.execPath,
    'const fs=require("node:fs"), home=process.env.HOME;',
    'const private=["/.gemini/config/mcp_config.json","/.agents/skills/personal"].some(f=>fs.existsSync(home+f));',
    "if(private)process.exit(5);",
    'const file=home+"/.gemini/antigravity-cli/state";',
    'if(fs.readFileSync(file,"utf8")!=="login")process.exit(6);',
    "fs.writeFileSync(file,process.argv[2]);",
    'if(process.argv[2]==="usage")console.log(' +
      JSON.stringify(JSON.stringify(usage())) +
      ");",
  ];
  writeFileSync(join(user, "agy"), script.join("\n"), { mode: 0o700 });
  const cli = () =>
    new Architects().open({
      adapter: "agy",
      prompt: "",
      commandId: "test",
      resume: false,
      session: crypto.randomUUID(),
    });
  const { readAgy } = await import("../src/modules/architects/agy/quota.ts");
  const unsafe = mkdtempSync(join(root, "links-"));
  symlinkSync(join(user, ".gemini"), join(unsafe, ".gemini"));
  process.env.HOME = unsafe;
  assert.throws(cli, /profile/i);
  assert.equal((await readAgy(settings())).state, "unknown");
  process.env.HOME = user;
  if (!namespaces())
    return t.skip("Linux user namespaces and Bubblewrap required");
  const q = await readAgy(settings());
  assert.equal(q.groups?.length, 2);
  assert.equal(readFileSync(join(native, "state"), "utf8"), "login");
  const { bin, args } = cli();
  assert.equal(spawnSync(bin, args, { timeout: 30000 }).status, 0);
  assert.equal(readFileSync(join(native, "state"), "utf8"), "acp");
  assert.equal(
    readFileSync(join(global, "mcp_config.json"), "utf8"),
    "private",
  );
});

test("resets expire only the affected pool and incomplete or conflicting buckets cannot authorize a transfer", async (t) => {
  const { agyUsage } = await import("../src/modules/architects/agy/quota.ts");
  let now = Date.UTC(2030, 0, 1);
  t.mock.method(Date, "now", () => now);
  const data = usage(),
    [g, c] = data.command.data.groups;
  g.buckets[0].reset_time = new Date(now + 10000).toISOString();
  g.name = "Localized heading";
  const cache = new Quotas();
  cache.record("agy", agyUsage(data));
  assert.equal(cache.current("agy", "gemini").state, "available");
  now += 10000;
  assert.equal(cache.current("agy", "gemini").state, "unknown");
  assert.equal(cache.current("agy", "3p").state, "exhausted");
  assert(cache.due("agy", "gemini"));
  assert(!cache.due("agy", "3p"));
  now += 60000;
  assert.equal(cache.current("agy", "3p").state, "unknown");
  assert(cache.blocked("agy", "3p"));
  c.name = "Gemini Models";
  assert(agyUsage(data).groups!.every((q) => q.state === "unknown"));
  c.name = "Claude and GPT models";
  c.buckets[0].id = "3p-invalid";
  assert.equal(agyUsage(data, opus).state, "unknown");
  c.buckets[0].remaining_fraction = 0.5;
  for (const b of c.buckets) {
    Reflect.deleteProperty(b, "id");
    Reflect.deleteProperty(b, "reset_time");
  }
  assert.equal(agyUsage(data, opus).state, "available");
  assert.equal(agyUsage(data, "unsupported").state, "unknown");
  assert.equal(
    agyUsage(
      { ...data, command: { name: "usage", data: { groups: [null, {}] } } },
      opus,
    ).state,
    "unknown",
  );
});

test("priority transfers resume the parked session with a delta and check the newly configured model pool", async (t) => {
  const carbon = "gemini-4-carbon-high";
  const cfg = {
    models: fixtureModels,
    architect: {
      adapter: "claude",
      enabled: ["claude", "codex", "agy"],
      autoHandoff: true,
      priorities: { claude: "high", codex: "medium", agy: "low" },
      models: { agy: carbon },
      efforts: { claude: "high", codex: "xhigh", agy: "high" },
    },
  };
  const f = await setup(cfg);
  t.after(f.close);
  const { dir, cwd, api, until } = f;
  const install = (name: string, script: string) =>
    writeFileSync(join(dir, name), script, { mode: 0o700 });
  install(
    "claude",
    readFileSync(join(dir, "claude"), "utf8").replace(
      "utilization:13",
      'utilization:fs.existsSync("claude-off")?100:13',
    ),
  );
  install(
    "codex",
    "#!/usr/bin/env node\n" +
      readFileSync("tests/fixtures/codex.cjs", "utf8").replace(
        "ordinaryUsageAllowed: true",
        'ordinaryUsageAllowed: !fs.existsSync("codex-off")',
      ),
  );
  const native = crypto.randomUUID();
  install(
    "agy",
    [
      "#!" + process.execPath,
      'const fs=require("node:fs");',
      'if(process.argv[2]==="usage"){console.log(fs.readFileSync("sample","utf8"));process.exit(0)}',
      'if(process.argv[2]!=="acp")process.exit(2);',
      'const send=v=>console.log(JSON.stringify({jsonrpc:"2.0",...v}));',
      "const sessionId=" + JSON.stringify(native) + ";",
      'require("node:readline").createInterface({input:process.stdin}).on("line",line=>{',
      "const {id,method,params:p}=JSON.parse(line);",
      'fs.appendFileSync("acp",line+"\\n");',
      "const reply=result=>send({id,result});",
      'if(method==="initialize")return reply({protocolVersion:1,agentCapabilities:{sessionCapabilities:{resume:{}},_meta:{antigravity:{systemPrompt:{append:true}}}}});',
      'if(method==="session/new"||method==="session/resume")return reply({sessionId,models:{availableModels:[{modelId:"gemini-4-carbon-high"},{modelId:"claude-example-high"}]}});',
      'if(method==="session/set_model")return reply({modelId:p.modelId});',
      'if(method==="session/set_config_option")return reply({configOptions:[{id:p.configId,currentValue:p.value}]});',
      'if(method!=="session/prompt"||p.sessionId!==sessionId)process.exit(3);',
      'send({method:"session/update",params:{sessionId,update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"Carbon result"}}}});',
      'reply({stopReason:"end_turn"});',
      "});",
    ].join("\n"),
  );
  const sample = usage();
  const refresh = async (claude: boolean, codex: boolean, gemini: boolean) => {
    for (const [name, on] of [
      ["claude", claude],
      ["codex", codex],
    ] as const) {
      const flag = join(dir, "state", name + "-off");
      if (on) rmSync(flag, { force: true });
      else writeFileSync(flag, "");
    }
    sample.command.data.groups[0].buckets[0].remaining_fraction = gemini
      ? 1
      : 0;
    sample.command.data.groups[1].buckets[0].remaining_fraction = gemini
      ? 0
      : 1;
    writeFileSync(join(dir, "state", "sample"), JSON.stringify(sample));
    const q = await api("quota");
    const state = (on: boolean) => (on ? "available" : "exhausted");
    assert.deepEqual(
      [q.claude.state, q.codex.state, q.agy.state, q.agy.groups[1].state],
      [
        state(claude),
        state(codex),
        state(cfg.architect.models.agy === carbon ? gemini : !gemini),
        state(!gemini),
      ],
    );
  };
  const lines = (file: string) =>
    readFileSync(join(cwd, file), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  await refresh(true, true, true);
  const { subjectId } = await f.follow("first");
  const done = () => until((v) => v.runs.at(-1)?.status === "completed");
  const first = await done();
  assert.equal(first.subjects[0].adapter, "claude");
  assert(!first.entries.some((e: any) => e.role === "Architect handoff"));
  assert(!lines("calls")[0].args.includes("--model"));
  const send = (text: string) =>
    api("subjects/" + subjectId + "/send", { text });
  await refresh(false, true, true);
  await send("second");
  const second = await done();
  assert.equal(second.subjects[0].adapter, "codex");
  assert.equal(second.subjects[0].model, null);
  assert.equal(lines("codex-calls")[0].model, undefined);
  await refresh(false, false, true);
  await send("third");
  const third = (await done()).subjects[0];
  assert.deepEqual(
    [third.adapter, third.session, third.model],
    ["agy", native, carbon],
  );
  await refresh(true, true, true);
  assert.equal((await api()).subjects[0].adapter, "agy");
  await send("return-marker");
  const back = (await done()).subjects[0];
  assert.equal(back.session, first.subjects[0].session);
  assert.equal(lines("calls").length, 2);
  cfg.architect.models.agy = "claude-example-high";
  writeFileSync(join(dir, "config/config.json"), JSON.stringify(cfg));
  await f.restart();
  // Both overview and preflight now use the configured third-party pool.
  const q = await api("quota");
  assert.equal(q.agy.state, "exhausted");
  await refresh(false, false, true);
  await send("last-marker");
  const waiting = await until((s) => s.runs.at(-1).status === "waiting_quota");
  assert.equal(waiting.subjects[0].adapter, "claude");
  const frames = (method: string) =>
    lines("acp")
      .filter((e) => e.method === method)
      .map((e) => e.params);
  assert.equal(frames("session/prompt").length, 1);
  await refresh(false, false, false);
  const last = (await done()).subjects[0];
  assert.deepEqual(
    [last.session, last.generation, last.model],
    [native, third.generation, cfg.architect.models.agy],
  );
  assert.equal(lines("codex-calls").length, 1);
  assert.equal(frames("session/new").length, 1);
  assert.deepEqual(
    frames("session/resume").map((p) => p.sessionId),
    [native],
  );
  assert.deepEqual(
    frames("session/set_model").map((p) => p.modelId),
    [carbon, cfg.architect.models.agy],
  );
  assert.deepEqual(
    frames("session/set_config_option").map((p) => [p.configId, p.value]),
    [
      ["thought_level", "high"],
      ["thought_level", "high"],
    ],
  );
  const prompts = frames("session/prompt").map((p) => p.prompt[0].text);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /delta/);
  assert.match(prompts[1], /return-marker/);
  assert.equal(prompts[1].split("last-marker").length, 2);
});
