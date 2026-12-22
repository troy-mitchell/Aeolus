import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { test } from "node:test";
import {
  activityLimits,
  emptyActivity,
  parseActivity,
  summary,
  type ActivityRecord,
} from "../src/contracts/activity.ts";
import { displayNote, validNote } from "../src/contracts/progress.ts";
import { apply, track } from "../src/modules/supervision/activity.ts";
import { activityWriter } from "../src/modules/supervision/writer.ts";
import { nativeAgents } from "../src/modules/architects/subagents.ts";

test("progress accepts only bounded plain public fields and canonical operations", () => {
  const parse = (note: unknown, kind = "architect.note") =>
    parseActivity(JSON.stringify({ v: 1, at: 10, seq: 1, kind, note }));
  for (const text of [
    "",
    " ",
    "raw \x1b[32m",
    "bad\u202e",
    "bad\ud800",
    "see ../src/input",
    "use /tmp/file",
    "git fetch https://example.com",
    "TOKEN=abcd",
    "Bearer xyz",
    "hello --password secret",
    '{"report":"opaque"}',
    "dev@example.com",
    "<tag>",
    "`tool`",
    "abc".repeat(5000),
  ]) {
    assert.equal(displayNote("progress", text), undefined);
    assert.equal(parse({ kind: "summary", text }), undefined);
  }
  for (const note of [
    null,
    undefined,
    false,
    [],
    {},
    { kind: "thinking", text: "hidden" },
    { kind: "progress", text: "line", raw: "hidden" },
    { kind: "progress", text: 1 },
    { kind: "title", text: "title" },
    { kind: "action", text: "git diff" },
    { kind: "action", slot: 1, text: "git diff hidden" },
    { kind: "plan", slot: 1, text: "child" },
    ...[null, 0, 65, 1.5, "3"].map((slot) => ({
      kind: "title",
      text: "build",
      slot,
    })),
  ])
    assert(!parse(note));
  assert(!parse({ kind: "progress", text: "update" }, "message.completed"));
  assert.deepEqual(displayNote("progress", "Reviewing `private-path` now", 1), {
    kind: "progress",
    slot: 1,
    text: "Reviewing … now",
  });
  assert.equal(displayNote("progress", "Review ```secret```"), undefined);
  assert.equal(displayNote("progress", "Review `unclosed"), undefined);
  assert.equal(displayNote("progress", "`data` `more data`"), undefined);
  const command = displayNote("action", "git diff private-file", 1);
  assert.deepEqual(command, { kind: "action", slot: 1, text: "git diff …" });
  assert(parse(command));
  for (const [kind, slot, limit] of [
    ["title", 64, 80],
    ["summary", 2, 120],
    ["progress", undefined, 200],
  ] as const) {
    const note = displayNote(kind, "🧭".repeat(400), slot)!;
    assert.equal([...note.text].length, limit);
    assert(note.text.endsWith("…"));
    assert(validNote(note) && parse(note));
    assert(!parse({ ...note, text: note.text + "x" }));
  }
});

test("notes preserve request, progress, quiet claims and the original tool tail", () => {
  const a = emptyActivity();
  const send = (record: Omit<ActivityRecord, "seq" | "at" | "v">) =>
    apply(a, { v: 1, seq: a.seq + 1, at: 10 + a.seq, ...record }, 1, 5000);
  send({ kind: "request.started" });
  a.review = { step: 0, through: 1, since: 10 };
  const update = {
    kind: "architect.note",
    note: displayNote("progress", "Testing input"),
  } as const;
  assert.deepEqual(send(update), { transition: false, progress: false });
  send(update);
  assert.equal(a.notes?.length, 1);
  assert.equal(a.review.through, a.seq);
  assert.equal(a.lastActivityAt, 10);
  assert.equal(a.lastProgressAt, undefined);
  assert.equal(summary(a).requestStartedAt, 10);
  send({ kind: "request.usage", tokens: { context: 1 } });
  assert.equal(a.timing?.modelMs, 3);
  for (let i = 0; i < 54; i++)
    send({ kind: "architect.note", note: displayNote("plan", "Check " + i) });
  assert.equal(Number(a.notes?.length), activityLimits.tail);
  assert(a.notesTruncated);
  assert(!a.gap);
  assert.deepEqual(a.tail, []);
  const view = summary(a);
  assert.equal(view.latest?.kind, "plan");
  assert.equal(view.latest?.seq, a.seq);
  const stale = a.seq;
  apply(a, { v: 1, seq: stale, at: 500, ...update }, 1, 5000);
  assert.equal(summary(a).latest?.kind, "plan");
});

test("a child ending during a tool does not imply the parent read the result", () => {
  const a = emptyActivity();
  const send = (record: Omit<ActivityRecord, "seq" | "at" | "v">) =>
    apply(a, { v: 1, seq: a.seq + 1, at: 40, ...record }, 1, 40);
  send({
    kind: "architect.note",
    note: displayNote("title", "Before the slot", 2),
  });
  send({ kind: "tool.started", tool: "read", operation: "open" });
  for (const slot of [2, 1])
    send({ kind: "subagent.update", subagent: { slot, status: "running" } });
  send({ kind: "subagent.update", subagent: { slot: 2, status: "completed" } });
  send({
    kind: "subagent.update",
    subagent: { slot: 2, status: "completed", tokens: 30 },
  });
  send({
    kind: "architect.note",
    note: displayNote("summary", "Late text", 2),
  });
  send({
    kind: "tool.ended",
    tool: "read",
    operation: "open",
    outcome: "succeeded",
  });
  assert.deepEqual(
    a.notes?.map((n) => n.kind),
    ["child", "child", "child"],
  );
  send({ kind: "tool.started", tool: "edit", operation: "next" });
  assert.equal(a.notes?.at(-1)?.kind, "continued");
  assert.equal(a.subagents?.items[0].status, "running");
  assert.equal(a.subagents?.items[1].summary, undefined);
  assert.equal(a.subagents?.items[1].title, undefined);
  assert.equal(a.completed, 1);
  assert.equal(a.open.length, 1);
});

test("successive live child turns withdraw transient captions even if the last end is missing", () => {
  const a = emptyActivity();
  const agents = nativeAgents((event) => {
    assert.equal(event.type, "activity");
    if (event.type !== "activity") return;
    const frame = parseActivity(
      JSON.stringify({ v: 1, seq: a.seq + 1, at: 12, ...event.event }),
    );
    assert(frame);
    apply(a, frame, 1, 30);
  });
  agents.start("child");
  agents.note("child", "title", "Review work");
  agents.update("child", { resumed: true, step: "command", tokens: 24 }, true);
  for (const mode of [true, "new-run"] as const) {
    agents.note("child", "progress", "Checking output");
    agents.note("child", "summary", "Checking reports");
    agents.note("child", "action", "cargo test");
    const row = () => a.subagents!.items[0];
    assert(row().summary && row().progress && row().action);
    // The next run has an identical state and step, with no intervening
    // completion. A heartbeat must not revive the superseded captions.
    agents.update(
      "child",
      { resumed: true, step: "command", status: "running" },
      mode,
    );
    agents.update("child", { tools: 1 });
    assert.equal(row().title, "Review work");
    assert.equal(row().summary, undefined);
    assert.equal(row().progress, undefined);
    assert.equal(row().action, undefined);
    assert.equal(row().tokens, mode === true ? 24 : undefined);
  }
  assert(!a.gap);
  assert.equal(a.lastProgressAt, undefined);
  assert.equal(a.notes?.length, 1);
});

test("child labels survive restart but ephemeral captions expire at settlement and restart", (t) => {
  const dir = mkdtempSync("/tmp/aeolus-progress-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = dir + "/attempt.activity";
  const writer = activityWriter(() => file);
  t.after(() => writer.close());
  const agents = nativeAgents((event) => {
    assert(event.type === "activity");
    writer.emit(event.event);
  });
  agents.start("id1");
  agents.start("id2");
  agents.note("id1", "title", "Run tests");
  agents.note("id1", "title", "Duplicate");
  agents.note("id1", "summary", "Compiling");
  agents.note("id1", "progress", "Running build");
  agents.note("id1", "action", "cargo test secret");
  agents.note("id2", "title", "Check the build");
  agents.note("id2", "title", "/private/key");
  agents.note("other", "summary", "Unrelated");
  agents.update("id1", { tokens: 50 });
  const now = Date.now() + 1;
  const first = track(
    file,
    undefined,
    1,
    now,
    false,
    false,
    "architect",
  )!.activity;
  const row = summary(first).subagents!.items[0];
  assert.equal(row.title, "Run tests");
  assert.equal(row.summary?.text, "Compiling");
  assert.equal(row.action, "cargo test …");
  assert.equal(row.progress?.text, "Running build");
  assert.equal(row.tokens, 50);
  assert.equal(first.subagents!.items[1].title, "Check the build");
  agents.update("id1", { status: "completed" });
  agents.note("id1", "summary", "Late text");
  agents.update("id1", { status: "running", resumed: true }, "new-run");
  const copy = JSON.parse(JSON.stringify(first));
  const second = track(
    file,
    copy,
    1,
    now + 1001,
    false,
    false,
    "architect",
  )!.activity;
  const resumed = summary(second).subagents!.items[0];
  assert.equal(resumed.title, "Run tests");
  assert.equal(resumed.status, "running");
  for (const key of ["tokens", "summary", "progress", "action"] as const)
    assert.equal(resumed[key], undefined);
  agents.note("id1", "summary", "Finishing");
  const end = track(
    file,
    second,
    1,
    now + 1002,
    true,
    false,
    "architect",
  )!.activity;
  assert.equal(end.subagents!.items[0].status, "unknown");
  assert.equal(end.subagents!.items[0].summary, undefined);
  assert.equal(row.status, "running");
  assert.doesNotMatch(
    readFileSync(file, "utf8"),
    /private|secret|Unrelated|Late text/,
  );
  const child = track(
    file,
    undefined,
    1,
    now,
    true,
    false,
    "executor",
  )!.activity;
  assert(child.gap && !child.subagents && !child.notes);
});
