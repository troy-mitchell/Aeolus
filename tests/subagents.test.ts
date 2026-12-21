import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { parseActivity, summary } from "../src/contracts/activity.ts";
import { maxSubagents } from "../src/contracts/subagents.ts";
import { nativeAgents } from "../src/modules/architects/subagents.ts";
import { activityWriter } from "../src/modules/supervision/writer.ts";
import { track } from "../src/modules/supervision/activity.ts";
import { architect, type Update } from "../src/modules/architects/index.ts";
import { offNotice } from "../src/modules/delegation/setting.ts";
import { setup } from "./fixture.ts";

function harness(adapter: string) {
  const session = crypto.randomUUID();
  const client = architect({
    adapter,
    session,
    resume: false,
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

test("a live native row survives daemon restart and settles without an executor job", async (t) => {
  const f = await setup({
    modules: { mainstage: { enabled: false }, quota: { enabled: false } },
  });
  t.after(f.close);
  writeFileSync(
    f.dir + "/claude",
    String.raw`#!/usr/bin/env node
const fs=require("node:fs");
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
  const {uuid,session_id}=JSON.parse(line);
  const send=x=>console.log(JSON.stringify({...x,session_id}));
  send({type:"command_lifecycle",command_uuid:uuid,state:"started"});
  send({type:"assistant",message:{content:[{type:"tool_use",name:"Agent",id:"op",input:{prompt:"private task"}}]}});
  send({type:"system",subtype:"task_started",tool_use_id:"op",task_id:"hiddenChild",subagent_type:"explore"});
  send({type:"system",subtype:"task_progress",task_id:"hiddenChild",usage:{total_tokens:27,tool_uses:2},last_tool_name:"Read"});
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
    (s) => s.runs[0]?.activity?.subagents?.items[0]?.tokens === 27,
  );
  assert.equal(before.runs.length, 1);
  assert.equal(before.runs[0].status, "running");
  const path = "runs/" + runId + "/activity";
  const live = await f.api(path);
  assert.equal(live.summary.subagents.items[0].step, "read");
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

test("child activity only accepts bounded metadata in its own record", () => {
  const data = { slot: 1, role: "review", status: "running", step: "search" };
  const parse = (subagent: unknown, kind = "subagent.update") =>
    parseActivity(JSON.stringify({ v: 1, at: 4, seq: 3, kind, subagent }));
  assert(parse(data));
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
