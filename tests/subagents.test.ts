import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { test } from "node:test";
import { parseActivity, summary } from "../src/contracts/activity.ts";
import { maxSubagents } from "../src/contracts/subagents.ts";
import { nativeAgents } from "../src/modules/architects/subagents.ts";
import { activityWriter } from "../src/modules/supervision/writer.ts";
import { track } from "../src/modules/supervision/activity.ts";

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
