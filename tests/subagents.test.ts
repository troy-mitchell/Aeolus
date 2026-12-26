import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import {
  emptyActivity,
  parseActivity,
  summary,
} from "../src/contracts/activity.ts";
import { maxSubagents } from "../src/contracts/subagents.ts";
import { nativeAgents } from "../src/modules/architects/subagents.ts";
import { agyAgents } from "../src/modules/architects/agy/subagents.ts";
import { codexAgents } from "../src/modules/architects/codex/subagents.ts";
import { activityWriter } from "../src/modules/supervision/writer.ts";
import { apply, track } from "../src/modules/supervision/activity.ts";
import { architect, type Update } from "../src/modules/architects/index.ts";
import { offNotice } from "../src/modules/delegation/setting.ts";
import { setup } from "./fixture.ts";

function harness(
  adapter: string,
  previousAgentSlots?: (string | null)[],
  summaries = false,
) {
  const session = crypto.randomUUID();
  const client = architect({
    adapter,
    session,
    resume: !!previousAgentSlots,
    previousAgentSlots,
    agentProgressSummaries: summaries ? true : undefined,
    commandId: "one",
    prompt: "Task",
    instructions: offNotice,
    delegation: false,
  });
  const events: Update[] = [];
  const sent: string[] = [];
  client.bind!(
    (line) => sent.push(line),
    (event) => events.push(event),
  );
  const feed = (e: object) => client.read(JSON.stringify(e));
  const updates = () =>
    events.flatMap((e) =>
      e.type === "activity" && e.event.subagent && "slot" in e.event.subagent
        ? [e.event.subagent]
        : [],
    );
  return { session, client, feed, events, sent, updates };
}

function captions(events: Update[]) {
  return events.flatMap((e) =>
    e.type === "activity" && e.event.note ? [e.event.note] : [],
  );
}

test("Claude falls back to tool kinds when public metadata is missing or unsafe", (t) => {
  const { client, feed, events, updates } = harness("claude");
  const token = "ghp_" + "aB3dE5fG7h".repeat(3);
  t.after(() => client.dispose?.());
  feed({
    type: "assistant",
    message: {
      content: [
        {
          type: "tool_use",
          name: "Task",
          id: "task-call",
          input: { subagent_type: "Planner", description: token },
        },
      ],
    },
  });
  const signal = {
    type: "system",
    task_type: "local_agent",
    task_id: "task",
    tool_use_id: "task-call",
  };
  assert.equal(updates().at(-1)?.role, "plan");
  for (const [name, step] of [
    ["Read", "read"],
    ["Edit", "edit"],
    ["Write", "write"],
    ["Grep", "search"],
    ["NotebookEdit", "edit"],
    ["WebSearch", "search"],
    ["private-tool", "tool"],
  ]) {
    feed({
      ...signal,
      subtype: "task_progress",
      last_tool_name: name,
      summary: "`" + token + "`",
    });
    assert.equal(updates().at(-1)?.step, step);
  }
  feed({
    ...signal,
    subtype: "task_notification",
    status: "cancelled",
    summary: "private result",
  });
  feed({
    ...signal,
    subtype: "task_progress",
    last_tool_name: "Read",
    summary: "private stale",
  });
  assert.equal(updates().at(-1)?.status, "stopped");
  assert.equal(updates().at(-1)?.step, undefined);
  assert.deepEqual(captions(events), []);
  assert.doesNotMatch(JSON.stringify(updates()), /private|ghp_/);
});

test("Claude only requests paid captions on opt-in and keeps the command lane independent", (t) => {
  for (const enabled of [false, true]) {
    const { client, sent, feed, session, events } = harness(
      "claude",
      undefined,
      enabled,
    );
    t.after(() => client.dispose?.());
    assert.equal(sent.length, enabled ? 1 : 0);
    if (enabled) {
      const init = JSON.parse(sent[0]);
      assert.deepEqual(init.request, {
        subtype: "initialize",
        agentProgressSummaries: true,
      });
      assert.equal(init.type, "control_request");
      assert.equal(
        feed({
          type: "control_response",
          response: {
            request_id: init.request_id,
            subtype: "error",
            error: "unsupported",
          },
        }),
        undefined,
      );
    }
    client.input!("fresh", "text");
    const reply = feed({
      session_id: session,
      type: "command_lifecycle",
      state: "started",
      command_uuid: "fresh",
    });
    assert.deepEqual(reply, { type: "receipt", id: "fresh", state: "started" });
    assert.equal(sent.length, enabled ? 1 : 0);
    assert.deepEqual(captions(events), []);
  }
});

test("Claude separates interim remarks from final answers, private reasoning and terminal reports", (t) => {
  const { client, feed, session, events, updates } = harness("claude");
  t.after(() => client.dispose?.());
  const assistant = (content: object[], extra: object = {}) =>
    feed({
      type: "assistant",
      session_id: session,
      message: { content },
      ...extra,
    });
  const text = (text: string) => ({ type: "text", text });
  const tool = (id: string, name: string, input?: object) => ({
    type: "tool_use",
    id,
    name,
    input,
  });
  const system = (subtype: string, more: object) =>
    feed({
      type: "system",
      session_id: session,
      task_id: "task",
      tool_use_id: "op",
      run_id: "run",
      subtype,
      ...more,
    });
  assistant([
    { type: "thinking", thinking: "private reasoning" },
    text("Checking ordering"),
  ]);
  assert.deepEqual(captions(events), []);
  assistant([
    tool("op", "Agent", {
      description: "Verify ordering",
      prompt: "private prompt",
    }),
  ]);
  system("task_started", {
    task_type: "local_agent",
    description: "Verify ordering",
  });
  system("task_progress", {
    description: "private title",
    summary: "Comparing timestamps",
    last_tool_name: "Read",
  });
  system("task_progress", {
    summary: "Comparing timestamps",
    usage: { total_tokens: 17 },
  });
  system("task_progress", { summary: "private stale", run_id: "old" });
  system("task_progress", {
    summary: "private mismatch",
    tool_use_id: "other",
  });
  system("task_progress", { summary: "private session", session_id: "other" });
  system("task_progress", {
    summary: "Reading /var/log/dmesg with x-api-key: private",
  });
  assistant(
    [
      text("private text"),
      tool("nest", "Bash", { command: "git diff src/db.ts\nprivate" }),
    ],
    { parent_tool_use_id: "op", run_id: "run" },
  );
  assistant([tool("bad", "Bash", { command: "git status" })], {
    parent_tool_use_id: "op",
    run_id: "old",
  });
  system("task_notification", {
    status: "completed",
    summary: "private report",
  });
  system("task_progress", { summary: "private late" });
  assistant([tool("late", "Bash", { command: "git status" })], {
    parent_tool_use_id: "op",
  });
  assistant([text("private final")]);
  feed({ type: "result", session_id: session, result: "private final" });
  assistant([text("private cancelled")]);
  feed({
    type: "command_lifecycle",
    state: "cancelled",
    command_uuid: "one",
    session_id: session,
  });
  assistant([tool("after", "Read")]);
  assert.equal(updates().at(-1)?.status, "completed");
  assert.equal(updates().at(-1)?.tokens, 17);
  assert.deepEqual(captions(events), [
    { kind: "progress", text: "Checking ordering" },
    { slot: 1, kind: "title", text: "Verify ordering" },
    { slot: 1, kind: "summary", text: "Comparing timestamps" },
    {
      slot: 1,
      kind: "summary",
      text: "Reading /var/log/dmesg with x-api-key: ***",
    },
    { slot: 1, kind: "action", text: "git diff src/db.ts …" },
  ]);
  assert.doesNotMatch(
    JSON.stringify(events.filter((e) => e.type === "activity")),
    /private/,
  );
});

test("Claude associates interleaved task receipts, nested tools and final usage once", (t) => {
  const { session, client, feed, updates, events } = harness("claude");
  t.after(() => client.dispose?.());
  const read = (e: object) => feed({ session_id: session, ...e });
  const task = (subtype: string, fields: object) =>
    read({ type: "system", subtype, ...fields });
  const start = (id: string, name: string, role: string) =>
    read({
      type: "assistant",
      message: {
        content: [
          {
            id,
            name,
            type: "tool_use",
            input: { subagent_type: role, prompt: "private task" },
          },
        ],
      },
    });
  start("a", "Agent", "general-purpose");
  start("b", "Task", "explore");
  start("c", "Bash", "worker");
  task("task_started", {
    tool_use_id: "c",
    task_id: "shell",
    task_type: "local_bash",
  });
  task("task_started", { tool_use_id: "a", task_id: "hidden1" });
  task("task_started", { tool_use_id: "b", task_id: "hidden2" });
  task("task_progress", {
    task_id: "hidden2",
    tool_use_id: "a",
    usage: { total_tokens: 123 },
  });
  task("task_progress", {
    task_id: "hidden2",
    session_id: "other",
    usage: { total_tokens: 123 },
  });
  assert.equal(updates().length, 2);
  const nested = read({
    type: "assistant",
    parent_tool_use_id: "b",
    message: {
      usage: { input_tokens: 999 },
      content: [
        {
          type: "tool_use",
          name: "Grep",
          id: "hidden",
          input: { pattern: "private search" },
        },
        { type: "text", text: "private answer" },
      ],
    },
  });
  assert.equal(nested, undefined);
  assert.equal(updates().at(-1)?.step, "search");
  assert.equal(
    read({
      type: "result",
      parent_tool_use_id: "b",
      result: "private result",
      usage: { input_tokens: 999 },
    }),
    undefined,
  );
  task("task_progress", {
    task_id: "hidden2",
    last_tool_name: "Read",
    description: "private note",
    usage: { total_tokens: 900, tool_uses: 3 },
  });
  assert.deepEqual(updates().at(-1), {
    slot: 2,
    status: "running",
    role: "explore",
    step: "read",
    tokens: 900,
    tools: 3,
  });
  task("task_updated", { task_id: "hidden1", patch: { status: "completed" } });
  task("task_notification", {
    task_id: "hidden1",
    tool_use_id: "a",
    status: "completed",
    summary: "private report",
    usage: { total_tokens: 11085, tool_uses: 0 },
  });
  const done = updates().length;
  read({
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: "a" }] },
    tool_use_result: {
      agentId: "hidden1",
      status: "completed",
      totalTokens: 11085,
      totalToolUseCount: 0,
    },
  });
  assert.equal(updates().length, done);
  assert.equal(updates().at(-1)?.tokens, 11085);
  assert.equal(updates().at(-1)?.status, "completed");
  task("task_notification", { task_id: "hidden2", status: "stopped" });
  assert.equal(updates().at(-1)?.status, "stopped");
  assert.equal(updates().at(-1)?.tokens, 900);
  start("d", "Agent", "private-role");
  read({
    type: "user",
    message: {
      content: [{ type: "tool_result", tool_use_id: "d", is_error: true }],
    },
  });
  assert.equal(updates().at(-1)?.status, "failed");
  assert.equal(updates().at(-1)?.tokens, undefined);
  start("e", "Agent", "reviewer");
  read({
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: "e" }] },
    tool_use_result: { status: "async_launched", agentId: "hidden3" },
  });
  assert.equal(updates().at(-1)?.status, "running");
  task("task_notification", { task_id: "hidden3", status: "completed" });
  assert.equal(updates().at(-1)?.status, "completed");
  assert.doesNotMatch(JSON.stringify(events), /private|hidden/);
  const reply = read({
    type: "result",
    result: "Parent",
    usage: { input_tokens: 7 },
  });
  assert(reply?.type === "reply" && reply.outcome.result === "Parent");
  assert.deepEqual(reply.outcome.usage, { input_tokens: 7 });
});

test("unreleased native fixture gates stop when their temporary home closes", async () => {
  const f = await setup();
  const cases = [
    "fixture-native-390",
    "native-wait-390-en",
    "native-wait",
    "gated-develop",
  ];
  const clients = cases.map((content) => {
    const proc = spawn(
      process.execPath,
      [
        f.dir + "/claude",
        "--append-system-prompt-file",
        f.dir + "/config/config.json",
      ],
      {
        cwd: f.cwd,
        env: { HOME: f.dir },
        timeout: 30000,
      },
    );
    const exit = once(proc, "exit");
    let output = "";
    proc.stdout.on("data", (b) => {
      output += b;
    });
    proc.stdin.end(
      JSON.stringify({
        uuid: "request",
        session_id: "fixture",
        message: { content },
      }) + "\n",
    );
    return { exit, started: () => output.includes('"state":"started"') };
  });
  try {
    await f.until(() => clients.every((c) => c.started()));
  } finally {
    await f.close();
  }
  for (const c of clients) assert.deepEqual(await c.exit, [2, null]);
});

test("a live native row survives daemon restart and settles without an executor job", async (t) => {
  const f = await setup({
    architect: { adapter: "claude", agentProgressSummaries: true },
    modules: { quota: { enabled: false } },
  });
  t.after(f.close);
  writeFileSync(
    f.dir + "/claude",
    String.raw`#!/usr/bin/env node
const fs=require("node:fs");
let enabled=false;
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
  const {uuid,session_id,type,request,request_id}=JSON.parse(line);
  if(type==="control_request"){
    if(enabled || request.subtype!=="initialize" || request.agentProgressSummaries!==true)process.exit(3);
    enabled=true;
    console.log(JSON.stringify({type:"control_response",response:{subtype:"success",request_id}}));
    return;
  }
  if(!enabled)process.exit(4);
  const send=x=>console.log(JSON.stringify({...x,session_id}));
  send({type:"command_lifecycle",command_uuid:uuid,state:"started"});
  send({type:"assistant",message:{content:[{type:"text",text:"Reviewing the build"},{type:"tool_use",name:"Agent",id:"op",input:{description:"Check build",prompt:"private task"}}]}});
  send({type:"system",subtype:"task_started",tool_use_id:"op",task_id:"hiddenChild",subagent_type:"explore"});
  send({type:"system",subtype:"task_progress",task_id:"hiddenChild",summary:"Reading test cases",usage:{total_tokens:27,tool_uses:2},last_tool_name:"Read"});
  const limit=setTimeout(()=>process.exit(2),20000);
  const ready=setInterval(()=>{
    if(!fs.existsSync("release"))return;
    clearInterval(ready); clearTimeout(limit);
    send({type:"system",subtype:"task_notification",status:"completed",task_id:"hiddenChild",usage:{total_tokens:39,tool_uses:3},summary:"private result"});
    send({type:"user",message:{content:[{type:"tool_result",tool_use_id:"op",content:"private data"}]}});
    send({type:"result",result:"Reviewed",user_message_uuids:[uuid],usage:{input_tokens:75}});
    send({type:"command_lifecycle",command_uuid:uuid,state:"completed"});
  },20);
});`,
  );
  const { runId } = await f.follow("Inspect");
  const before = await f.until(
    (s) =>
      s.runs[0]?.activity?.subagents?.items[0]?.summary?.text ===
      "Reading test cases",
  );
  assert.equal(before.runs.length, 1);
  assert.equal(before.runs[0].status, "running");
  const path = "runs/" + runId + "/activity";
  const live = await f.api(path);
  assert.equal(live.summary.subagents.items[0].step, "read");
  assert.equal(live.summary.subagents.items[0].title, "Check build");
  assert.equal(live.summary.subagents.items[0].tokens, 27);
  assert.equal(
    live.summary.subagents.items[0].summary.text,
    "Reading test cases",
  );
  assert(
    live.notes.some(
      (entry: any) =>
        entry.kind === "progress" && entry.text === "Reviewing the build",
    ),
  );
  assert.equal(live.summary.current.tool, "subagent");
  assert.equal(live.summary.current.label, "Subagent");
  await f.restart();
  assert.deepEqual(await f.api(path), live);
  writeFileSync(f.cwd + "/release", "");
  const after = await f.until((s) => s.runs[0]?.status === "completed");
  assert.equal(after.runs.length, 1);
  const run = after.runs[0];
  assert.equal(run.result, "Reviewed");
  assert.equal(run.activity.completed, 1);
  assert.equal(run.activity.subagents.items.length, 1);
  assert.equal(run.activity.subagents.items[0].tokens, 39);
  assert.equal(run.activity.subagents.items[0].summary, undefined);
  assert.equal(run.activity.subagents.items[0].title, "Check build");
  assert.equal(run.activity.subagents.items[0].status, "completed");
  assert.equal(run.usage.input_tokens, 75);
  assert.doesNotMatch(
    JSON.stringify([before, live, after]),
    /private task|private data|private result|hiddenChild/,
  );
  await f.restart();
  assert.deepEqual(
    (await f.api(path)).summary.subagents,
    run.activity.subagents,
  );
});

test("Codex publishes public parent notes, never deltas, stale plans, raw thoughts or final answers", (t) => {
  const { client, feed, events, session } = harness("codex");
  t.after(() => client.dispose?.());
  feed({ id: "init", result: {} });
  feed({ id: "thread", result: { thread: { id: session } } });
  feed({ id: "turn", result: { turn: { id: "live" } } });
  const notify = (method: string, data: object) =>
    feed({ method, params: { threadId: session, turnId: "live", ...data } });
  const completed = (item: object) => notify("item/completed", { item });
  notify("turn/plan/updated", {
    plan: [
      { step: "private done", status: "completed" },
      { step: "Check races", status: "inProgress" },
      { step: "private later", status: "pending" },
    ],
  });
  notify("turn/plan/updated", {
    turnId: "old",
    plan: [{ status: "inProgress", step: "private old" }],
  });
  notify("item/reasoning/textDelta", { delta: "private thought" });
  notify("item/agentMessage/delta", { delta: "private final" });
  completed({ id: "1", type: "plan", text: "Verify changes" });
  completed({
    id: "2",
    type: "agentMessage",
    phase: "commentary",
    text: "Checking ordering",
  });
  completed({
    id: "3",
    type: "reasoning",
    summary: ["Earlier", "Order matters"],
    content: ["private reasoning"],
  });
  completed({ id: "4", type: "reasoning", summary: "private string" });
  completed({
    id: "5",
    type: "reasoning",
    summary: [],
    content: ["private raw"],
  });
  completed({ id: "6", type: "agentMessage", text: "private no phase" });
  completed({
    id: "7",
    type: "agentMessage",
    phase: "final_answer",
    text: "Answer",
  });
  assert.deepEqual(captions(events), [
    { kind: "plan", text: "Check races" },
    { kind: "plan", text: "Verify changes" },
    { kind: "progress", text: "Checking ordering" },
    { kind: "summary", text: "Order matters" },
  ]);
  assert.doesNotMatch(
    JSON.stringify(events.filter((e) => e.type === "activity")),
    /private|Answer/,
  );
  const reply = notify("turn/completed", {
    turn: { id: "live", status: "completed" },
  });
  assert(reply?.type === "reply" && reply.outcome.result === "Answer");
  completed({
    id: "8",
    type: "agentMessage",
    phase: "commentary",
    text: "private late",
  });
  assert.equal(captions(events).length, 4);
});

test("Codex keeps overlapping child tools, addressed captions and follow-ups isolated", () => {
  const events: Update[] = [];
  const agents = nativeAgents((e) => events.push(e));
  const listener = codexAgents(agents);
  const parent = (item: object) =>
    listener.read(
      "item/completed",
      { threadId: "p", turnId: "t", item },
      "p",
      "t",
    );
  const emit = (method: string, data: object, id = "a", turnId = "first") =>
    listener.read(method, { threadId: id, turnId, ...data }, "p", "t");
  const open = (id: string, type: string, extra: object = {}) =>
    emit("item/started", { item: { id, type, ...extra } });
  const end = (id: string, type: string, extra: object = {}) =>
    emit("item/completed", { item: { id, type, ...extra } });
  for (const id of ["a", "b"]) {
    parent({
      id: "e",
      type: "subAgentActivity",
      kind: "started",
      agentThreadId: id,
      agentPath: "private",
    });
    emit("turn/started", { turn: { id: "first" } }, id);
  }
  const read = {
    command: "cat private",
    commandActions: [{ type: "read", path: "private" }],
  };
  open("i", "commandExecution", read);
  assert.equal(agents.get("a")?.step, "read");
  open("j", "commandExecution", {
    commandActions: [{ type: "listFiles" }, { type: "search" }],
  });
  assert.equal(agents.get("a")?.step, "search");
  open("k", "fileChange", {
    changes: [{ kind: { type: "add" }, diff: "private" }],
  });
  assert.equal(agents.get("a")?.step, "write");
  end("j", "commandExecution");
  assert.equal(agents.get("a")?.step, "write");
  end("k", "fileChange");
  assert.equal(agents.get("a")?.step, "read");
  open("l", "commandExecution", { command: "git diff src" });
  open("m", "commandExecution", { command: ["private"] });
  assert.deepEqual(
    captions(events).map((v) => v.text),
    ["git diff src", ""],
  );
  end("m", "commandExecution");
  assert.equal(captions(events).at(-1)?.text, "git diff src");
  open("n", "agentMessage");
  const message = {
    id: "n",
    type: "agentMessage",
    phase: "commentary",
    text: "private",
  };
  for (const [id, turn] of [
    ["x", "first"],
    ["b", "first"],
    ["a", "old"],
  ])
    emit("item/completed", { item: message }, id, turn);
  end("n", "reasoning", { summary: ["private"] });
  end("n", "agentMessage", { phase: "commentary", text: "Checking order" });
  end("n", "agentMessage", { phase: "commentary", text: "private duplicate" });
  open("o", "reasoning");
  end("o", "reasoning", {
    summary: ["Comparing sample"],
    content: ["private thought"],
  });
  open("p", "agentMessage");
  end("p", "agentMessage", { phase: "final_answer", text: "private answer" });
  emit(
    "turn/plan/updated",
    { plan: [{ status: "inProgress", step: "Comparing totals" }] },
    "b",
  );
  assert.deepEqual(captions(events).slice(3), [
    { slot: 1, kind: "progress", text: "Checking order" },
    // Closing a message restores the still-running command below it.
    { slot: 1, kind: "action", text: "git diff src" },
    { slot: 1, kind: "summary", text: "Comparing sample" },
    { slot: 1, kind: "action", text: "git diff src" },
    { slot: 2, kind: "progress", text: "Comparing totals" },
  ]);
  const report = (id: string, tool: string, status: string) =>
    parent({
      id,
      type: "collabAgentToolCall",
      tool,
      senderThreadId: "p",
      status: "completed",
      receiverThreadIds: ["a"],
      agentsStates: { a: { status, message: "private" } },
    });
  report("wait1", "wait", "completed");
  report("resume", "resumeAgent", "running");
  emit("thread/tokenUsage/updated", {
    tokenUsage: { total: { totalTokens: 900 } },
  });
  emit("turn/started", { turn: { id: "second" } });
  emit("turn/started", { turn: { id: "first" } });
  emit("turn/completed", { turn: { id: "first", status: "completed" } });
  report("wait1", "wait", "completed");
  assert.equal(agents.get("a")?.status, "running");
  assert.equal(agents.get("a")?.tokens, undefined);
  emit(
    "thread/tokenUsage/updated",
    { tokenUsage: { total: { totalTokens: 12 } } },
    "a",
    "second",
  );
  assert.equal(agents.get("a")?.tokens, 12);
  emit("turn/completed", { turn: { id: "second", status: "completed" } });
  report("resume", "resumeAgent", "running");
  assert.equal(agents.get("a")?.status, "completed");
  assert.equal(agents.get("b")?.status, "running");
  assert.doesNotMatch(JSON.stringify(events), /private/);
});

test("Codex tracks receiver threads without charging their totals to the parent", (t) => {
  const { session, client, feed, events, updates } = harness("codex");
  t.after(() => client.dispose?.());
  const one = crypto.randomUUID(),
    two = crypto.randomUUID(),
    foreign = crypto.randomUUID();
  const notify = (method: string, params: object) => feed({ method, params });
  const parent = (type: string, data: object, turnId = "work", done = true) =>
    notify(done ? "item/completed" : "item/started", {
      threadId: session,
      turnId,
      item: { id: "tool", type, ...data },
    });
  const usage = (threadId: string, turnId: string, total: object) =>
    notify("thread/tokenUsage/updated", {
      threadId,
      turnId,
      tokenUsage: { total },
    });
  const spawn = {
    senderThreadId: session,
    tool: "spawnAgent",
    receiverThreadIds: [one],
    agentsStates: { [one]: { status: "running", message: "hidden reply" } },
    status: "completed",
    prompt: "private request",
  };
  feed({ id: "init", result: {} });
  feed({ id: "thread", result: { thread: { id: session } } });
  feed({ id: "turn", result: { turn: { id: "work" } } });
  parent("userMessage", { clientId: "one" });
  parent("collabAgentToolCall", { ...spawn, senderThreadId: foreign });
  parent("collabAgentToolCall", spawn, "stale");
  notify("thread/started", {
    thread: {
      id: foreign,
      source: { subAgent: { thread_spawn: { parent_thread_id: foreign } } },
    },
  });
  usage(one, "child-turn", { totalTokens: 888 });
  assert.deepEqual(updates(), []);
  parent(
    "collabAgentToolCall",
    { ...spawn, receiverThreadIds: [], status: "inProgress" },
    "work",
    false,
  );
  notify("thread/started", {
    thread: {
      id: one,
      parentThreadId: session,
      source: {
        subAgent: {
          thread_spawn: {
            parent_thread_id: session,
            depth: 1,
            agent_role: "explorer",
            agent_nickname: "hidden name",
          },
        },
      },
    },
  });
  parent("collabAgentToolCall", spawn);
  assert(
    events.some(
      (e) =>
        e.type === "activity" &&
        e.event.kind === "tool.started" &&
        e.event.tool === "subagent",
    ),
  );
  assert.equal(updates().length, 1);
  assert.equal(updates()[0].status, "running");
  assert.equal(updates()[0].role, "explore");
  parent("subAgentActivity", {
    kind: "started",
    agentThreadId: two,
    agentPath: "private path",
  });
  parent("subAgentActivity", {
    kind: "started",
    agentThreadId: two,
    agentPath: "private path",
  });
  assert.equal(updates().length, 2);
  notify("turn/started", { threadId: one, turn: { id: "child-turn" } });
  usage(one, "old-turn", { totalTokens: 888 });
  usage(foreign, "child-turn", { totalTokens: 777 });
  const child = (method: string, item: object) =>
    notify(method, { threadId: one, turnId: "child-turn", item });
  child("item/started", {
    id: "c",
    type: "commandExecution",
    command: "git status\nhidden command",
  });
  usage(one, "child-turn", {
    totalTokens: 121,
    inputTokens: 120,
    outputTokens: 1,
    cachedInputTokens: 81,
  });
  assert.equal(updates().at(-1)?.tokens, 121);
  assert.equal(updates().at(-1)?.step, "command");
  child("item/completed", {
    id: "c",
    type: "commandExecution",
    aggregatedOutput: "hidden output",
  });
  assert(!updates().at(-1)?.step);
  usage(two, "t2", {
    inputTokens: 41,
    outputTokens: 9,
    reasoningOutputTokens: 3,
  });
  assert.equal(updates().at(-1)?.tokens, 50);
  child("item/completed", { type: "agentMessage", text: "hidden answer" });
  assert.equal(
    notify("turn/completed", {
      threadId: one,
      turn: { id: "old-turn", status: "completed" },
    }),
    undefined,
  );
  assert.equal(updates().at(-1)?.status, "running");
  notify("turn/completed", {
    threadId: one,
    turn: { id: "child-turn", status: "completed" },
  });
  assert.equal(updates().at(-1)?.status, "completed");
  assert.equal(updates().at(-1)?.tokens, 121);
  const wait = {
    ...spawn,
    id: "wait",
    tool: "wait",
    receiverThreadIds: [one, two],
    agentsStates: {
      [one]: { status: "completed" },
      [two]: { status: "errored" },
      [foreign]: { status: "running" },
    },
  };
  parent(
    "collabAgentToolCall",
    { ...wait, status: "inProgress" },
    "work",
    false,
  );
  parent("collabAgentToolCall", wait);
  assert.equal(updates().at(-1)?.slot, 2);
  assert.equal(updates().at(-1)?.status, "failed");
  assert.equal(updates().at(-1)?.tokens, 50);
  notify("turn/started", { threadId: two, turn: { id: "followup" } });
  assert.equal(updates().at(-1)?.status, "running");
  usage(two, "t2", { totalTokens: 5000 });
  assert.equal(updates().at(-1)?.tokens, 50);
  usage(two, "followup", { totalTokens: 61 });
  parent("subAgentActivity", { kind: "interrupted", agentThreadId: two });
  assert.equal(updates().at(-1)?.status, "stopped");
  assert.equal(updates().at(-1)?.tokens, 61);
  assert.deepEqual([...new Set(updates().map((row) => row.slot))], [1, 2]);
  assert.doesNotMatch(JSON.stringify(events), /private|hidden/);
  assert(!JSON.stringify(updates()).includes(one));
  usage(session, "work", { inputTokens: 7, outputTokens: 4 });
  parent("agentMessage", { text: "Only the parent" });
  const final = notify("turn/completed", {
    threadId: session,
    turn: { id: "work", status: "completed" },
  });
  assert(final?.type === "reply" && final.outcome.result === "Only the parent");
  assert.deepEqual(final.outcome.usage, { input_tokens: 7, output_tokens: 4 });
});

test("Codex subAgentActivity has one row across start and end envelopes", (t) => {
  const { client, session, feed, updates } = harness("codex");
  t.after(() => client.dispose?.());
  feed({ id: "init", result: {} });
  feed({ id: "thread", result: { thread: { id: session } } });
  feed({ id: "turn", result: { turn: { id: "current" } } });
  const child = crypto.randomUUID();
  function activity(kind: string) {
    for (const method of ["item/started", "item/completed"]) {
      assert.equal(
        feed({
          method,
          params: {
            threadId: session,
            turnId: "current",
            item: {
              id: "event",
              type: "subAgentActivity",
              kind,
              agentPath: "/root/review",
              agentThreadId: child,
            },
          },
        }),
        undefined,
      );
    }
  }
  activity("started");
  feed({
    method: "turn/started",
    params: { threadId: child, turn: { id: "work" } },
  });
  feed({
    method: "thread/tokenUsage/updated",
    params: {
      threadId: child,
      turnId: "work",
      tokenUsage: {
        total: { totalTokens: 19 },
        last: { totalTokens: 8 },
      },
    },
  });
  activity("completed");
  feed({
    method: "turn/completed",
    params: { threadId: child, turn: { id: "work", status: "completed" } },
  });
  assert.deepEqual(
    updates().map((row) => [row.slot, row.role, row.status, row.tokens]),
    [
      [1, "review", "running", undefined],
      [1, "review", "running", 19],
      [1, "review", "completed", 19],
    ],
  );
});

test("child activity only accepts bounded metadata in its own record", () => {
  const data = { slot: 1, role: "review", status: "running", step: "search" };
  const parse = (subagent: unknown, kind = "subagent.update") =>
    parseActivity(JSON.stringify({ v: 1, at: 4, seq: 3, kind, subagent }));
  assert(parse(data));
  const previous = { slot: 2, status: "unknown", previousSession: true };
  assert(parse(previous));
  assert(parse({ slot: 2, status: "unknown" }));
  assert(parse({ ...data, resumed: true }));
  assert(parse({ ...data, tokens: 0, tools: 4 }));
  assert(parse({ truncated: true }));
  assert(!parse(data, "message.completed"));
  for (const invalid of [
    null,
    [],
    false,
    undefined,
    {},
    { ...data, truncated: true },
    { ...data, name: "private" },
    { ...data, resumed: "private" },
    { ...data, resumed: false },
    { ...previous, previousSession: false },
    { ...previous, previousSession: "true" },
    { ...previous, status: "completed" },
    { ...previous, status: "running" },
    { ...previous, step: "read" },
    { ...previous, resumed: true },
    { ...previous, tokens: 0 },
    { ...previous, tools: 0 },
    { ...data, step: "bash -c private" },
    { ...data, role: "private" },
    { ...data, status: "finished" },
    { ...data, slot: -1 },
    { ...data, slot: maxSubagents + 1 },
    { ...data, tokens: "0" },
    { ...data, tools: -1 },
    { ...data, tokens: Number.MAX_SAFE_INTEGER + 1 },
    { ...data, status: "completed" },
  ])
    assert(!parse(invalid));
});

test("a concurrent child update preserves the outstanding parent request and usage", () => {
  const a = emptyActivity();
  apply(a, { v: 1, seq: 1, at: 200, kind: "request.started" }, 100, 500);
  const child = { slot: 1, status: "running" as const, tokens: 97 };
  apply(
    a,
    { v: 1, seq: 2, at: 240, kind: "subagent.update", subagent: child },
    100,
    500,
  );
  assert.equal(summary(a).requestStartedAt, 200);
  apply(
    a,
    {
      v: 1,
      seq: 3,
      at: 270,
      kind: "subagent.update",
      subagent: { ...child, tokens: 150 },
    },
    100,
    500,
  );
  apply(
    a,
    {
      v: 1,
      seq: 4,
      at: 320,
      kind: "request.usage",
      tokens: { context: 37, output: 13 },
    },
    100,
    500,
  );
  assert.equal(summary(a).requestStartedAt, undefined);
  assert.equal(a.timing?.modelMs, 120);
  assert.equal(a.timing?.tokens?.output, 13);
  assert.equal(a.lastProgressAt, undefined);
  apply(a, { v: 1, seq: 5, at: 330, kind: "request.started" }, 100, 500);
  apply(
    a,
    { v: 1, seq: 7, at: 350, kind: "subagent.update", subagent: child },
    100,
    500,
  );
  assert.equal(summary(a).requestStartedAt, undefined);
  assert(a.gap);
});

test("subagents survive restart without changing executor counts or activity tails", (t) => {
  const dir = mkdtempSync("/tmp/aeolus-agents-");
  t.after(() => rmSync(dir, { recursive: true }));
  const file = dir + "/attempt.activity";
  const writer = activityWriter(() => file);
  t.after(() => writer.close());
  const agents = nativeAgents((event) => {
    assert(event.type === "activity");
    writer.emit(event.event);
  });
  const clock = Date.now() + 100;
  assert(!agents.start("a private key"));
  agents.start("private1", "review");
  agents.start("private2");
  agents.update("private1", { tokens: 117, tools: 1, step: "read" });
  agents.update("private2", { tokens: -1, step: "command" });
  agents.update("private1", { tokens: 10, tools: 0 });
  agents.update("unknown", { tokens: 42 });
  const first = track(
    file,
    undefined,
    clock - 500,
    clock,
    false,
    false,
    "architect",
  )!;
  assert.equal(first.activity.seq, 4);
  const before = summary(first.activity);
  const firstChild = before.subagents!.items[0];
  assert.equal(firstChild.tokens, 117);
  assert.equal(firstChild.tools, 1);
  assert.equal(firstChild.role, "review");
  assert.equal(before.subagents!.items[1].tokens, undefined);
  assert.equal(before.operations, 0);
  assert(!first.progress && !before.lastProgressAt);
  assert.deepEqual(first.activity.tail, []);
  const copy = JSON.parse(JSON.stringify(first.activity));
  agents.update("private1", { status: "completed", tokens: 405 });
  agents.update("private1", { status: "running", tokens: 405 });
  assert(!track(file, copy, clock - 500, clock + 1, false, false, "architect"));
  const end = track(
    file,
    copy,
    clock - 500,
    clock + 2,
    true,
    false,
    "architect",
  )!;
  assert.equal(end.activity.seq, 5);
  assert.equal(firstChild.status, "running");
  const after = summary(end.activity);
  assert.equal(after.subagents!.items[0].status, "completed");
  assert.equal(after.subagents!.items[0].tokens, 405);
  assert.equal(after.subagents!.items[1].status, "unknown");
  assert.equal(after.subagents!.items[1].step, undefined);
  assert.equal(after.completed, 0);
  assert.equal(after.failed, 0);
  assert.doesNotMatch(
    readFileSync(file, "utf8") + JSON.stringify(after),
    /private/,
  );
  const executor = track(file, undefined, clock - 500, clock, true)!;
  assert(executor.activity.gap && !executor.activity.subagents);
  // Settle without any new file writes.
  const last = track(
    file,
    copy,
    clock - 500,
    clock + 1001,
    false,
    false,
    "architect",
  )!;
  assert.equal(last.activity.subagents!.items[1].status, "running");
  assert.equal(
    track(file, last.activity, clock, clock + 1002, true, false, "architect")!
      .activity.subagents!.items[1].status,
    "unknown",
  );
  for (let i = 0; i < maxSubagents + 3; i++) agents.start("agent" + i);
  agents.abandon();
  const many = track(
    file,
    end.activity,
    clock,
    clock + 4,
    true,
    false,
    "architect",
  )!;
  assert.equal(many.activity.subagents!.items.length, maxSubagents);
  assert(many.activity.subagents!.truncated);
  assert(
    !many.activity.subagents!.items.some((row) => row.status === "running"),
  );
  assert(!many.activity.gap);
});

function priorAgents() {
  const old = nativeAgents(() => {});
  old.start("first", "worker", "private-first");
  old.start("second", "review", "private-second");
  const data = old.snapshot()!;
  assert.equal(data.length, 2);
  assert.doesNotMatch(JSON.stringify(data), /private/);
  return data;
}

test("Claude only reopens a recovered task on native revival evidence", (t) => {
  const { client, session, events, feed, updates } = harness(
    "claude",
    priorAgents(),
  );
  t.after(() => client.dispose?.());
  const task_id = "private-second";
  const send = (f: object) => feed({ session_id: session, ...f });
  const interrupted = {
    type: "system",
    subtype: "task_notification",
    status: "stopped",
    task_type: "local_agent",
    reason: "unfinished_at_resume",
    task_id,
    description: "private",
  };
  const tool = (id: string) =>
    send({
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id,
            name: "SendMessage",
            input: { to: task_id, message: "private" },
          },
        ],
      },
    });
  const receipt = (id: string, result: object, err = false) =>
    send({
      type: "user",
      message: {
        content: [{ type: "tool_result", tool_use_id: id, is_error: err }],
      },
      tool_use_result: result,
    });
  send({ ...interrupted, session_id: "foreign" });
  send({ ...interrupted, task_type: "local_bash" });
  send({ ...interrupted, parent_tool_use_id: "nested" });
  send({ ...interrupted, reason: "other" });
  assert.deepEqual(updates(), []);
  send(interrupted);
  send(interrupted);
  const orphan = {
    type: "result",
    origin: { kind: "task-notification" },
    num_turns: 0,
    result: "",
    usage: { output_tokens: 333 },
  };
  assert.equal(send(orphan), undefined);
  assert.equal(updates().length, 1);
  assert.equal(updates()[0].slot, 2);
  assert.equal(updates()[0].status, "unknown");
  assert.equal(updates()[0].previousSession, true);
  for (const subtype of ["task_started", "task_progress", "task_notification"])
    send({
      type: "system",
      task_id,
      task_type: "local_agent",
      subtype,
      run_id: "old",
      status: "completed",
      summary: "private",
      is_backgrounded: true,
      usage: { total_tokens: 55 },
    });
  assert(!events.some((e) => e.type === "background"));
  const proof = {
    success: true,
    resumedAgentId: task_id,
    revivedAgentId: task_id,
  };
  receipt("not-called", proof);
  tool("refused");
  receipt("refused", proof, true);
  tool("ambiguous");
  receipt("ambiguous", { ...proof, revivedAgentId: "other" });
  tool("delivered");
  receipt("delivered", { success: true });
  tool("message");
  assert.equal(updates().length, 1);
  const frame = {
    type: "system",
    task_id,
    tool_use_id: "message",
    run_id: "new",
    task_type: "local_agent",
  };
  send({ ...frame, subtype: "task_started", subagent_type: "reviewer" });
  receipt("message", { ...proof, status: "completed" });
  assert.equal(updates().at(-1)?.status, "running");
  assert.equal(updates().at(-1)?.role, "review");
  assert.equal(updates().at(-1)?.resumed, true);
  assert.equal(updates().at(-1)?.previousSession, undefined);
  send({
    ...frame,
    subtype: "task_progress",
    usage: { total_tokens: 211, tool_uses: 2 },
    last_tool_name: "Grep",
  });
  const count = updates().length;
  const done = { ...frame, subtype: "task_notification", status: "completed" };
  send({ ...done, run_id: "old" });
  send({ ...done, tool_use_id: "old" });
  send({ ...done, tool_use_id: undefined, run_id: undefined });
  send(interrupted);
  assert.equal(updates().length, count);
  assert.equal(updates().at(-1)?.step, "search");
  send(done);
  assert.equal(updates().at(-1)?.tokens, 211);
  assert.equal(updates().at(-1)?.status, "completed");
  tool("again");
  receipt("again", proof);
  assert.equal(updates().at(-1)?.status, "running");
  assert.equal(updates().at(-1)?.tokens, undefined);
  send({
    ...frame,
    subtype: "task_started",
    tool_use_id: "again",
    run_id: "next",
  });
  send(done);
  assert.equal(updates().at(-1)?.status, "running");
  send({
    ...done,
    tool_use_id: "again",
    run_id: "next",
    usage: { total_tokens: 31 },
  });
  assert.equal(updates().at(-1)?.tokens, 31);
  assert.equal(updates().at(-1)?.status, "completed");
  assert(updates().every((row) => row.slot === 2));
  assert(
    updates()
      .slice(1)
      .every((row) => !row.previousSession),
  );
  assert.doesNotMatch(JSON.stringify(events), /private/);
  const parent = send({
    ...orphan,
    user_message_uuids: ["one"],
    usage: { output_tokens: 7 },
  });
  assert(parent?.type === "reply");
  assert.deepEqual(parent.outcome.usage, { output_tokens: 7 });
});

test("native slot hints reserve bounded rows and never launch a child", () => {
  const slots = priorAgents();
  const agents = nativeAgents(() => {}, slots);
  assert.equal(agents.start("fresh")?.slot, 3);
  assert.equal(agents.start("old", undefined, "private-second")?.slot, 2);
  assert.equal(agents.start("another", undefined, "private-first")?.slot, 1);
  assert.equal(agents.start("next")?.slot, 4);
  assert.deepEqual(agents.snapshot(), slots);
  for (const invalid of [
    Array(maxSubagents + 1).fill(slots[0]),
    ["malformed", null],
  ]) {
    const other = nativeAgents(() => {}, invalid);
    assert.equal(other.snapshot(), undefined);
    assert.equal(other.start("fresh")?.slot, 1);
  }
});

test("Codex and AGY recover only known child handles on structured receipts", () => {
  for (const adapter of ["codex", "agy"]) {
    const events: Update[] = [];
    const agents = nativeAgents((e) => events.push(e), priorAgents());
    const id = "private-second";
    if (adapter === "codex") {
      const client = codexAgents(agents);
      const receive = (status: string) =>
        client.read(
          "item/completed",
          {
            threadId: "owner",
            turnId: "current",
            item: {
              type: "collabAgentToolCall",
              tool: "resumeAgent",
              senderThreadId: "owner",
              receiverThreadIds: [id, "foreign"],
              status,
              agentsStates: {
                [id]: { status: "running" },
                foreign: { status: "running" },
              },
            },
          },
          "owner",
          "current",
        );
      receive("failed");
      assert.equal(events.length, 0);
      receive("completed");
      client.read(
        "turn/completed",
        { threadId: id, turn: { id: "next", status: "completed" } },
        "owner",
        "current",
      );
    } else {
      const client = agyAgents(agents);
      const query = (toolCallId: string, status: string, child: string) => {
        client.read({
          toolCallId,
          sessionUpdate: "tool_call",
          name: "manage_subagents",
        });
        client.read({
          toolCallId,
          sessionUpdate: "tool_call_update",
          status,
          rawOutput: {
            subagents: [
              { conversationId: "foreign", status: child },
              { conversationId: id, status: child },
            ],
          },
        });
      };
      query("one", "failed", "running");
      assert.equal(events.length, 0);
      query("two", "completed", "running");
      query("three", "completed", "completed");
    }
    const rows = events.flatMap((e) =>
      e.type === "activity" && e.event.subagent && "slot" in e.event.subagent
        ? [e.event.subagent]
        : [],
    );
    assert(rows.every((r) => r.slot === 2));
    assert.equal(rows.at(-1)?.status, "completed", adapter);
    assert.equal(rows.at(-1)?.resumed, true);
    assert.doesNotMatch(JSON.stringify(events), /private|foreign/);
  }
});

test("a delayed unaddressed Claude run cannot settle a newer SendMessage revival", (t) => {
  const { client, feed, session, events, updates } = harness("claude");
  t.after(() => client.dispose?.());
  const send = (frame: object) => feed({ session_id: session, ...frame });
  const tool = (id: string, name: string) =>
    send({
      type: "assistant",
      message: { content: [{ type: "tool_use", id, name, input: {} }] },
    });
  const progress = (subtype: string, fields: object) =>
    send({
      type: "system",
      subtype,
      task_id: "child",
      task_type: "local_agent",
      ...fields,
    });
  const receipt = (id: string) =>
    send({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: id }] },
      tool_use_result: { success: true, resumedAgentId: "child" },
    });
  tool("create", "Agent");
  progress("task_started", { tool_use_id: "create", run_id: "old" });
  progress("task_notification", { run_id: "old", status: "completed" });
  tool("follow", "SendMessage");
  receipt("follow");
  assert.equal(updates().at(-1)?.status, "running");
  // The new run ID is not bound until the client addresses this call.
  progress("task_notification", {
    run_id: "old",
    status: "completed",
    usage: { total_tokens: 49 },
  });
  progress("task_progress", { run_id: "old", summary: "private" });
  assert.equal(updates().at(-1)?.status, "running");
  assert.equal(updates().at(-1)?.tokens, undefined);
  progress("task_started", { tool_use_id: "follow", run_id: "next" });
  progress("task_progress", {
    run_id: "next",
    last_tool_name: "Grep",
    summary: "Checking the answer",
  });
  assert.equal(captions(events).at(-1)?.text, "Checking the answer");
  progress("task_notification", { run_id: "next", status: "completed" });
  // Replayed tool and receipt pairs cannot open the retired task again.
  tool("another", "SendMessage");
  receipt("another");
  progress("task_started", { tool_use_id: "another", run_id: "third" });
  progress("task_notification", { run_id: "third", status: "completed" });
  tool("follow", "SendMessage");
  receipt("follow");
  assert.equal(updates().at(-1)?.status, "completed");
  assert.doesNotMatch(JSON.stringify(events), /private/);
});

test("Codex classifies fallback tools and distinguishes interrupted from missing receivers", () => {
  const events: Update[] = [];
  const agents = nativeAgents((e) => events.push(e));
  const listener = codexAgents(agents);
  const parent = (item: object) =>
    listener.read(
      "item/completed",
      { threadId: "root", turnId: "t", item },
      "root",
      "t",
    );
  const call = {
    type: "collabAgentToolCall",
    senderThreadId: "root",
    receiverThreadIds: ["a", "b"],
    status: "completed",
  };
  parent({ ...call, tool: "spawnAgent", id: "spawn" });
  for (const [type, step] of [
    ["webSearch", "search"],
    ["dynamicToolCall", "tool"],
    ["mcpToolCall", "tool"],
  ]) {
    for (const method of ["item/started", "item/completed"]) {
      listener.read(
        method,
        {
          threadId: "a",
          turnId: "work",
          item: {
            id: type,
            type,
            query: "private",
            arguments: { message: "private" },
          },
        },
        "root",
        "t",
      );
      assert.equal(
        agents.get("a")?.step,
        method === "item/started" ? step : undefined,
      );
      assert.equal(agents.get("b")?.step, undefined);
    }
  }
  parent({
    ...call,
    tool: "wait",
    id: "wait",
    agentsStates: { a: { status: "interrupted" }, b: { status: "notFound" } },
  });
  assert.equal(agents.get("a")?.status, "stopped");
  assert.equal(agents.get("b")?.status, "unknown");
  assert.deepEqual(captions(events), []);
  assert.doesNotMatch(JSON.stringify(events), /private/);
});

test("Codex rejects stale wait results and duplicate child tool starts across follow-ups", () => {
  const events: Update[] = [];
  const agents = nativeAgents((e) => events.push(e));
  const c = codexAgents(agents);
  const child = (method: string, p: object, turnId = "t") =>
    c.read(method, { threadId: "child", turnId, ...p }, "root", "work");
  const parent = (item: object, done = true) =>
    c.read(
      done ? "item/completed" : "item/started",
      { threadId: "root", turnId: "work", item },
      "root",
      "work",
    );
  parent({
    type: "subAgentActivity",
    id: "activity",
    kind: "started",
    agentThreadId: "child",
  });
  child("turn/started", { turn: { id: "t" } });
  child("turn/plan/updated", {
    plan: [{ step: "Checking messages", status: "inProgress" }],
  });
  child("turn/plan/updated", {
    plan: [{ step: "Checking messages", status: "completed" }],
  });
  assert.equal(captions(events).at(-1)?.text, "");
  const item = { type: "fileChange", id: "op" };
  child("item/started", { item });
  child("item/completed", { item });
  child("item/started", { item });
  assert.equal(agents.get("child")?.step, undefined);
  // A newer public message owns the progress field when a plan closes.
  child("turn/plan/updated", {
    plan: [{ step: "Next check", status: "inProgress" }],
  });
  const line = { id: "public", type: "agentMessage", phase: "commentary" };
  child("item/started", { item: line });
  child("item/completed", {
    item: { ...line, text: "Checking a newer result" },
  });
  child("turn/plan/updated", { plan: [] });
  assert.equal(captions(events).at(-1)?.text, "Checking a newer result");
  parent({
    type: "subAgentActivity",
    id: "peer",
    kind: "started",
    agentThreadId: "sibling",
  });
  const call = {
    type: "collabAgentToolCall",
    senderThreadId: "root",
    receiverThreadIds: ["child", "sibling"],
  };
  parent({ ...call, tool: "wait", id: "wait", status: "inProgress" }, false);
  parent({
    ...call,
    tool: "sendInput",
    id: "steer",
    status: "completed",
    agentsStates: { child: { status: "running" } },
  });
  assert.equal(agents.get("child")?.resumed, undefined);
  child("turn/started", { turn: { id: "next" } }, "next");
  parent({
    ...call,
    tool: "wait",
    id: "wait",
    status: "completed",
    agentsStates: {
      child: { status: "completed" },
      sibling: { status: "errored" },
    },
  });
  assert.equal(agents.get("sibling")?.status, "failed");
  assert.equal(agents.get("child")?.status, "running");
  child("item/started", { item }, "next");
  assert.equal(agents.get("child")?.step, "edit");
  child(
    "turn/completed",
    { turn: { id: "next", status: "completed" } },
    "next",
  );
  assert.equal(agents.get("child")?.status, "completed");
});
