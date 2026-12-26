import assert from "node:assert/strict";
import { after, test } from "node:test";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import type { Run, Subject, NativeInput } from "../src/core/db.ts";
import type { Outcome } from "../src/contracts/architect.ts";

const root = mkdtempSync("/tmp/aeolus-review-");
const home = join(root, "state");
const workers = join(home, "workers");
mkdirSync(workers, { recursive: true });
process.env.HOME = root;
process.env.AEOLUS_HOME = home;
const config = join(root, "config");
mkdirSync(config);
process.env.AEOLUS_CONFIG = join(config, "config.json");
process.env.PATH = root;
const { Store } = await import("../src/core/db.ts");
const { Dispatcher } = await import("../src/control/dispatcher.ts");
const { Architects, architect } =
  await import("../src/modules/architects/index.ts");
const { runWorker } = await import("../src/control/worker.ts");
const sessions = await import("../src/modules/sessions/index.ts");
const recovery = await import("../src/modules/recovery/index.ts");
const { record, history } = await import("../src/modules/sessions/work.ts");
const { base } = await import("../src/control/inputs.ts");
const uuid = () => crypto.randomUUID();
let db = new Store();
after(() => {
  db.db.close();
  rmSync(root, { recursive: true, force: true });
});
const dispatcher = () =>
  new Dispatcher(
    db,
    {
      dir: config,
      architect: { adapter: "agy", enabled: ["agy"] },
      executors: {},
    },
    new Architects(),
    sessions,
    recovery,
  );
function restart() {
  db.db.exec("DELETE FROM owner");
  db.db.close();
  db = new Store();
  return dispatcher();
}

const init = {
  protocolVersion: 1,
  agentCapabilities: {
    sessionCapabilities: { resume: {} },
    _meta: { antigravity: { systemPrompt: { append: true } } },
  },
};
function acp(session: string, onPrompt: string) {
  return [
    "#!" + process.execPath,
    'const fs=require("node:fs");',
    "const sessionId=" + JSON.stringify(session) + ";",
    'const log=e=>console.log(JSON.stringify({jsonrpc:"2.0",...e}));',
    'const update=u=>log({method:"session/update",params:{sessionId,update:u}});',
    'const chunk=text=>update({sessionUpdate:"agent_message_chunk",content:{type:"text",text}});',
    'require("node:readline").createInterface({input:process.stdin}).on("line",line=>{',
    "const {id,method,params}=JSON.parse(line);const result=result=>log({id,result});",
    'if(method==="initialize")return result(' + JSON.stringify(init) + ");",
    'if(method==="session/resume"&&params.sessionId===sessionId)return result({sessionId});',
    'if(method!=="session/prompt"||params.sessionId!==sessionId)process.exit(10);',
    onPrompt,
    'result({stopReason:"end_turn"});',
    "});",
  ].join("\n");
}

test("worker checks native steps after exit and withholds proof on effects, a staged decision or denial", async (t) => {
  const previous = process.env.HOME;
  const temp = mkdtempSync(join(root, "native-"));
  process.env.HOME = temp;
  t.after(() => {
    process.env.HOME = previous;
  });
  const dir = join(temp, ".gemini", "antigravity-cli", "conversations");
  mkdirSync(dir, { recursive: true });
  for (const scenario of [
    "empty",
    "late",
    "late-tool",
    "open",
    "tool",
    "staged",
    "declined",
    "access",
    "no-native",
    "prior-response",
    "unavailable",
  ]) {
    const session = uuid(),
      commandId = uuid(),
      path = join(workers, commandId);
    const file = join(dir, session + ".db");
    const data = new DatabaseSync(file);
    data.exec(
      "CREATE TABLE trajectory_meta(cascade_id TEXT); CREATE TABLE steps(idx INTEGER PRIMARY KEY,step_type INTEGER,status INTEGER)",
    );
    data.prepare("INSERT INTO trajectory_meta VALUES(?)").run(session);
    data.close();
    const error = scenario === "access" ? 401 : 503;
    const staged = path + ".delegate";
    const script = acp(
      session,
      [
        scenario.endsWith("tool")
          ? 'update({sessionUpdate:"tool_call",kind:"read",toolCallId:"t"});update({sessionUpdate:"tool_call_update",kind:"read",toolCallId:"t",status:"completed"});'
          : scenario === "open"
            ? 'update({sessionUpdate:"tool_call",kind:"read",toolCallId:"t"});'
            : "",
        scenario === "staged" || scenario === "declined"
          ? "fs.writeFileSync(" +
            JSON.stringify(
              staged + (scenario === "declined" ? ".declined" : ""),
            ) +
            ',"resume");'
          : "",
        "function terminal(){const db=new (require('node:sqlite').DatabaseSync)(" +
          JSON.stringify(file) +
          ");db.exec('INSERT INTO steps VALUES (0,14,3),(1," +
          (scenario === "prior-response"
            ? 15
            : scenario === "late-tool"
              ? 132
              : 101) +
          ",3),(2,17,3)');db.close();}",
        scenario.startsWith("late")
          ? 'process.stdin.on("end",terminal);'
          : scenario === "no-native"
            ? ""
            : "terminal();",
        scenario.startsWith("late")
          ? 'chunk("⚠ confidential");result({stopReason:"end_turn",usage:{outputTokens:' +
            (scenario === "late-tool" ? 1200 : 0) +
            "}});return;"
          : 'chunk("⚠ FAILURE (code ' + error + '): confidential");',
      ].join("\n"),
    );
    const spec = {
      adapter: "agy",
      session,
      commandId,
      prompt: "review",
      resume: true,
      timeoutMs: 5000,
      tool: { file: staged, categories: ["code"], jobId: uuid() },
    };
    await runWorker(path, spec, (s) => {
      const inv = architect(s);
      if (scenario === "unavailable")
        inv.failedBeforeWork = () => {
          throw Error("no store");
        };
      return { ...inv, bin: process.execPath, args: ["-e", script] };
    });
    const out: Outcome = JSON.parse(readFileSync(path + ".done", "utf8"));
    assert.equal(out.issue, "generation_failed", scenario);
    assert.equal(
      !!out.quotaCheckAt,
      !["open", "staged", "declined", "no-native"].includes(scenario),
      scenario,
    );
    assert.equal(
      out.beforeWork,
      ["empty", "late"].includes(scenario) ? true : undefined,
      scenario,
    );
    assert(!out.delegate && !out.exhausted && !out.unconfirmed);
    assert(!JSON.stringify(out).includes("confidential"));
    if (existsSync(path + ".work"))
      assert(!readFileSync(path + ".work", "utf8").includes("confidential"));
    if (scenario === "late-tool")
      assert.deepEqual(out.usage, { output_tokens: 1200 });
    assert.deepEqual(JSON.parse(readFileSync(path + ".inputs", "utf8")), {
      [commandId]: "interrupted",
    });
  }
});

function fixture(batch = false) {
  const cwd = join(root, uuid());
  mkdirSync(cwd);
  const s: Subject = {
    id: uuid(),
    adapter: "agy",
    title: "Review",
    session: uuid(),
    cwd,
    key: cwd,
    resume: true,
    turns: 2,
    generation: uuid(),
    through: 0,
  };
  db.create(s);
  const r = db.run(db.enqueue(s, "original request").runId);
  const child: Run = {
    id: uuid(),
    parent: r.id,
    subject: s.id,
    status: "failed",
    attempt: uuid(),
    category: "code",
    text: "one checkpoint " + "x".repeat(9000),
    issue: "output_limit",
    result: "incomplete",
  };
  r.generation = s.generation;
  r.architect = s.adapter;
  r.session = s.session;
  r.child = child.id;
  r.status = "delegated";
  if (batch) {
    r.group = { jobs: [child.id], pending: [] };
    child.member = { name: "one", after: [], resources: [] };
  }
  db.put("runs", r);
  record(db, child, {
    kind: "job",
    operation: child.id,
    origin: "daemon",
    source: "job:" + child.id,
    outcome: "queued",
    text: child.text,
  });
  child.interruption = recovery.interruption(child, {
    error: "output limit",
    workspace: cwd,
    resumable: false,
    report: "partial",
  });
  sessions.finish(db, child, "failed", "output limit");
  recovery.collect(db, child);
  const parent = () => db.run(r.id);
  function fail(delta: Partial<Outcome> = {}, receipt = "interrupted") {
    const active = parent();
    const attempt = uuid();
    const prepared = sessions.prepare(
      db,
      db.subject(s.id),
      active,
      attempt,
      2000,
    );
    assert.match(prepared.prompt, /one small checkpoint/);
    assert.match(prepared.prompt, /read_work for job/);
    assert(!prepared.prompt.includes("x".repeat(3000)));
    active.status = "running";
    active.attempt = attempt;
    db.put("runs", active);
    db.put("attempts", {
      id: attempt,
      run: r.id,
      generation: s.generation,
      started: Date.now(),
      nativeSession: s.session,
      packet: prepared.packet,
    });
    const out: Outcome = {
      commandIds: [attempt],
      result: "",
      issue: "generation_failed",
      error: "Generation interrupted",
      nativeSession: s.session,
      beforeWork: true,
      ...delta,
    };
    writeFileSync(
      base(active) + ".inputs",
      JSON.stringify({ [attempt]: receipt }),
    );
    writeFileSync(base(active) + ".done", JSON.stringify(out));
    return active;
  }
  return { s, parent, child, fail };
}

test("one automatic review survives restart and delivers only the original child evidence", async () => {
  const { s, parent, child, fail } = fixture();
  const first = fail();
  let d = dispatcher();
  d.observe(first);
  const queued = parent();
  assert.equal(queued.status, "queued");
  assert.equal(queued.reviewRetry?.attempt, first.attempt);
  assert.equal(queued.child, child.id);
  assert.equal(queued.recoveries, 1);
  const deadline = queued.reviewRetry!.after;
  d.observe(first);
  d = restart();
  assert.equal(parent().reviewRetry?.after, deadline);
  assert.equal(
    history(db, s.id).filter(
      (row) => row.source === first.attempt + ":review-interrupted",
    ).length,
    1,
  );
  const log = join(root, uuid());
  writeFileSync(
    join(root, "agy"),
    acp(
      s.session,
      "fs.appendFileSync(" +
        JSON.stringify(log) +
        ',JSON.stringify(params.prompt)+"\\n");chunk("review complete");',
    ),
    { mode: 0o700 },
  );
  d.start(parent(), db.subject(s.id));
  assert.equal(parent().status, "queued");
  assert(!existsSync(log));
  const due = parent();
  due.reviewRetry!.after = Date.now() - 1;
  db.put("runs", due);
  d.start(parent(), db.subject(s.id));
  const next = parent();
  assert.equal(next.reviewRetry?.used, true);
  assert.notEqual(next.attempt, first.attempt);
  for (let i = 0; i < 2000 && !existsSync(base(next) + ".done"); i++)
    await delay(10);
  assert(existsSync(base(next) + ".done"));
  d.observe(next);
  assert.equal(parent().status, "completed", parent().result);
  assert.equal(parent().reviewRetry, undefined);
  assert.equal(parent().child, child.id);
  const calls = readFileSync(log, "utf8").trim().split("\n");
  assert.equal(calls.length, 1);
  assert.match(calls[0], /read_work for job/);
  assert(!calls[0].includes("original request"));
  assert.equal(
    db.all<Run>("runs").filter((row) => row.parent === first.id).length,
    1,
  );
  assert.equal(db.subject(s.id).session, s.session);
});

test("the second failed review pauses with the child, held input and batch cursor intact", () => {
  const { s, parent, child, fail } = fixture(true);
  const d = dispatcher();
  d.observe(fail());
  const queued = parent();
  const held = d.action("/v1/subjects/" + s.id + "/send", {
    text: "follow-up",
    mode: "queue",
    expectedRun: queued.id,
    expectedAttempt: queued.attempt,
  });
  assert.equal(db.get<NativeInput>("inputs", held.inputId!).status, "held");
  const other: Run = {
    ...child,
    id: uuid(),
    attempt: uuid(),
    member: { name: "sibling", after: [], resources: [] },
  };
  const current = parent();
  current.group!.jobs.push(other.id);
  db.put("runs", current);
  db.put("runs", other);
  recovery.collect(db, other);
  recovery.collect(db, other);
  d.observe(fail());
  const stopped = parent();
  assert(queued.reviewRetry);
  assert.equal(stopped.status, "waiting");
  assert.equal(stopped.review, queued.review);
  assert.equal(stopped.group?.reviewing, child.id);
  assert.deepEqual(stopped.group?.pending, [other.id]);
  assert.match(stopped.question!, /review interrupted/);
  assert.equal(db.get<NativeInput>("inputs", held.inputId!).status, "held");
  assert.equal(
    d.action("/v1/runs/" + stopped.id + "/answer", {
      questionId: stopped.questionId,
      text: "continue review",
    }).runId,
    stopped.id,
  );
  const ready = parent();
  assert.equal(ready.review, queued.review);
  const packet = sessions.prepare(db, db.subject(s.id), ready, uuid(), 3000);
  assert.match(packet.prompt, /continue review/);
  assert.match(packet.prompt, /Review only job/);
});

test("queued review can be cancelled or paused on changed files, without replaying the job", () => {
  for (const mode of ["edit", "cancel", "session", "stale", "malformed"]) {
    const { s, parent, child, fail } = fixture();
    const d = dispatcher();
    d.observe(fail());
    const queued = parent();
    assert(queued.reviewRetry);
    if (mode === "cancel") {
      d.action("/v1/runs/" + queued.id + "/cancel", {});
      assert.equal(parent().status, "cancelled");
      assert.equal(parent().reviewRetry, undefined);
    } else {
      queued.reviewRetry.after = 1;
      if (mode === "stale") queued.reviewRetry.attempt = uuid();
      if (mode === "malformed") queued.reviewRetry.after = -1;
      db.put("runs", queued);
      if (mode === "edit")
        writeFileSync(join(s.cwd, "edited"), "new user work");
      if (mode === "session")
        db.put("subjects", { ...db.subject(s.id), session: uuid() });
      d.start(parent(), db.subject(s.id));
      assert.equal(parent().status, "waiting");
      assert.match(parent().question!, /changed|could not be verified/);
    }
    assert.equal(parent().attempt, queued.attempt);
    assert.equal(db.run(child.id).status, "failed");
  }
});

test("a review with uncertain delivery stays uncertain and incomplete or conflicting evidence cannot authorize retry", () => {
  for (const delta of [
    { beforeWork: undefined },
    { issue: "output_limit" as const },
    { commandIds: ["other"] },
    { commandIds: ["one", "two"] },
    { result: "partial reply" },
    { evidenceBytes: 23 },
    { question: "another question" },
    { replies: [{ commandIds: ["other"], text: "a reply" }] },
    { delegate: { category: "code", task: "proposed only" } },
    { unconfirmed: true },
  ]) {
    const { parent, fail } = fixture();
    const run = fail(delta);
    dispatcher().observe(run);
    const actual = parent();
    assert.equal(actual.reviewRetry, undefined);
    assert.equal(
      actual.status,
      delta.unconfirmed ? "uncertain" : "waiting",
      JSON.stringify(delta),
    );
  }
  const { parent, fail } = fixture();
  const run = fail({}, "unknown");
  dispatcher().observe(run);
  assert.equal(parent().status, "uncertain");
  assert.equal(parent().reviewRetry, undefined);
});
