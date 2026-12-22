import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import type { Update } from "../src/contracts/architect.ts";
import { architect } from "../src/modules/architects/index.ts";
import { setup } from "./fixture.ts";

async function background(t: TestContext) {
  const f = await setup({ timeoutMs: 60000 });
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
  const { runId, subjectId } = await f.follow("watch");
  const frames = () =>
    readFileSync(f.cwd + "/frames", "utf8")
      .trim()
      .split("\n")
      .map((x) => JSON.parse(x));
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
  return { ...f, frames, first, base, open, send };
}

test("interim replies leave native helpers live across restart, append and a second wave", async (t) => {
  const f = await background(t);
  await f.restart();
  f.open();
  const next = await f.send("next");
  const partial = await f.until(
    (s) => s.runs[0]?.activity?.subagents?.items?.[2]?.tokens === 50,
  );
  assert.equal(partial.inputs[0].status, "completed");
  assert.equal(partial.runs[0].attempt, f.first.attempt);
  f.open();
  const finish = await f.send("finish");
  const final = await f.until((s) => s.runs[0]?.status === "completed");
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
