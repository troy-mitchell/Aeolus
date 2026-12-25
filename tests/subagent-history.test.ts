import { test } from "node:test";
import assert from "node:assert/strict";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  emptyActivity,
  parseActivity,
  summary,
} from "../src/contracts/activity.ts";
import { nativeAgents } from "../src/modules/architects/subagents.ts";
import { claudeAgents } from "../src/modules/architects/claude/subagents.ts";
import {
  directory,
  restoredTitles,
} from "../src/modules/architects/claude/history.ts";
import { apply, track } from "../src/modules/supervision/activity.ts";
import { activityWriter } from "../src/modules/supervision/writer.ts";

const session = crypto.randomUUID();
function previous(task_id: string) {
  return {
    type: "system",
    subtype: "task_notification",
    task_id,
    session_id: session,
    task_type: "local_agent",
    reason: "unfinished_at_resume",
    status: "stopped",
    summary: "private prior report",
    usage: { total_tokens: 9999, tool_uses: 55 },
  };
}

test("restoring children is display-only until two of three are independently revived", (t) => {
  const root = mkdtempSync("/tmp/aeolus-history-");
  t.after(() => rmSync(root, { recursive: true }));
  const file = join(root, "sample.activity");
  const writer = activityWriter(() => file);
  t.after(() => writer.close());
  const agents = nativeAgents((event) => {
    assert.equal(event.type, "activity");
    writer.emit(event.event);
  });
  const signals: boolean[] = [];
  const read = claudeAgents(
    agents,
    session,
    (active) => signals.push(active),
    (id) => (id === "first" ? "Check earlier changes" : undefined),
  );
  writer.emit({ kind: "request.started" });
  const start = Date.now();
  const initial = track(
    file,
    undefined,
    start,
    start,
    false,
    true,
    "architect",
  )!.activity;
  initial.review = { step: 1, through: initial.seq, since: start };
  for (const id of ["first", "second", "third"]) read(previous(id));
  assert.deepEqual(signals, []);
  assert.equal(read.interruptible(), undefined);
  const stored = track(
    file,
    initial,
    start,
    start + 500,
    false,
    true,
    "architect",
  )!.activity;
  assert.equal(stored.request?.seq, stored.seq);
  assert.equal(stored.review?.through, stored.seq);
  assert.equal(stored.lastActivityAt, initial.lastActivityAt);
  assert.equal(stored.lastProgressAt, undefined);
  assert.equal(stored.notes, undefined);
  assert.equal(stored.subagents?.items.length, 3);
  const old = summary(stored);
  assert(
    old.subagents!.items.every(
      (r) =>
        r.previousSession &&
        r.status === "unknown" &&
        r.tokens === undefined &&
        r.tools === undefined,
    ),
  );
  assert.equal(old.subagents!.items[0].title, "Check earlier changes");
  assert.equal(old.requestStartedAt, start);
  assert.equal(old.latest, undefined);

  const send = (id: string) =>
    read({
      type: "assistant",
      message: { content: [{ type: "tool_use", name: "SendMessage", id }] },
    });
  const receipt = (id: string, target?: string) =>
    read({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: id }] },
      tool_use_result: { success: true, resumedAgentId: target },
    });
  send("delivery");
  receipt("delivery");
  send("wake-two");
  send("wake-three");
  receipt("wake-three", "third");
  read({
    type: "system",
    subtype: "task_started",
    task_type: "local_agent",
    task_id: "second",
    tool_use_id: "wake-two",
    run_id: "new-two",
    description: "New caption",
  });
  receipt("wake-two", "second");
  read(previous("second"));
  read({
    type: "system",
    subtype: "task_progress",
    task_id: "third",
    tool_use_id: "wake-three",
    run_id: "new-three",
    usage: { total_tokens: 21 },
  });
  assert.deepEqual(signals, [true, true]);
  const current = track(
    file,
    JSON.parse(JSON.stringify(stored)),
    start,
    start + 1000,
    false,
    true,
    "architect",
  )!.activity;
  assert.equal(current.gap, undefined);
  assert.deepEqual(
    current.subagents?.items.map((r) => [
      r.slot,
      r.previousSession,
      r.status,
      r.resumed,
      r.tokens,
    ]),
    [
      [1, true, "unknown", undefined, undefined],
      [2, undefined, "running", true, undefined],
      [3, undefined, "running", true, 21],
    ],
  );
  assert.equal(current.subagents?.items[1].title, "New caption");
  assert.deepEqual(
    current.notes?.map((n) => n.kind === "child" && n.slot),
    [3, 2],
  );
  assert.equal(old.subagents!.items[1].previousSession, true);
  const final = track(
    file,
    current,
    start,
    start + 2000,
    true,
    false,
    "architect",
  )!.activity;
  assert.deepEqual(
    final.subagents?.items.map((r) => [r.slot, r.previousSession, r.status]),
    [
      [1, true, "unknown"],
      [2, undefined, "unknown"],
      [3, undefined, "unknown"],
    ],
  );
  assert.doesNotMatch(JSON.stringify(final), /private|9999|wake-|new-three/);
});

test("an old notification cannot turn a current slot back into history", () => {
  const a = emptyActivity();
  const emit = (row: object) => {
    const event = parseActivity(
      JSON.stringify({
        v: 1,
        seq: a.seq + 1,
        at: a.seq + 1,
        kind: "subagent.update",
        subagent: row,
      }),
    );
    assert(event);
    apply(a, event, 1, 100);
  };
  const prior = { slot: 1, status: "unknown", previousSession: true };
  emit(prior);
  emit(prior);
  assert.equal(a.lastActivityAt, undefined);
  emit({ slot: 1, status: "running", resumed: true, tokens: 5 });
  emit(prior);
  assert.equal(summary(a).subagents!.items[0].tokens, 5);
  emit({ slot: 1, status: "completed", resumed: true, tokens: 6 });
  emit(prior);
  assert.deepEqual(summary(a).subagents!.items, [
    { slot: 1, status: "completed", resumed: true, tokens: 6, at: 5 },
  ]);
  assert.equal(a.notes?.length, 2);
  assert.equal(a.lastActivityAt, 5);
});

test("only a verified native project and session can supply the previous public title", (t) => {
  const root = mkdtempSync("/tmp/aeolus-previous-title-");
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = root;
  t.after(() => {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
    rmSync(root, { recursive: true });
  });
  const cwd = join(root, "a-b");
  const dir = directory(cwd);
  const parent = join(dir, session + ".jsonl");
  const side = join(dir, session, "subagents");
  mkdirSync(side, { recursive: true });
  const file = (id: string) => join(side, "agent-" + id + ".meta.json");
  const label = (id: string, description: string) =>
    writeFileSync(
      file(id),
      JSON.stringify({ description, model: "private", summary: "private" }),
    );
  label("native-a", "Check sample");
  const origin = { type: "user", sessionId: session, cwd };
  const read = (id = "native-a") => restoredTitles(cwd, session)(id);
  assert.equal(read(), undefined);
  for (const entry of [
    { ...origin, cwd: join(root, "a.b") },
    { ...origin, sessionId: "wrong" },
    { ...origin, isSidechain: true },
    { ...origin, isMeta: true },
  ]) {
    writeFileSync(parent, JSON.stringify(entry));
    assert.equal(read(), undefined);
  }
  writeFileSync(parent, "x".repeat(33000) + "\n" + JSON.stringify(origin));
  assert.equal(read(), undefined);
  writeFileSync(
    parent,
    JSON.stringify({ type: "queue-operation" }) +
      "\n" +
      JSON.stringify(origin) +
      "\n",
  );
  assert.equal(read(), "Check sample");
  assert.equal(read("../escape"), undefined);
  assert.equal(read("missing"), undefined);
  assert.equal(restoredTitles(cwd, "../other")("native-a"), undefined);
  // Nothing is left of a title that is only a credential.
  label("unsafe", "ghp_" + "aB3dE5fG7h".repeat(3));
  label("large", "x".repeat(9000));
  writeFileSync(file("partial"), "{");
  symlinkSync(file("native-a"), file("alias"));
  for (const name of ["unsafe", "large", "partial", "alias"])
    assert.equal(read(name), undefined);
  linkSync(file("native-a"), file("hardlink"));
  assert.equal(read(), undefined);
});
