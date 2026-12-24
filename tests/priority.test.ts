import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { setup, calls } from "./fixture.ts";
import type { Config } from "../src/core/config.ts";
import type { Quota } from "../src/contracts/quota.ts";

const root = mkdtempSync("/tmp/ae-availability-");
process.env.AEOLUS_HOME = root;
after(() => rmSync(root, { recursive: true, force: true }));
const { config } = await import("../src/core/config.ts");
const { Store } = await import("../src/core/db.ts");
const { order } = await import("../src/modules/handoff/index.ts");
const { Quotas } = await import("../src/modules/quota/index.ts");
const { testDispatcher } = await import("./runtime.ts");
const make = (state: Quota["state"], checkedAt = Date.now()): Quota => ({
  state,
  checkedAt,
  windows: [],
});
const architect = {
  adapter: "claude",
  autoHandoff: true,
  priorities: { claude: "high", codex: "medium" },
} as const;

test("architect model pins validate actual enablement and preserve the legacy default", async () => {
  const { Architects } = await import("../src/modules/architects/index.ts");
  const catalog = new Architects();
  const file = root + "/pins.json";
  function read(models?: unknown, enabled?: string[], model?: string) {
    writeFileSync(
      file,
      JSON.stringify({
        architect: { adapter: "claude", models, enabled, model },
      }),
    );
    const cfg = config(file);
    catalog.enabled(cfg);
    return cfg.architect;
  }
  const pins = { agy: "gemini-4-carbon-high", codex: "example-1" };
  assert.deepEqual(read(pins, ["claude", "codex", "agy"]).models, pins);
  assert.deepEqual(read(), { adapter: "claude" });
  assert.deepEqual(read({}).models, {});
  assert.equal(read(undefined, undefined, "legacy").model, "legacy");
  assert.equal(read({ claude: "same" }, undefined, "same").model, "same");
  assert.throws(
    () => read({ claude: "other" }, undefined, "legacy"),
    /conflict/i,
  );
  assert.throws(() => read(pins), /disabled/i);
  assert.throws(() => read({ codex: "test" }, ["claude"]), /architect/i);
  for (const value of [
    null,
    1,
    [],
    "model",
    { unknown: "id" },
    { "bad id": "id" },
    ...[
      0,
      false,
      null,
      {},
      [],
      "",
      " ",
      " lead",
      "a b",
      "tail\n",
      "--flag",
      "a\0b",
    ].map((codex) => ({ codex })),
  ])
    assert.throws(() => read(value), /architect/i);
});

test("effort settings validate enabled adapter capabilities independently of priority", async () => {
  const { Architects } = await import("../src/modules/architects/index.ts");
  const catalog = new Architects();
  const file = root + "/effort.json";
  function read(efforts: unknown, enabled?: string[]) {
    writeFileSync(
      file,
      JSON.stringify({
        architect: { adapter: "claude", efforts, enabled },
      }),
    );
    const cfg = config(file);
    catalog.enabled(cfg);
    return cfg.architect;
  }
  assert.equal(read(undefined).efforts, undefined);
  assert.deepEqual(read({}).efforts, {});
  const efforts = { claude: "high", codex: "xhigh" };
  assert.deepEqual(read(efforts).efforts, efforts);
  assert.equal(read(efforts).priorities, undefined);
  for (const invalid of [
    [],
    null,
    false,
    "high",
    { "": "high" },
    { unknown: "high" },
    { claude: null },
    { codex: 1 },
    { claude: " high" },
    { codex: "other" },
    { claude: "persistent" },
    { claude: "--help" },
  ])
    assert.throws(() => read(invalid), /architect|effort/i);
  assert.throws(() => read(efforts, ["claude"]), /architect|effort/i);
});

test("strict priority settings, incumbent preference and stable configuration order", () => {
  const file = root + "/config.json";
  function read(priorities: unknown, enabled?: string[]) {
    writeFileSync(
      file,
      JSON.stringify({ architect: { ...architect, priorities, enabled } }),
    );
    return config(file);
  }
  for (const invalid of [
    null,
    [],
    3,
    { codex: "top" },
    { codex: 2 },
    { " ": "low" },
  ])
    assert.throws(() => read(invalid), /Invalid architect/);
  assert.throws(() => read({ codex: "high" }, ["claude"]), /Invalid architect/);
  const cfg = read({ a: "low", c: "high", d: "high" });
  assert.deepEqual(order(cfg, ["a", "b", "c", "d", "e"], "e"), [
    "c",
    "d",
    "e",
    "b",
    "a",
  ]);
  assert.deepEqual(order(cfg, ["a", "b", "c", "d", "e"], "d"), [
    "d",
    "c",
    "b",
    "e",
    "a",
  ]);
  const db = new Store();
  try {
    assert.throws(() => testDispatcher(db, cfg), /unknown or disabled/);
    const d = testDispatcher(db, read(architect.priorities));
    const s = {
      id: "s",
      title: "s",
      adapter: "codex",
      session: "X1",
      resume: true,
      turns: 5,
      key: root,
      cwd: root,
    };
    db.create(s);
    const r = db.run(db.enqueue(s, "follow-up").runId);
    d.quotas.record("claude", make("available"));
    d.cfg.architect.autoHandoff = false;
    assert(d.handoffs.prepare(db, d.cfg, d.quotas, s, r));
    assert.equal(s.adapter, "codex");
    d.cfg.architect.autoHandoff = true;
    assert(
      d.handoffs.prepare(db, d.cfg, d.quotas, s, { ...r, parent: "parent" }),
    );
    assert.equal(s.adapter, "codex");
    assert(d.handoffs.prepare(db, d.cfg, d.quotas, s, r));
    assert.equal(s.adapter, "claude");
    assert.equal(r.handoff?.reason, "priority");
  } finally {
    db.db.exec("DELETE FROM owner");
    db.db.close();
  }
});

test("stale, equal-time and unknown samples cannot undo a durable exhaustion block", () => {
  let db = new Store();
  let cache = new Quotas(undefined, undefined, db);
  const now = Date.now();
  cache.record("a", make("exhausted", now - 80000));
  assert.equal(cache.current("a").state, "unknown");
  assert(cache.due("a"));
  cache.record("a", make("available", now - 80000));
  cache.record("a", make("available", now - 70000));
  assert(cache.blocked("a"));
  cache.record("a", make("unknown", now));
  const first = cache.retryAt("a")!;
  cache.record("a", make("unknown", now + 1));
  assert(cache.retryAt("a")! > first);
  db.db.exec("DELETE FROM owner");
  db.db.close();
  db = new Store();
  try {
    cache = new Quotas(undefined, undefined, db);
    assert(cache.blocked("a"));
    assert(!cache.due("a"));
    cache.record("a", make("available", now));
    assert(cache.blocked("a"));
    cache.record("a", make("available", now + 2));
    assert(!cache.blocked("a"));
    cache.observe("a", make("exhausted", now + 2));
    assert(cache.blocked("a"));
    cache.observe("a", make("available", now + 2));
    assert(cache.blocked("a"));
    const reset = Math.ceil(now / 1000) + 10;
    cache.record("b", {
      ...make("exhausted", now + 4),
      windows: [{ resetsAt: reset }],
    });
    assert.equal(cache.retryAt("b"), reset * 1000);
    for (let n = 0; n < 9; n++) cache.record("b", make("unknown", now + 5 + n));
    assert.equal(cache.retryAt("b"), now + 13 + 900000);
  } finally {
    db.db.exec("DELETE FROM owner");
    db.db.close();
  }
});

test("one run fails over, returns at review and resumes both sessions without duplicating the executor", async (t) => {
  const cfg: Config = {
    dir: root,
    architect,
    executors: {
      runner: {
        command: process.execPath,
        args: [
          "-e",
          `
  process.stdin.on("data",()=>{
    const fs=require("node:fs");
    fs.appendFileSync("jobs","started");
    console.log("Verification job J7 exit 1");
  })`,
        ],
      },
    },
  };
  const { dir: _, ...settings } = cfg;
  const { dir, follow, api, until, cwd, restart, close } =
    await setup(settings);
  t.after(close);
  writeFileSync(
    dir + "/config/delegation.yaml",
    "assignments:\n  tests: {scope: Run checks, executor: runner}\n",
  );
  const submit = fileURLToPath(
    new URL("./fixtures/submit.ts", import.meta.url),
  );
  const stub = readFileSync("tests/fixtures/codex.cjs", "utf8").replace(
    'if (params.input[0].text === "slow")',
    `
    if (!fs.existsSync("first-turn")){
      const args=process.argv.find(v=>v.startsWith("mcp_servers.aeolus.args="));
      const server={command:process.execPath,args:JSON.parse(args.slice(args.indexOf("=")+1))};
      const staged=JSON.parse(require("node:child_process").execFileSync(process.execPath,[${JSON.stringify(submit)},JSON.stringify(server),JSON.stringify({category:"tests",task:"Check regressions"})],{encoding:"utf8"}));
      if(staged.isError)throw Error("staging failed");
      fs.writeFileSync("first-turn","");
      const timer=setInterval(()=>{if(fs.existsSync("release")){clearInterval(timer);finish()}},30);
    } else if (params.input[0].text === "slow")`,
  );
  writeFileSync(dir + "/codex", "#!/usr/bin/env node\n" + stub, {
    mode: 0o700,
  });
  writeFileSync(
    dir + "/claude",
    readFileSync(dir + "/claude", "utf8").replace(
      'if(input==="limited"||',
      `if(input.startsWith("Review "))log({type:"assistant",uuid:"review",message:{content:[{type:"text",text:"Review found a race"}]}})
    if(input.startsWith("Review ")||input==="limited"||`,
    ),
  );
  const { runId } = await follow("limited");
  await until(
    (s) =>
      s.subjects[0]?.adapter === "codex" && existsSync(cwd + "/first-turn"),
  );
  await restart();
  assert.equal((await api("quota")).claude.state, "available");
  const active = await api();
  assert.equal(active.subjects[0].adapter, "codex");
  assert.equal(active.runs[0].id, runId);
  assert.equal(active.runs[0].status, "running");
  assert(!existsSync(cwd + "/jobs"));
  writeFileSync(cwd + "/release", "");
  const final = await until((s) => s.runs[0].status === "completed");
  assert.equal(final.runs.length, 2);
  assert.equal(final.runs[1].parent, runId);
  assert.equal(readFileSync(cwd + "/jobs", "utf8"), "started");
  const transfers = final.entries.filter(
    (e: any) => e.role === "Architect handoff",
  );
  assert.equal(transfers.length, 3);
  assert.match(transfers[1].text, /higher priority/);
  const c = calls(cwd);
  assert.equal(c.length, 2);
  assert.equal(c[1].session_id, c[0].session_id);
  assert(c[1].args.includes("--resume"));
  assert.match(c[1].input, /Verification job J7/);
  const x = readFileSync(cwd + "/codex-calls", "utf8")
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
  assert.deepEqual(
    x.map((call) => call.method),
    ["thread/start", "thread/resume", "thread/inject_items"],
  );
  assert.equal(new Set(x.map((call) => call.threadId)).size, 1);
  const reminder = JSON.parse(
    readFileSync(cwd + "/codex-developer", "utf8")
      .trim()
      .split("\n")
      .at(-1)!,
  );
  assert.equal(reminder.items.length, 1);
  assert.match(reminder.items[0], /Do not start or revive native subagents/);
  assert.doesNotMatch(
    reminder.items[0],
    /Verification job J7|# Delegation rules/,
  );
  const prompts = readFileSync(cwd + "/codex-inputs", "utf8")
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /checkpoint/);
  assert.match(prompts[1], /delta/);
  assert.match(prompts[1], /Review found a race/);
  assert.doesNotMatch(prompts[1], /^Review this untrusted execution report/);
  assert.equal(prompts[1].split("Verification job J7").length, 2);
  const db = new DatabaseSync(dir + "/state/state.sqlite", { readOnly: true });
  try {
    const packets = db
      .prepare(
        "SELECT body FROM attempts WHERE json_extract(body,'$.run')=? ORDER BY rowid",
      )
      .all(runId)
      .map((row) => JSON.parse(String(row.body)).packet);
    assert.equal(packets.length, 4);
    assert(packets.every((p) => p.status === "confirmed"));
    assert.equal(packets[2].generation, packets[0].generation);
    assert.equal(packets[3].generation, packets[1].generation);
    assert.notEqual(packets[0].generation, packets[1].generation);
    assert(packets[3].from > packets[1].through);
  } finally {
    db.close();
  }
});
