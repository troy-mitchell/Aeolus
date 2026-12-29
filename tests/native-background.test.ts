import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  existsSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import type { Update } from "../src/contracts/architect.ts";
import { architect } from "../src/modules/architects/index.ts";
import { setup } from "./fixture.ts";
import { runWorker } from "../src/control/worker.ts";

async function peer(t: TestContext, config?: object) {
  const f = await setup({ timeoutMs: 60000, ...config });
  t.after(async () => {
    try {
      const active = (await f.api()).runs.filter(
        (r: any) => r.status === "running",
      );
      for (const r of active) await f.api("runs/" + r.id + "/cancel", {});
      if (active.length)
        await f.until((s) => s.runs.every((r: any) => r.status !== "running"));
    } finally {
      await f.close();
    }
  });
  writeFileSync(
    f.dir + "/claude",
    readFileSync("tests/fixtures/background.cjs"),
    { mode: 0o700 },
  );
  const frames = () =>
    readFileSync(f.cwd + "/frames", "utf8")
      .trim()
      .split("\n")
      .map((x) => JSON.parse(x));
  return { ...f, frames };
}

async function background(t: TestContext, executor?: object) {
  const f = await peer(t, executor && { executors: { check: executor } });
  if (executor) {
    symlinkSync(resolve("tests/fixtures/submit.ts"), f.dir + "/submit.ts");
    writeFileSync(
      f.dir + "/config/delegation.yaml",
      "assignments:\n  code: {scope: Inspect changes, executor: check}\n",
    );
  }
  const { runId, subjectId } = await f.follow("watch");
  const first = (
    await f.until(
      (s) => s.runs[0]?.activity?.subagents?.items?.[1]?.tokens === 30,
    )
  ).runs[0];
  const base = f.dir + "/state/workers/" + first.attempt;
  function open() {
    assert(!existsSync(base + ".closed"));
    assert(!existsSync(base + ".done"));
    assert(existsSync(base + ".sock"));
  }
  const send = (text: string, mode?: string) =>
    f.api("subjects/" + subjectId + "/send", {
      text,
      mode,
      expectedRun: runId,
      expectedAttempt: first.attempt,
    });
  assert.equal(first.status, "running");
  assert.equal(first.canInterrupt, true);
  assert.deepEqual(JSON.parse(readFileSync(base + ".inputs", "utf8")), {
    [first.attempt]: "completed",
  });
  open();
  return { ...f, first, base, open, send };
}

test("interim replies leave native helpers live across restart, append and a second wave", async (t) => {
  const f = await background(t);
  // Follow every snapshot. A shown reply stays, and one notice is enough.
  let shown: string[] = [];
  const conversation = (s: any) => {
    const rows = s.entries.filter((e: any) => e.run === f.first.id);
    const texts = rows.map((e: any) => e.text);
    assert.deepEqual(
      shown.filter((text) => !texts.includes(text)),
      [],
    );
    shown = texts;
    assert.deepEqual(
      rows.map((e: any) => e.at),
      rows.map((e: any) => e.at).toSorted((a: number, b: number) => a - b),
    );
    assert(s.inbox.filter((i: any) => i.kind === "unread").length < 2);
    return texts;
  };
  const until = (check: (s: any) => boolean) =>
    f.until((s) => {
      conversation(s);
      return check(s);
    });
  await until((s) => conversation(s).at(-1) === "First check finished");
  await f.restart();
  f.open();
  const next = await f.send("next");
  const partial = await until(
    (s) =>
      s.runs[0]?.activity?.subagents?.items?.[2]?.tokens === 50 &&
      conversation(s).at(-1) === "Checking the last item",
  );
  assert.equal(partial.inputs[0].status, "completed");
  assert.equal(partial.runs[0].attempt, f.first.attempt);
  f.open();
  const finish = await f.send("finish");
  const final = await until((s) => s.runs[0]?.status === "completed");
  assert.equal(final.runs[0].result, "Verified all three");
  assert.deepEqual(
    final.runs[0].activity.subagents.items.map((x: any) => x.status),
    ["completed", "completed", "completed"],
  );
  assert.deepEqual(
    f.frames().map((x) => x.id),
    [f.first.attempt, next.inputId, finish.inputId],
  );
  assert.equal(new Set(f.frames().map((x) => x.session_id)).size, 1);
  assert(!existsSync(f.base + ".sock"));
  assert(existsSync(f.base + ".closed"));
  const done = JSON.parse(readFileSync(f.base + ".done", "utf8"));
  assert.deepEqual(
    done.replies.map((x: any) => x.commandIds),
    [[f.first.attempt], [], [next.inputId], [], [finish.inputId]],
  );
  assert.equal(done.commandIds, undefined);
  // Every user command has a reply and many helpers returned results of
  // their own. The run still has one notice, for its final report.
  assert.deepEqual(
    final.inbox.filter((i: any) => i.kind === "unread").map((i: any) => i.text),
    [done.result],
  );
  const texts = done.replies.map((v: any) => v.text);
  assert.deepEqual(conversation(final), [
    "watch",
    ...texts.slice(0, 2),
    "next",
    ...texts.slice(2, 4),
    "finish",
    texts[4],
    done.result,
  ]);
  const db = new DatabaseSync(f.dir + "/state/state.sqlite", {
    readOnly: true,
  });
  try {
    const rows = db
      .prepare(
        "SELECT body->>'$.text' AS text FROM work WHERE body->>'$.kind' = 'report' ORDER BY position",
      )
      .all();
    assert.deepEqual(
      rows.map((x) => x.text),
      [...done.replies.map((x: any) => x.text), done.result],
    );
  } finally {
    db.close();
  }
});

test("a late task return preserves the follow-up question and its answer address across restart", async (t) => {
  const f = await background(t);
  const command = await f.send("choose");
  const state = await f.until((s) => s.runs[0].status !== "running");
  assert.equal(state.runs[0].status, "waiting");
  assert.equal(state.inputs.find((i: any) => i.id === command.inputId).status, "completed");
  const question = state.inbox.find((i: any) => i.kind === "question");
  assert.equal(question.text, "Choose");
  assert.deepEqual(question.form.choices, ["A", "B"]);
  assert(!state.inbox.some((i: any) => i.text === "Last check returned"));
  assert(state.entries.some((e: any) => e.text === "Last check returned"));
  await f.restart();
  const resumed = await f.api();
  assert.deepEqual(resumed.inbox.find((i: any) => i.id === question.id), question);
  assert.equal(f.frames().length, 2);
});

test("an interrupt followed by a corrected MCP proposal and a late task return launches one job", async (t) => {
  const f = await background(t, {
    command: process.execPath,
    args: [
      "-e",
      `process.stdin.resume();
       process.stdin.on('end', () => {
         require('node:fs').appendFileSync('launches', '1');
         console.log('Checked');
       });`,
    ],
  });
  const command = await f.send("assign after correction", "interrupt");
  const state = await f.until((s) =>
    ["completed", "failed", "uncertain", "waiting"].includes(s.runs[0].status),
  );
  assert.equal(state.runs[0].status, "completed");
  assert.equal(state.runs[0].result, "Verified the revised scope");
  assert.equal(
    state.inputs.find((i: any) => i.id === command.inputId).status,
    "completed",
  );
  assert.equal(readFileSync(f.cwd + "/launches", "utf8"), "1");
  const turns = f.frames().filter((x) => x.id);
  assert.equal(turns.length, 3);
  assert.equal(turns[1].id, command.inputId);
  assert(turns[0].session_id);
  assert(turns[2].args.includes("--resume"));
  assert.equal(new Set(turns.map((x) => x.session_id)).size, 1);
  await f.restart();
  assert.equal((await f.api()).runs[0].status, "completed");
  assert.equal(f.frames().filter((x) => x.id).length, 3);
  assert.equal(readFileSync(f.cwd + "/launches", "utf8"), "1");
});

test("interrupt targets native children after a user reply without revoking its completed receipt", async (t) => {
  const f = await background(t);
  const correction = await f.send("change scope", "interrupt");
  const final = await f.until((s) => s.runs[0]?.status === "completed");
  assert.equal(final.runs[0].result, "Answer to change scope");
  assert.equal(final.runs[0].activity.subagents.items[1].status, "stopped");
  assert.equal(final.inputs[0].status, "completed");
  assert.deepEqual(
    f.frames().map((x) => x.interrupt ?? x.id),
    [f.first.attempt, "interrupt:" + correction.inputId, correction.inputId],
  );
  assert.deepEqual(JSON.parse(readFileSync(f.base + ".inputs", "utf8")), {
    [f.first.attempt]: "completed",
    [correction.inputId]: "completed",
  });
});

test("cancellation after a partial native review rejects held work without starting another turn", async (t) => {
  const f = await background(t);
  await f.send("later", "queue");
  await f.api("runs/" + f.first.id + "/cancel", {});
  const final = await f.until((s) => s.runs[0]?.status === "cancelled");
  assert.equal(final.inputs[0].status, "rejected");
  assert.equal(f.frames().length, 1);
  assert.equal(final.runs.length, 1);
  assert(!existsSync(f.base + ".sock"));
});

for (const mode of [
  "stopped",
  "failed",
  "lost",
  "crash",
  "repeated",
  "reported",
  "unconfirmed",
]) {
  test("native review after client exit: " + mode, async (t) => {
    const f = await peer(t);
    const { runId } = await f.follow("exit " + mode);
    const snap = await f.until((s) =>
      ["completed", "failed", "waiting", "uncertain"].includes(
        s.runs[0]?.status,
      ),
    );
    const run = snap.runs[0];
    const calls = f.frames();
    assert.equal(snap.runs.length, 1);
    assert.equal(run.id, runId);
    assert.equal(calls[0].text, "exit " + mode);
    if (mode === "unconfirmed" || mode === "reported") {
      assert.equal(calls.length, 1);
      assert.equal(run.status, mode === "reported" ? "completed" : "uncertain");
      if (mode === "reported")
        assert.equal(run.result, "Observed and reconciled");
      return;
    }
    assert.equal(calls.length, 2, run.result);
    assert.equal(calls[0].session_id, calls[1].session_id);
    assert(calls[1].args.includes("--resume"));
    assert.match(
      calls[1].text,
      /Native background work ended before final review/,
    );
    assert.match(calls[1].text, /SendMessage/);
    assert.doesNotMatch(
      calls[1].text,
      /exit (stopped|failed|lost|crash|repeated)/,
    );
    assert.equal(
      snap.events.filter((e: any) => e.topic === "run.native_review").length,
      1,
    );
    if (mode === "repeated") {
      assert.equal(run.status, "waiting");
      assert.match(run.question, /needs verification/);
      await f.restart();
      assert.equal((await f.api()).runs[0].status, "waiting");
      assert.equal(f.frames().length, 2);
    } else {
      assert.equal(run.status, "completed");
      assert.equal(run.result, "Verified the remaining work");
      assert.equal(
        snap.entries.filter(
          (e: any) =>
            e.text === "One check still running" && e.subject === run.subject,
        ).length,
        1,
      );
    }
  });
}

test("a rejected native verification cannot silently start a new session", async (t) => {
  const f = await peer(t);
  await f.follow("exit reject-resume");
  const s = await f.until((s) => s.runs[0]?.status === "failed");
  assert.equal(f.frames().length, 2);
  assert.equal(f.frames()[0].session_id, f.frames()[1].session_id);
  assert(!s.events.some((x: any) => x.topic === "session.replaced"));
});

test("restart and cancellation during native verification do not launch it twice", async (t) => {
  const f = await peer(t);
  const { runId } = await f.follow("exit hold");
  const state = await f.until(
    (s) => s.runs[0]?.activity?.current && f.frames().length === 2,
  );
  await f.restart();
  assert.equal((await f.api()).runs[0].attempt, state.runs[0].attempt);
  await f.api("runs/" + runId + "/cancel", {});
  await f.until((s) => s.runs[0].status === "cancelled");
  assert.equal(f.frames().length, 2);
});

test("no clock stops a live helper and EOF without a final review never settles its interim reply", async (t) => {
  const dir = mkdtempSync("/tmp/aeolus-bg-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base = dir + "/check";
  const session = crypto.randomUUID(),
    commandId = crypto.randomUUID();
  const spec = {
    session,
    commandId,
    adapter: "claude",
    prompt: "verify",
    resume: false,
    timeoutMs: 10000,
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const worker = runWorker(base, spec, (s) => {
    const client = architect(s);
    return {
      ...client,
      bin: process.execPath,
      args: [
        "-e",
        `
      const fs=require("node:fs");
      const send=v=>console.log(JSON.stringify(v));
      const task={type:"system",task_type:"local_agent",task_id:"task",tool_use_id:"call",run_id:"run"};
      process.stdin.once("data",b=>{
        const {uuid}=JSON.parse(b);
        const state=state=>send({type:"command_lifecycle",command_uuid:uuid,state});
        state("started");
        send({type:"assistant",message:{content:[{type:"tool_use",id:"call",name:"Agent"}]}});
        send({...task,subtype:"task_started",is_backgrounded:true});
        send({type:"user",message:{content:[{type:"tool_result",tool_use_id:"call"}]},tool_use_result:{agentId:"task",status:"async_launched"}});
        send({type:"result",user_message_uuids:[uuid],result:"Still working"});
        state("completed");
        send({type:"barrier",active:true});
        send({...task,subtype:"task_notification",status:"stopped"});
        send({type:"barrier",active:false});
      })`,
      ],
      read(line: string) {
        const row = JSON.parse(line);
        if (row.type === "barrier") {
          if (row.active) t.mock.timers.tick(24 * 3600000);
          else t.mock.timers.tick(14999);
          assert(!existsSync(base + ".closed"));
          if (!row.active) t.mock.timers.tick(1);
          return;
        }
        return client.read!(line);
      },
    };
  });
  await worker;
  const out = JSON.parse(readFileSync(base + ".done", "utf8"));
  assert.equal(out.nativeReview, true);
  assert.match(out.error, /without a final architect review/);
  assert(Number.isSafeInteger(out.replies[0].at));
  assert.deepEqual(out.replies, [
    { text: "Still working", commandIds: [commandId], at: out.replies[0].at },
  ]);
  // The preview names the same reply, so settlement can recognize it.
  const interim = JSON.parse(readFileSync(base + ".interim", "utf8"));
  assert.deepEqual(interim, {
    attempt: commandId,
    id: commandId + ":0",
    truncated: false,
    ...out.replies[0],
  });
});

function stream(t: TestContext) {
  const session = crypto.randomUUID();
  const client = architect({
    adapter: "claude",
    session,
    prompt: "test",
    resume: true,
    commandId: "parent",
  });
  t.after(() => client.dispose?.());
  const events: Update[] = [];
  const frames: any[] = [];
  client.bind!(
    (line) => frames.push(JSON.parse(line)),
    (update) => events.push(update),
  );
  const feed = (row: object) =>
    client.read!(JSON.stringify({ session_id: session, ...row }));
  const tool = (name: string, id: string) =>
    feed({
      type: "assistant",
      message: {
        content: [
          { type: "tool_use", name, id, input: { run_in_background: true } },
        ],
      },
    });
  const task = {
    type: "system",
    task_type: "local_agent",
    task_id: "child",
    tool_use_id: "launch",
    run_id: "run",
  };
  const start = { ...task, subtype: "task_started", is_backgrounded: true };
  const end = { ...task, subtype: "task_notification", status: "completed" };
  const result = (id: string, fields: object) =>
    feed({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: id }] },
      tool_use_result: fields,
    });
  const transitions = () =>
    events.flatMap((x) => (x.type === "background" ? [x.active] : []));
  return {
    client,
    feed,
    tool,
    events,
    frames,
    start,
    end,
    result,
    transitions,
  };
}

test("losing native handles cannot emit a return even when a concurrent child finishes", (t) => {
  const { feed, tool, start, end, transitions } = stream(t);
  tool("Agent", "launch");
  feed(start);
  for (let i = 0; i <= 1024; i++) {
    const id = "shell-" + i;
    tool("Bash", id);
    feed({
      ...start,
      task_type: "local_bash",
      task_id: "task-" + i,
      run_id: "run-" + i,
      tool_use_id: id,
    });
  }
  feed(end);
  feed({
    ...end,
    task_type: "local_bash",
    task_id: "task-0",
    run_id: "run-0",
    tool_use_id: "shell-0",
  });
  assert.deepEqual(transitions(), [true, "unknown"]);
});

test("a lost background lifecycle fences later returns, settlement and automatic replay", async (t) => {
  const dir = mkdtempSync("/tmp/aeolus-bg-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base = dir + "/check",
    id = crypto.randomUUID();
  const events: Update[] = [
    { type: "receipt", id, state: "started" },
    { type: "background", active: true },
    { type: "background", active: "unknown" },
    { type: "background", active: false },
    { type: "receipt", id, state: "completed" },
    { type: "reply", commandIds: [id], outcome: { result: "Tentative" } },
  ];
  await runWorker(
    base,
    {
      adapter: "claude",
      commandId: id,
      session: crypto.randomUUID(),
      prompt: "verify",
      resume: false,
      timeoutMs: 10000,
    },
    (s) => ({
      ...architect(s),
      bin: process.execPath,
      args: [
        "-e",
        "process.stdin.once('data',()=>console.log(process.argv[1]))",
        events.map((e) => JSON.stringify(e)).join("\n"),
      ],
      read: (line: string) => JSON.parse(line),
    }),
  );
  const out = JSON.parse(readFileSync(base + ".done", "utf8"));
  assert.equal(out.unconfirmed, true);
  assert.equal(out.issue, "delivery_unknown");
  assert(!out.nativeReview);
  assert(!existsSync(base + ".stoppable"));
  assert(existsSync(base + ".closed"));
});

test("a question as the first reply during native work fills the main preview fields", async (t) => {
  const dir = mkdtempSync("/tmp/aeolus-bg-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base = dir + "/check",
    id = crypto.randomUUID();
  const events: Update[] = [
    { type: "receipt", id, state: "started" },
    { type: "background", active: true },
    {
      type: "reply",
      commandIds: [id],
      outcome: {
        result: "Start now?",
        question: "Start now?",
        form: { choices: ["Yes", "No"] },
      },
    },
    { type: "receipt", id, state: "completed" },
  ];
  await runWorker(
    base,
    {
      adapter: "claude",
      commandId: id,
      session: crypto.randomUUID(),
      prompt: "start",
      resume: false,
      timeoutMs: 10000,
    },
    (s) => ({
      ...architect(s),
      bin: process.execPath,
      args: [
        "-e",
        "process.stdin.once('data',()=>{console.log(process.argv[1]);process.stdin.destroy()})",
        events.map((e) => JSON.stringify(e)).join("\n"),
      ],
      read: (line: string) => JSON.parse(line),
    }),
  );
  const interim = JSON.parse(readFileSync(base + ".interim", "utf8"));
  const question = {
    id: id + ":0",
    at: interim.at,
    commandIds: [id],
    text: "Start now?\n\n1. Yes\n2. No",
    truncated: false,
  };
  assert.deepEqual(interim, {
    attempt: id,
    ...question,
    question: { ...question, prompt: "Start now?" },
  });
  const done = JSON.parse(readFileSync(base + ".done", "utf8"));
  assert.equal(done.question, "Start now?");
  assert.equal(done.error, undefined);
  assert.equal(done.questionIndex, undefined);
});

test("the last background return cannot drain a foreground tool already in flight", async (t) => {
  const dir = mkdtempSync("/tmp/aeolus-drain-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base = dir + "/worker",
    id = crypto.randomUUID();
  const tool = (outcome: "started" | "succeeded"): Update => ({
    type: "observation",
    event: {
      kind: "tool",
      operation: "build",
      source: "tool:build:" + outcome,
      text: "Build",
      outcome,
    },
  });
  const events: Update[] = [
    { type: "receipt", id, state: "started" },
    { type: "background", active: true },
    { type: "receipt", id, state: "completed" },
    { type: "reply", commandIds: [id], outcome: { result: "Reviewing" } },
    tool("started"),
    { type: "background", active: false },
    tool("succeeded"),
    { type: "reply", commandIds: [], outcome: { result: "Reviewed" } },
  ];
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let closedDuringTool: boolean | undefined;
  await runWorker(
    base,
    {
      adapter: "claude",
      session: crypto.randomUUID(),
      commandId: id,
      resume: false,
      prompt: "review",
    },
    (s) => ({
      ...architect(s),
      bin: process.execPath,
      args: [
        "-e",
        "process.stdin.once('data',()=>console.log(process.argv[1]))",
        events.map((e) => JSON.stringify(e)).join("\n"),
      ],
      read(line: string) {
        const update = JSON.parse(line);
        if (update.event?.outcome === "succeeded") {
          t.mock.timers.tick(16000);
          closedDuringTool = existsSync(base + ".closed");
        }
        return update;
      },
    }),
  );
  assert.equal(closedDuringTool, false);
  assert.equal(JSON.parse(readFileSync(base + ".closed", "utf8")), id);
  assert.equal(
    JSON.parse(readFileSync(base + ".done", "utf8")).result,
    "Reviewed",
  );
});

test("only matched native background launches can hold input, with stale revival events fenced", (t) => {
  const { feed, tool, start, end, result, transitions } = stream(t);
  feed({
    ...end,
    reason: "unfinished_at_resume",
    status: "stopped",
    task_id: "other",
  });
  feed(start);
  tool("Agent", "launch");
  for (const extra of [
    { session_id: "other" },
    { parent_tool_use_id: "outer" },
    { task_type: "local_bash" },
    { is_backgrounded: false },
  ])
    feed({ ...start, ...extra });
  assert.deepEqual(transitions(), []);
  result("launch", { status: "async_launched", agentId: "child" });
  feed(start);
  for (const extra of [
    { session_id: "other" },
    { parent_tool_use_id: "outer" },
    { task_type: "local_bash" },
    { run_id: "wrong" },
    { tool_use_id: "unknown" },
    { status: "running" },
  ])
    feed({ ...end, ...extra });
  assert.deepEqual(transitions(), [true]);
  feed(end);
  feed(start);
  feed(end);
  tool("SendMessage", "revive");
  result("revive", { success: true, resumedAgentId: "child" });
  feed(end);
  feed({ ...end, tool_use_id: undefined });
  feed({ ...start, tool_use_id: "revive", run_id: "two" });
  feed(end);
  assert.deepEqual(transitions(), [true, false, true]);
  feed({ ...end, tool_use_id: "revive", run_id: "two" });
  assert.deepEqual(transitions(), [true, false, true, false]);
});

for (const mode of [
  "accepted",
  "rejected",
  "foreign",
  "unrelated",
  "user",
  "timeout",
])
  test(
    "interrupt while reviewing an unaddressed native result: " + mode,
    (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const { client, feed, tool, start, end, events, frames } = stream(t);
      tool("Agent", "launch");
      feed(start);
      feed(end);
      client.interrupt!("correct", "Only once");
      const request = frames[0];
      assert.equal(request.request.subtype, "interrupt");
      const ack = {
        type: "control_response",
        response: {
          request_id: request.request_id,
          subtype: mode === "rejected" ? "error" : "success",
        },
      };
      feed({ ...ack, session_id: "foreign" });
      assert.equal(frames.length, 1);
      if (mode === "timeout") t.mock.timers.tick(15001);
      feed(ack);
      feed(ack);
      const accepted = !["timeout", "rejected"].includes(mode);
      assert.equal(frames.length, accepted ? 2 : 1);
      if (accepted) assert.equal(frames[1].uuid, "correct");
      else
        assert(
          events.some(
            (x) =>
              x.type === "receipt" &&
              x.id === "correct" &&
              x.state === "rejected",
          ),
        );
      const abort = {
        type: "result",
        origin: {
          kind: "task-notification",
          runId: mode === "foreign" ? "other" : "run",
        },
        is_error: true,
        terminal_reason:
          mode === "unrelated" ? "api_error" : "aborted_streaming",
        ...(mode === "user" ? { user_message_uuids: ["other"] } : {}),
      };
      const answer = feed(abort);
      if (mode === "accepted") assert.equal(answer, undefined);
      else assert(answer?.type === "reply" && answer.outcome.error);
    },
  );
for (const shellFirst of [true, false]) {
  test(
    "native shell and subagent share input until both return, shell first = " +
      shellFirst,
    (t) => {
      const { client, feed, tool, start, end, result, frames, transitions } =
        stream(t);
      const shell = {
        ...start,
        task_type: "local_bash",
        task_id: "command",
        tool_use_id: "shell",
        run_id: "run-shell",
      };
      tool("Bash", "shell");
      feed(shell);
      result("shell", { backgroundTaskId: "command" });
      tool("Agent", "launch");
      feed(start);
      const returned = {
        ...shell,
        subtype: "task_notification",
        status: "completed",
      };
      feed(shellFirst ? returned : end);
      feed({ ...returned, run_id: "foreign" });
      assert.deepEqual(transitions(), [true]);
      client.interrupt!("change", "make one change");
      assert.equal(frames[0]?.request_id, "interrupt:change");
      feed({
        type: "control_response",
        response: { request_id: "interrupt:change", subtype: "success" },
      });
      assert.equal(frames[1]?.uuid, "change");
      feed(shellFirst ? end : returned);
      feed(returned);
      assert.deepEqual(transitions(), [true, false]);
      assert.equal(frames.length, 2);
    },
  );
}

test("two readers can acknowledge a live reply before a restart without hiding the next reply", async (t) => {
  const f = await peer(t);
  const { runId, subjectId } = await f.follow("shell");
  const live = await f.until((s) => s.runs[0]?.interimReply);
  const { readId } = live.runs[0].interimReply;
  assert(readId);
  assert(!("text" in live.runs[0].interimReply));
  const { text, at } = live.entries.find((e: any) => e.id === readId);
  assert.equal(text, "Waiting on a command");
  assert.deepEqual(
    live.inbox.map((i: any) => [i.id, i.source]),
    [[readId, runId]],
  );
  const path = "inbox/" + readId + "/read";
  const [a, b] = await Promise.all([f.api(path, {}), f.api(path, {})]);
  assert.equal(a.itemId, readId);
  assert.deepEqual(a, b);
  await f.restart();
  const after = await f.api();
  assert.equal(after.runs[0].interimReply.read, true);
  assert(!("previewReads" in after.runs[0]));
  assert.equal(after.runs[0].status, "running");
  assert(!after.inbox.length);
  assert.equal(after.entries.filter((e: any) => e.id === readId).length, 1);
  await f.api("subjects/" + subjectId + "/send", {
    text: "correction",
    mode: "interrupt",
    expectedRun: runId,
    expectedAttempt: live.runs[0].attempt,
  });
  const settled = await f.until((s) => s.runs[0]?.status === "completed");
  assert.deepEqual(
    settled.entries
      .filter((e: any) => e.text === text)
      .map((e: any) => [e.id, e.at]),
    [[readId, at]],
  );
  assert.deepEqual(settled.inbox.map((i: any) => i.text), ["Answer to correction"]);
  assert.deepEqual(await f.api(path, {}), a);
  assert.equal((await f.api()).inbox.length, 1);
});

test("a background command keeps input open across restart, posts its public answer and accepts one correction", async (t) => {
  const f = await peer(t);
  const { runId, subjectId } = await f.follow("shell");
  // The daemon stores activity at most once a second, so the count can
  // follow the reply.
  const before = await f.until(
    (s) =>
      s.entries.some((e: any) => e.text === "Waiting on a command") &&
      s.runs[0].activity?.backgroundCommands === 1,
  );
  const run = before.runs[0];
  assert.equal(run.canInterrupt, true);
  assert(!run.inputClosed);
  assert.equal(run.status, "running");
  assert.equal(run.result, undefined);
  assert.equal(run.interimReply.text, undefined);
  assert.deepEqual(
    before.inbox.map((i: any) => i.text),
    ["Waiting on a command"],
  );
  await f.restart();
  const resumed = await f.until(
    (s) => s.runs[0]?.interimReply?.id === run.interimReply.id,
  );
  assert.equal(resumed.runs[0].attempt, run.attempt);
  const { inputId } = await f.api("subjects/" + subjectId + "/send", {
    mode: "interrupt",
    expectedRun: runId,
    expectedAttempt: run.attempt,
    text: "new scope",
  });
  const final = await f.until((s) => s.runs[0]?.status === "completed");
  assert.equal(final.runs[0].result, "Answer to new scope");
  assert.equal(final.runs[0].interruptTimeline.segments[0].id, inputId);
  assert.equal(final.runs[0].interruptTimeline.segments[0].superseded, true);
  assert.equal(final.runs[0].interimReply, undefined);
  assert.equal(
    final.entries.filter(
      (e: any) => e.subject === subjectId && e.text === "Waiting on a command",
    ).length,
    1,
  );
  assert.deepEqual(
    f.frames().map((row) => row.interrupt ?? row.id),
    [run.attempt, "interrupt:" + inputId, inputId],
  );
});

test("a decision awaiting exit never offers a stop after EOF", async (t) => {
  const f = await peer(t);
  const { runId, subjectId } = await f.follow("drain question");
  const state = await f.until((s) => s.runs[0]?.inputClosed);
  const run = state.runs[0];
  assert(!run.canStopAndSend);
  const path = "subjects/" + subjectId + "/send";
  const body = {
    expectedRun: runId,
    expectedAttempt: run.attempt,
    text: "hold",
  };
  await assert.rejects(
    f.api(path, { ...body, mode: "stopAndSend" }),
    /unavailable/,
  );
  assert.equal(
    (await f.api(path, { ...body, mode: "queue" })).delivery,
    "held",
  );
  await f.api("runs/" + runId + "/cancel", {});
  const end = await f.until((s) => s.runs[0].status === "cancelled");
  assert.equal(end.inputs[0].status, "rejected");
  assert(!end.entries.some((e: any) => e.text.includes('"question"')));
});

test("the worker vetoes a previously authorized stop after a new decision", async (t) => {
  const dir = mkdtempSync("/tmp/aeolus-stop-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base = dir + "/check";
  const load = (ext: string) => JSON.parse(readFileSync(base + ext, "utf8"));
  const spec = {
    session: crypto.randomUUID(),
    commandId: crypto.randomUUID(),
    adapter: "claude",
    prompt: "test",
    resume: false,
  };
  t.mock.timers.enable({ apis: ["setInterval"] });
  const kill = t.mock.method(process, "kill");
  await runWorker(base, spec, (s) => {
    const client = architect(s);
    return {
      ...client,
      bin: process.execPath,
      args: [
        "-e",
        `
        process.stdin.once("data", b => {
          const {uuid} = JSON.parse(b);
          const send = x => console.log(JSON.stringify(x));
          send({type:"result", user_message_uuids:[uuid], result:"Report"});
          send({type:"command_lifecycle", command_uuid:uuid, state:"completed"});
          send({type:"authorize"});
          send({type:"result", user_message_uuids:[], result:JSON.stringify({question:"Which?"})});
          send({type:"observe"});
        })`,
      ],
      read(line: string) {
        const row = JSON.parse(line);
        if (row.type === "authorize") {
          assert.equal(load(".stoppable"), spec.commandId);
          writeFileSync(base + ".interrupt", "");
        } else if (row.type === "observe") {
          assert.equal(load(".stoppable"), null);
          // Even a stale copy left by a failed revocation cannot overrule
          // the worker's in-memory decision.
          writeFileSync(base + ".stoppable", JSON.stringify(spec.commandId));
          t.mock.timers.tick(100);
        } else return client.read!(line);
      },
    };
  });
  const done = load(".done");
  assert(kill.mock.calls.every((call) => call.arguments[1] === 0));
  assert.equal(done.question, "Which?");
  assert(!done.issue && !done.error);
  assert.deepEqual(
    done.replies.map(({ at, ...reply }: any) => reply),
    [{ commandIds: [spec.commandId], text: "Report" }],
  );
});

test("a decision arriving during stop keeps its choices and the held correction", async (t) => {
  const f = await peer(t);
  const { runId, subjectId } = await f.follow("question on stop");
  const state = await f.until((s) => s.runs[0]?.canStopAndSend);
  const { inputId } = await f.api("subjects/" + subjectId + "/send", {
    mode: "stopAndSend",
    text: "correction",
    expectedRun: runId,
    expectedAttempt: state.runs[0].attempt,
  });
  const end = await f.until((s) => s.runs[0].status !== "running");
  const run = end.runs[0];
  assert.equal(run.status, "waiting");
  assert.equal(run.question, "Which?");
  assert(run.questionId);
  assert.deepEqual(run.form.choices, ["A", "B"]);
  assert(end.inbox.some((i: any) => i.questionId === run.questionId));
  assert(!end.entries.some((e: any) => e.text.includes('"question"')));
  assert.equal(end.inputs[0].status, "held");
  await f.restart();
  const restored = (await f.api()).runs[0];
  assert.equal(restored.questionId, run.questionId);
  assert.deepEqual(restored.form, run.form);
  assert.equal(f.frames().length, 1);
  await f.api("runs/" + runId + "/answer", {
    questionId: run.questionId,
    choices: [1],
  });
  const final = await f.until((s) => s.runs[1]?.status === "completed");
  assert.equal(
    final.inputs.find((i: any) => i.id === inputId).status,
    "released",
  );
  assert.deepEqual(
    f.frames().map((f) => f.text),
    ["question on stop", "B", "correction"],
  );
});

test("stop after EOF resumes the original session exactly once ahead of held turns", async (t) => {
  const f = await peer(t);
  const { runId, subjectId } = await f.follow("drain after receipt");
  const state = await f.until((s) => s.runs[0]?.canStopAndSend);
  const run = state.runs[0];
  const path = "subjects/" + subjectId + "/send";
  const body = {
    expectedRun: runId,
    expectedAttempt: run.attempt,
    text: "correct this",
    mode: "stopAndSend",
    requestId: crypto.randomUUID(),
  };
  assert(!run.canInterrupt);
  assert(run.inputClosed);
  assert(!run.closedStopAttempt);
  await assert.rejects(
    f.api(path, { ...body, mode: "interrupt", requestId: crypto.randomUUID() }),
    /finishing/,
  );
  await assert.rejects(
    f.api(path, {
      ...body,
      expectedAttempt: "old",
      requestId: crypto.randomUUID(),
    }),
    /turn changed/,
  );
  await f.api(path, {
    ...body,
    mode: "queue",
    text: "after correction",
    requestId: crypto.randomUUID(),
  });
  await f.restart();
  const receipt = await f.api(path, body);
  assert.equal(receipt.delivery, "held");
  assert.deepEqual(await f.api(path, body), receipt);
  const end = await f.until((s) => s.runs[2]?.status === "completed");
  assert.equal(end.runs[0].status, "cancelled");
  assert.equal(end.runs[0].issue, "interrupted");
  assert(!end.runs[0].canStopAndSend);
  assert(!end.runs[0].stoppingForInput);
  assert(!end.runs[0].stopForInput);
  assert.equal(end.runs[1].text, body.text);
  assert.equal(end.runs[2].text, "after correction");
  const [a, b, c, ...extra] = f.frames();
  assert.equal(extra.length, 0);
  assert.equal(b.session_id, a.session_id);
  assert(b.args.includes("--resume"));
  assert.equal(c.session_id, a.session_id);
  assert.equal(end.entries.filter((e: any) => e.text === body.text).length, 1);
});

// A worker started before the stop proof existed closes input and never
// publishes the offer. Remove the file to leave exactly that evidence.
async function unproven(t: TestContext, text: string) {
  const f = await peer(t);
  const { runId, subjectId } = await f.follow(text);
  const run = (await f.until((s) => s.runs[0]?.inputClosed)).runs[0];
  const base = f.dir + "/state/workers/" + run.attempt;
  rmSync(base + ".stoppable", { force: true });
  await f.until((s) => s.runs[0].canEndAndSend && !s.runs[0].canStopAndSend);
  const send = (body: object) =>
    f.api("subjects/" + subjectId + "/send", {
      expectedRun: runId,
      expectedAttempt: run.attempt,
      ...body,
    });
  return { ...f, run, base, subjectId, send };
}

for (const mode of ["helper", "stubborn helper"])
  test(
    "ending a turn without a stop proof delivers one message after its process group exits: " +
      mode,
    async (t) => {
      const f = await unproven(t, "drain with " + mode);
      await assert.rejects(
        f.send({ mode: "stopAndSend", text: "correct this" }),
        /unavailable/,
      );
      const body = {
        mode: "endAndSend",
        text: "correct this",
        requestId: crypto.randomUUID(),
      };
      const receipt = await f.send(body);
      assert.equal(receipt.delivery, "held");
      // The signal may not have been requested yet. The new daemon owns it.
      await f.restart();
      assert.deepEqual(await f.send(body), receipt);
      await assert.rejects(f.send({ ...body, text: "other" }), /conflict/);
      const end = await f.until((s) => s.runs[1]?.status === "completed");
      const [ended, next] = end.runs;
      assert.equal(end.runs.length, 2);
      assert.equal(ended.status, "cancelled");
      assert.equal(ended.issue, "interrupted");
      assert(!ended.cancel);
      for (const key of [
        "canEndAndSend",
        "endingForInput",
        "endForInput",
        "closedEndAttempt",
      ])
        assert(!(key in ended));
      assert.equal(next.text, body.text);
      const [a, b, ...extra] = f.frames();
      assert.equal(extra.length, 0);
      // The architect learns why its background work is gone.
      assert.match(b.text, /Ended with its background work[^]*\ncorrect this$/);
      assert.equal(b.session_id, a.session_id);
      assert(b.args.includes("--resume"));
      assert.equal(b.overlap, false);
      // The reply confirmed before the stop reaches both views once.
      const reply = "Watching a background task";
      assert.equal(
        end.entries.filter((e: any) => e.text === reply).length,
        1,
      );
      assert.equal(end.inbox.filter((i: any) => i.text === reply).length, 1);
      assert.equal(
        end.entries.filter((e: any) => e.text === body.text).length,
        1,
      );
      assert.equal(
        end.inputs.find((i: any) => i.id === receipt.inputId).status,
        "released",
      );
    },
  );

test("work after EOF withdraws the stop offer but still lets the user end the turn and release the backlog in order", async (t) => {
  const f = await peer(t);
  const { runId, subjectId } = await f.follow("work after EOF");
  const state = await f.until(
    ({ runs: [run] }) =>
      run?.activity?.current && run.canEndAndSend && !run.canStopAndSend,
  );
  const run = state.runs[0];
  const base = f.dir + "/state/workers/" + run.attempt;
  assert.equal(JSON.parse(readFileSync(base + ".stoppable", "utf8")), null);
  const send = (body: object) =>
    f.api("subjects/" + subjectId + "/send", {
      expectedRun: runId,
      expectedAttempt: run.attempt,
      ...body,
    });
  await assert.rejects(send({ mode: "endAndSend" }), /Enter a message/);
  const first = await send({ mode: "queue", text: "first held" });
  await send({ mode: "queue", text: "second held" });
  const receipt = await send({ mode: "endAndSend" });
  assert.equal(receipt.inputId, first.inputId);
  assert.equal(receipt.delivery, "held");
  const end = await f.until((s) => s.runs[2]?.status === "completed");
  assert.equal(end.runs[0].status, "cancelled");
  assert.deepEqual(
    f.frames().map((x) => x.text.split("\n").at(-1)),
    ["work after EOF", "first held", "second held"],
  );
  assert.equal(new Set(f.frames().map((x) => x.session_id)).size, 1);
  assert.deepEqual(
    end.inputs.map((i: any) => i.status),
    ["released", "released"],
  );
});

test("a question arriving while a turn ends keeps its choices and the held message", async (t) => {
  const f = await unproven(t, "question on stop");
  await f.send({ mode: "endAndSend", text: "next request" });
  const end = await f.until((s) => s.runs[0].status !== "running");
  const run = end.runs[0];
  assert.equal(run.status, "waiting");
  assert.equal(run.question, "Which?");
  assert.deepEqual(run.form.choices, ["A", "B"]);
  assert.equal(end.inputs[0].status, "held");
  assert(!run.endingForInput);
  assert.equal(
    end.entries.filter((e: any) => e.text === "Waiting for the final check")
      .length,
    1,
  );
  await f.restart();
  assert.equal(f.frames().length, 1);
  await f.api("runs/" + run.id + "/answer", {
    questionId: run.questionId,
    choices: [0],
  });
  await f.until((s) => s.runs[1]?.status === "completed");
  assert.deepEqual(
    f.frames().map((x) => x.text),
    ["question on stop", "A", "next request"],
  );
});

// Waits for a worker file while the daemon is stopped.
async function written(file: string, text: string) {
  for (let i = 0; i < 500; i++) {
    if (existsSync(file) && readFileSync(file, "utf8").includes(text)) return;
    await wait(20);
  }
  throw Error("timeout: " + text + " in " + file);
}

// Questions asked while native checks run. See "ask" in the fixture.
const proceed = "One check passed.\n\nProceed?\n\n1. Yes\n2. No";
const proceedNow = "Proceed now?\n\n1. Yes\n2. No";
async function asking(
  t: TestContext,
  text = "ask",
  first = "Three checks in progress",
) {
  const f = await peer(t);
  const { runId, subjectId } = await f.follow(text);
  const run = (
    await f.until((s) => s.entries.some((e: any) => e.text === first))
  ).runs[0];
  const base = f.dir + "/state/workers/" + run.attempt;
  function open() {
    assert(!existsSync(base + ".closed"));
    assert(!existsSync(base + ".done"));
    assert(existsSync(base + ".sock"));
  }
  const release = (step: string) => writeFileSync(f.cwd + "/" + step, "");
  const send = (text: string) =>
    f.api("subjects/" + subjectId + "/send", {
      text,
      expectedRun: runId,
      expectedAttempt: run.attempt,
    });
  const own = (s: any, text: string) =>
    s.entries.filter((e: any) => e.subject === subjectId && e.text === text);
  const notices = (s: any) => s.inbox.map((i: any) => [i.kind, i.text]);
  const texts = (s: any) =>
    s.entries
      .filter((e: any) => e.subject === subjectId)
      .map((e: any) => e.text);
  return {
    ...f,
    runId,
    subjectId,
    base,
    open,
    release,
    send,
    own,
    notices,
    texts,
  };
}
function mirror(dir: string) {
  const db = new DatabaseSync(dir + "/state/state.sqlite", { readOnly: true });
  try {
    return db
      .prepare(
        "SELECT body->>'$.text' AS text, body->>'$.routing' AS routing FROM entries WHERE body->>'$.subject' = 'main'",
      )
      .all()
      .map((row) => ({ ...row })) as { text: string; routing: string | null }[];
  } finally {
    db.close();
  }
}

test("a question asked during native work appears at once, follows updates and settles in place", async (t) => {
  const f = await asking(t);
  // The turn came from the console, which sees its questions too.
  await f.restart(() => {
    const db = new DatabaseSync(f.dir + "/state/state.sqlite");
    try {
      db.prepare(
        "UPDATE runs SET body=json_set(body,'$.notify',json('true')) WHERE id=?",
      ).run(f.runId);
    } finally {
      db.close();
    }
  });
  f.release("ask1");
  const asked = await f.until((s) =>
    s.inbox.some((i: any) => i.text === "Proceed?"),
  );
  assert.equal(asked.runs[0].status, "running");
  assert(!asked.runs[0].inputClosed);
  assert.equal(f.own(asked, proceed).length, 1);
  assert.deepEqual(f.notices(asked), [["unread", "Proceed?"]]);
  assert(!("question" in asked.runs[0].interimReply));
  f.open();
  // An older daemon reads the main fields alone: the latest plain reply,
  // which the question must not hide.
  const interim = JSON.parse(readFileSync(f.base + ".interim", "utf8"));
  assert.equal(interim.text, "Three checks in progress");
  assert.equal(interim.question.text, proceed);
  assert.equal(interim.question.prompt, "Proceed?");
  assert.deepEqual(
    mirror(f.dir).filter((e) => e.text === proceed),
    [{ text: proceed, routing: null }],
  );
  await f.restart();
  const resumed = await f.api();
  assert.equal(f.own(resumed, proceed).length, 1);
  assert.deepEqual(resumed.inbox, asked.inbox);
  f.release("ask2");
  const updated = await f.until((s) =>
    s.inbox.some((i: any) => i.text === "Proceed now?"),
  );
  assert.deepEqual(f.notices(updated), [["unread", "Proceed now?"]]);
  assert.equal(f.own(updated, proceed).length, 1);
  assert.equal(f.own(updated, proceedNow).length, 1);
  f.open();
  f.release("ask3");
  const waiting = await f.until((s) => s.runs[0].status !== "running");
  const run = waiting.runs[0];
  assert.equal(run.status, "waiting");
  assert.equal(run.question, "Proceed now?");
  assert.deepEqual(run.form.choices, ["Yes", "No"]);
  assert.deepEqual(f.notices(waiting), [["question", "Proceed now?"]]);
  assert.equal(waiting.inbox[0].questionId, run.questionId);
  assert.deepEqual(f.texts(waiting), [
    "ask",
    "Three checks in progress",
    proceed,
    proceedNow,
    "All checks returned",
  ]);
  const done = JSON.parse(readFileSync(f.base + ".done", "utf8"));
  assert.equal(done.questionIndex, 2);
  const mirrored = mirror(f.dir).filter((e) => e.text === proceedNow);
  assert.equal(mirrored.length, 1);
  assert.equal(JSON.parse(mirrored[0].routing!).status, "waiting");
  await f.api("runs/" + f.runId + "/answer", {
    questionId: run.questionId,
    choices: [0],
  });
  const final = await f.until((s) => s.runs[0].status === "completed");
  assert.equal(final.runs[0].result, "Answer to Yes");
  assert.deepEqual(
    f.frames().map((x) => x.text),
    ["ask", "Yes"],
  );
  assert.equal(f.own(final, proceedNow).length, 1);
});

test("an answer to a question asked during native work retires its notice", async (t) => {
  const f = await asking(t);
  f.release("ask1");
  await f.until((s) => s.inbox.some((i: any) => i.text === "Proceed?"));
  const { inputId } = await f.send("sure");
  await f.until(() => f.frames().some((x) => x.text === "sure"));
  // The daemon misses the answer, seeing only the background return after it.
  await f.restart(async () => {
    f.release("answer");
    await written(f.base + ".interim", "Check returned");
  });
  const answered = await f.until((s) => f.own(s, "Check returned").length);
  assert.deepEqual(f.notices(answered), []);
  f.open();
  f.release("ask3");
  const final = await f.until((s) => s.runs[0].status !== "running");
  assert.equal(final.runs[0].status, "completed");
  assert.equal(final.runs[0].result, "All checks returned");
  assert.equal(
    final.inputs.find((i: any) => i.id === inputId).status,
    "completed",
  );
  assert.deepEqual(f.texts(final), [
    "ask",
    "Three checks in progress",
    proceed,
    "sure",
    "Answer to sure",
    "Check returned",
    "All checks returned",
  ]);
  assert.deepEqual(f.notices(final), [["unread", "All checks returned"]]);
});

test("a reply to a message sent before the question keeps the question open", async (t) => {
  const f = await asking(t);
  await f.send("early");
  const replied = await f.until(
    (s) => f.own(s, "Noted early").length && f.own(s, proceed).length,
  );
  assert.deepEqual(f.notices(replied), [["unread", "Proceed?"]]);
  f.open();
  f.release("ask3");
  const waiting = await f.until((s) => s.runs[0].status !== "running");
  assert.equal(waiting.runs[0].status, "waiting");
  assert.equal(waiting.runs[0].question, "Proceed?");
  assert.deepEqual(f.notices(waiting), [["question", "Proceed?"]]);
  assert.deepEqual(f.texts(waiting), [
    "ask",
    "Three checks in progress",
    "early",
    proceed,
    "Noted early",
    "All checks returned",
  ]);
});

test("a reply and a question arriving together both appear at once, in order", async (t) => {
  const f = await asking(t);
  await f.send("now");
  await f.until(() => f.frames().some((x) => x.text === "now"));
  // The daemon sees only the state after both.
  await f.restart(async () => {
    f.release("pair");
    await written(f.base + ".interim", '"question"');
  });
  const both = await f.until((s) => f.own(s, proceed).length);
  assert.equal(both.runs[0].status, "running");
  assert.deepEqual(f.texts(both), [
    "ask",
    "Three checks in progress",
    "now",
    "Working on it",
    proceed,
  ]);
  assert.deepEqual(f.notices(both), [["unread", "Proceed?"]]);
  // Stored order, which console cursors follow.
  const db = new DatabaseSync(f.dir + "/state/state.sqlite", {
    readOnly: true,
  });
  try {
    const rows = db
      .prepare(
        "SELECT body->>'$.text' AS text FROM entries WHERE body->>'$.subject' = ? ORDER BY rowid",
      )
      .all(f.subjectId);
    assert.deepEqual(
      rows.slice(-2).map((x) => x.text),
      ["Working on it", proceed],
    );
  } finally {
    db.close();
  }
  f.open();
});

test("cancelling a turn with an open question leaves no question behind", async (t) => {
  const f = await asking(t);
  f.release("ask1");
  await f.until((s) => s.inbox.some((i: any) => i.text === "Proceed?"));
  await f.api("runs/" + f.runId + "/cancel", {});
  const end = await f.until((s) => s.runs[0].status !== "running");
  const run = end.runs[0];
  assert.equal(run.status, "cancelled");
  assert.equal(run.question, undefined);
  assert.equal(run.questionId, undefined);
  // The earlier reply was never read. The question's notice is gone.
  assert.deepEqual(f.notices(end), [["unread", "Three checks in progress"]]);
  assert.equal(f.own(end, proceed).length, 1);
  assert.equal(f.own(end, "Proceed?").length, 0);
  assert.equal(f.own(end, "Three checks in progress").length, 1);
});

test("a question asked during a discussion appears once and the decision is asked again", async (t) => {
  const f = await peer(t);
  const { runId, subjectId } = await f.follow("wonder");
  const asked = await f.until((s) => s.runs[0]?.status === "waiting");
  await f.api("runs/" + runId + "/answer", {
    questionId: asked.runs[0].questionId,
    text: "why",
    mode: "clarify",
  });
  const end = await f.until(
    (s) =>
      s.runs[0].status === "waiting" &&
      s.runs[0].questionId !== asked.runs[0].questionId,
  );
  const run = end.runs[0];
  assert.equal(run.question, "Which plan?");
  const texts = end.entries
    .filter((e: any) => e.subject === subjectId)
    .map((e: any) => e.text);
  assert.equal(
    texts.filter((x: string) => x.includes("Should I compare both?")).length,
    1,
  );
  assert.equal(
    texts.filter((x: string) =>
      x.includes("Decision still pending\nWhich plan?"),
    ).length,
    1,
  );
  assert(texts.includes("Plan A is faster"));
  assert(texts.includes("Comparison ready"));
  assert.deepEqual(
    end.inbox.map((i: any) => [i.kind, i.questionId]),
    [["question", run.questionId]],
  );
  const done = JSON.parse(
    readFileSync(f.dir + "/state/workers/" + run.attempt + ".done", "utf8"),
  );
  assert.equal(done.questionIndex, 1);
});

test("a missing preview file keeps the open question's notice until it is answered", async (t) => {
  const f = await asking(t);
  f.release("ask1");
  await f.until((s) => s.inbox.some((i: any) => i.text === "Proceed?"));
  await f.send("sure");
  await f.until(() => f.frames().some((x) => x.text === "sure"));
  // The daemon ticks once before it listens again.
  await f.restart(() => writeFileSync(f.base + ".interim", "{"));
  const gap = await f.api();
  assert.equal(gap.runs[0].status, "running");
  assert.deepEqual(f.notices(gap), [["unread", "Proceed?"]]);
  // The answer arrives while the file is still unreadable for the daemon.
  await f.restart(async () => {
    f.release("answer");
    await written(f.base + ".interim", "Check returned");
  });
  const answered = await f.until((s) => f.own(s, "Check returned").length);
  assert.deepEqual(f.notices(answered), []);
});

const startNow = "Start now?\n\n1. Yes\n2. No";
for (const answer of [true, false])
  test(
    "a first reply that asks during native work " +
      (answer ? "is answered in text" : "settles as waiting once"),
    async (t) => {
      const f = await asking(t, "ask first", startNow);
      const shown = await f.until((s) => s.inbox.length);
      assert.equal(shown.runs[0].status, "running");
      assert.equal(f.own(shown, startNow).length, 1);
      assert.deepEqual(f.notices(shown), [["unread", "Start now?"]]);
      f.open();
      if (answer) {
        await f.send("go ahead");
        await f.until((s) => f.own(s, "Answer to go ahead").length);
        f.open();
      }
      f.release("ask3");
      const end = await f.until((s) => s.runs[0].status !== "running");
      const run = end.runs[0];
      assert.equal(f.own(end, startNow).length, 1);
      if (answer) {
        assert.equal(run.status, "completed");
        assert.equal(run.result, "All checks returned");
        assert.deepEqual(f.notices(end), [["unread", "All checks returned"]]);
      } else {
        assert.equal(run.status, "waiting");
        assert.equal(run.question, "Start now?");
        assert.deepEqual(run.form.choices, ["Yes", "No"]);
        assert.equal(f.own(end, "Start now?").length, 0);
        assert.deepEqual(f.notices(end), [["question", "Start now?"]]);
      }
    },
  );
