import { test } from "node:test";
import assert from "node:assert/strict";
import fs, {
  appendFileSync,
  readFileSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import {
  activityLimits,
  emptyActivity,
  parseActivity,
  summary,
  type ActivityRecord,
} from "../src/contracts/activity.ts";
import {
  activityView,
  apply,
  ingest,
  track,
} from "../src/modules/supervision/activity.ts";
import extension, {
  operationId,
  requestError,
  toolName,
} from "../src/modules/executors/pi/activity.ts";

import { activityWriter } from "../src/modules/supervision/writer.ts";

const t0 = 1_893_456_000_000;
let next = 0;
const rec = (r: Partial<ActivityRecord> & Pick<ActivityRecord, "kind">) =>
  ({ v: 1, seq: ++next, at: t0 + next * 1000, ...r }) as ActivityRecord;

test("activity records reject unknown fields, values and unsafe text", () => {
  const ok = {
    v: 1,
    seq: 1,
    at: t0,
    kind: "tool.started",
    operation: "c1",
    tool: "bash",
    label: "Running command",
  };
  assert(parseActivity(JSON.stringify(ok)));
  for (const bad of [
    { ...ok, v: 2 },
    { ...ok, seq: 0 },
    { ...ok, seq: 1.5 },
    { ...ok, at: -1 },
    { ...ok, kind: "tool.progress" },
    { ...ok, extra: true },
    { ...ok, operation: undefined },
    { ...ok, tool: "rm -rf /" },
    { ...ok, label: "\u001b[31mred" },
    { ...ok, label: "x".repeat(81) },
    { ...ok, label: "token=secret\nnext" },
    { ...ok, outcome: "succeeded" },
    { v: 1, seq: 1, at: t0, kind: "tool.ended", operation: "c1", tool: "bash" },
    { v: 1, seq: 1, at: t0, kind: "request.failed" },
    { v: 1, seq: 1, at: t0, kind: "request.failed", error: "unknown" },
    { v: 1, seq: 1, at: t0, kind: "request.started", tool: "bash" },
    { v: 1, seq: 1, at: t0, kind: "session.started", session: "../x" },
    { v: 1, seq: 1, at: t0, kind: "message.completed", label: "Done" },
  ])
    assert.equal(
      parseActivity(JSON.stringify(bad)),
      undefined,
      JSON.stringify(bad),
    );
  assert.equal(parseActivity("[1]"), undefined);
  assert.equal(parseActivity("{"), undefined);
  assert.equal(
    parseActivity(JSON.stringify({ ...ok, operation: "x".repeat(2000) })),
    undefined,
  );
});

test("background command samples are bounded, architect-only and independent of progress", (t) => {
  const frame = {
    v: 1,
    seq: 1,
    at: t0,
    kind: "background.commands",
    backgroundCommands: 2,
  };
  const parse = (changes: object) =>
    parseActivity(JSON.stringify({ ...frame, ...changes }));
  for (const count of [0, 1, activityLimits.open])
    assert(parse({ backgroundCommands: count }));
  for (const count of [
    null,
    undefined,
    false,
    "1",
    -1,
    1.2,
    activityLimits.open + 1,
  ])
    assert(!parse({ backgroundCommands: count }));
  for (const extra of [
    { task: "private" },
    { operation: "name" },
    { tool: "bash" },
    { label: "Bash" },
    { kind: "request.started" },
    { kind: "message.completed" },
  ])
    assert(!parse(extra));
  const folder = mkdtempSync(join(tmpdir(), "command-sample-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, "activity");
  writeFileSync(path, JSON.stringify(frame) + "\n");
  const executor = ingest(path, undefined, t0, t0);
  assert(executor.activity.gap);
  assert.equal(summary(executor.activity).backgroundCommands, undefined);
  const initial = track(path, undefined, t0, t0, false, false, "architect")!;
  assert.equal(summary(initial.activity).backgroundCommands, 2);
  assert.equal(initial.progress, false);
  const ended = track(
    path,
    initial.activity,
    t0,
    t0 + 1,
    true,
    false,
    "architect",
  )!;
  assert.equal(summary(ended.activity).backgroundCommands, undefined);
  assert.equal(ended.activity.completed, 0);
  assert.equal(ended.activity.failed, 0);
  assert.equal(ended.activity.lastProgressAt, undefined);
  appendFileSync(path, JSON.stringify({ ...frame, seq: 3 }) + "\n");
  const gap = ingest(
    path,
    initial.activity,
    t0,
    t0 + 2,
    undefined,
    false,
    "architect",
  );
  assert(gap.activity.gap);
  assert.equal(summary(gap.activity).backgroundCommands, undefined);
});

test("parallel background updates preserve a model request and cannot renew a quiet interval by replay", () => {
  const a = emptyActivity();
  next = 0;
  const step = (r: ActivityRecord) => apply(a, r, t0, t0 + 10000);
  step(rec({ kind: "request.started" }));
  const start = a.request?.at;
  step(rec({ kind: "background.commands", backgroundCommands: 1 }));
  const since = a.lastActivityAt!;
  a.review = { step: 0, through: 2, since };
  step(rec({ kind: "background.commands", backgroundCommands: 1 }));
  assert.equal(a.lastActivityAt, since);
  assert.equal(a.review.through, 3);
  assert.equal(summary(a).requestStartedAt, start);
  step(rec({ kind: "background.commands", backgroundCommands: 0 }));
  assert.equal(summary(a).backgroundCommands, undefined);
  assert.equal(summary(a).requestStartedAt, start);
  assert.equal(a.lastProgressAt, undefined);
  assert.equal(a.open.length, 0);
  step(rec({ kind: "request.usage", tokens: { context: 12, output: 4 } }));
  assert.equal(a.timing?.tokens?.samples, 1);
  assert.equal(a.timing?.modelMs, 4000);
  assert.equal(a.timing?.toolMs, 0);
});

test("overlapping tools close independently and each distinct result is progress once", () => {
  const a = emptyActivity();
  next = 0;
  apply(
    a,
    rec({ kind: "tool.started", operation: "a", tool: "bash" }),
    t0,
    t0 + 1e6,
  );
  apply(
    a,
    rec({ kind: "tool.started", operation: "b", tool: "read" }),
    t0,
    t0 + 1e6,
  );
  assert.equal(a.open.length, 2);
  const end = rec({
    kind: "tool.ended",
    operation: "b",
    tool: "read",
    outcome: "succeeded",
  });
  const first = apply(a, end, t0, t0 + 1e6);
  assert(first.progress);
  assert.deepEqual(
    a.open.map((o) => o.operation),
    ["a"],
  );
  // A duplicate or stale frame changes nothing.
  const before = structuredClone(a);
  assert.deepEqual(apply(a, end, t0, t0 + 1e6), {
    transition: false,
    progress: false,
  });
  assert.deepEqual(a, before);
  assert.equal(summary(a).current?.tool, "bash");
  assert.equal(a.lastProgressAt, end.at);
  // Two genuine invocations of the same tool keep separate IDs.
  apply(
    a,
    rec({ kind: "tool.started", operation: "c", tool: "bash" }),
    t0,
    t0 + 1e6,
  );
  assert.equal(a.open.length, 2);
});

test("a request timeout followed by a retry is shown as recovered only after useful work", () => {
  const a = emptyActivity();
  next = 0;
  apply(a, rec({ kind: "request.started" }), t0, t0 + 1e6);
  apply(a, rec({ kind: "request.failed", error: "timeout" }), t0, t0 + 1e6);
  // A failure alone is not a retry. A cancelled request never retries.
  assert.equal(summary(a).retry, undefined);
  apply(a, rec({ kind: "request.started" }), t0, t0 + 1e6);
  assert.equal(a.retries, 1);
  assert.equal(summary(a).retry, "retrying");
  const progress = a.lastProgressAt;
  apply(a, rec({ kind: "message.completed" }), t0, t0 + 1e6);
  assert.equal(summary(a).retry, "recovered");
  assert.notEqual(a.lastProgressAt, progress);
  // An aborted request with no new request is not shown as retrying.
  const aborted = emptyActivity();
  next = 0;
  apply(aborted, rec({ kind: "request.started" }), t0, t0 + 1e6);
  apply(
    aborted,
    rec({ kind: "request.failed", error: "aborted" }),
    t0,
    t0 + 1e6,
  );
  assert.equal(summary(aborted).retry, undefined);
});

test("repeated identical failures and heartbeats cannot sustain the progress clock", () => {
  const a = emptyActivity();
  next = 0;
  const progress: (number | undefined)[] = [];
  for (let n = 0; n < 6; n++) {
    // Pi sends a model request between tool calls. A turn that only asks
    // for tools writes no message record.
    apply(a, rec({ kind: "request.started" }), t0, t0 + 1e7);
    apply(
      a,
      rec({ kind: "tool.started", operation: "f" + n, tool: "bash" }),
      t0,
      t0 + 1e7,
    );
    apply(
      a,
      rec({
        kind: "tool.ended",
        operation: "f" + n,
        tool: "bash",
        outcome: "failed",
      }),
      t0,
      t0 + 1e7,
    );
    progress.push(a.lastProgressAt);
  }
  assert.equal(
    progress[3],
    progress[5],
    "a fourth identical failure advanced progress",
  );
  assert.notEqual(progress[1], progress[2]);
  // Requests alone are activity, not progress.
  const last = a.lastProgressAt;
  for (let n = 0; n < 5; n++)
    apply(a, rec({ kind: "request.started" }), t0, t0 + 1e7);
  assert.equal(a.lastProgressAt, last);
  assert(a.lastActivityAt! > last!);
});

test("clock values are clamped to the attempt start and the daemon observation", () => {
  const a = emptyActivity();
  apply(a, { v: 1, seq: 1, at: 1, kind: "message.completed" }, t0, t0 + 10);
  assert.equal(a.lastProgressAt, t0);
  apply(
    a,
    { v: 1, seq: 2, at: t0 * 2, kind: "message.completed" },
    t0,
    t0 + 10,
  );
  assert.equal(a.lastProgressAt, t0 + 10);
});

test("ingest consumes complete lines, marks gaps and never follows links", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aeolus-activity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "a.activity");
  const line = (r: object) => JSON.stringify({ v: 1, at: t0 + 5, ...r }) + "\n";
  writeFileSync(
    file,
    line({ seq: 1, kind: "tool.started", operation: "x", tool: "bash" }) +
      '{"v":1,"seq":2',
  );
  let out = ingest(file, undefined, t0, t0 + 100);
  assert(out.changed && out.transition);
  assert.equal(out.activity.seq, 1);
  const offset = out.activity.offset;
  appendFileSync(
    file,
    ',"at":1,"kind":"message.completed"}\n' +
      "garbage\n" +
      line({ seq: 4, kind: "message.completed" }),
  );
  out = ingest(file, out.activity, t0, t0 + 100);
  assert(out.activity.offset > offset);
  assert.equal(out.activity.seq, 4);
  assert(out.activity.gap, "malformed line or skipped sequence left no gap");
  assert(out.activity.tail.some((r) => r.kind === "gap"));
  // A shrunk file is incomplete evidence, never completion.
  writeFileSync(file, "");
  out = ingest(file, out.activity, t0, t0 + 100);
  assert(out.activity.gap);
  // The link target has valid records, so only O_NOFOLLOW keeps them out.
  const target = join(dir, "target.activity");
  writeFileSync(target, line({ seq: 1, kind: "message.completed" }));
  assert.equal(ingest(target, undefined, t0, t0 + 1).changed, true);
  const link = join(dir, "link.activity");
  symlinkSync(target, link);
  assert.equal(ingest(link, undefined, t0, t0 + 1).changed, false);
  assert.equal(
    ingest(join(dir, "missing"), undefined, t0, t0 + 1).changed,
    false,
  );
});

test("a burst is consumed in bounded slices with a bounded tail and open set", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aeolus-activity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "a.activity");
  let body = "";
  for (let n = 1; n <= 3000; n++)
    body +=
      JSON.stringify({
        v: 1,
        seq: n,
        at: t0 + n,
        kind: "tool.started",
        operation: "op" + n,
        tool: "bash",
      }) + "\n";
  writeFileSync(file, body);
  let out = ingest(file, undefined, t0, t0 + 1e6);
  assert(
    out.activity.offset < body.length,
    "one slice consumed the entire burst",
  );
  for (let n = 0; n < 100 && out.activity.offset < body.length; n++)
    out = ingest(file, out.activity, t0, t0 + 1e6);
  assert.equal(out.activity.seq, 3000);
  assert.equal(out.activity.open.length, activityLimits.open);
  assert.equal(out.activity.tail.length, activityLimits.tail);
  assert(JSON.stringify(out.activity).length < 16000);
});

test("the Pi extension writes only names, fixed labels and identifiers", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aeolus-activity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "a.activity");
  const handlers = new Map<string, (event: any, ctx: any) => unknown>();
  extension({
    registerFlag() {},
    getFlag: (name) => (name === "aeolus-activity" ? file : undefined),
    on: (name, f) => void handlers.set(name, f),
  });
  const ctx = { sessionManager: { getSessionId: () => "session-1" } };
  const fire = (name: string, event: object) => handlers.get(name)!(event, ctx);
  fire("session_start", { reason: "startup" });
  fire("before_provider_request", {
    payload: { messages: ["AEOLUS_TEST_SECRET=private"] },
  });
  fire("message_end", {
    message: {
      role: "assistant",
      stopReason: "error",
      errorMessage: "Request timed out.",
    },
  });
  fire("agent_end", { willRetry: true });
  fire("tool_execution_start", {
    toolCallId: "call|fc 1",
    toolName: "bash",
    args: { command: "cat /home/user/.ssh/id_rsa; export TOKEN=abc" },
  });
  fire("tool_execution_end", {
    toolCallId: "call|fc 1",
    toolName: "bash",
    isError: false,
    result: { content: [{ text: "\u001b[2Jsecret output" }] },
  });
  fire("message_end", { message: { role: "user" } });
  fire("message_end", {
    message: { role: "assistant", stopReason: "toolUse" },
  });
  fire("message_end", {
    message: { role: "assistant", stopReason: "length", content: "private" },
  });
  fire("message_end", { message: { role: "assistant", stopReason: "stop" } });
  fire("session_shutdown", {});
  fire("tool_execution_start", { toolCallId: "late", toolName: "bash" });
  const raw = readFileSync(file, "utf8");
  for (const leaked of [
    "secret",
    "id_rsa",
    "TOKEN",
    "/home",
    "\u001b",
    "private",
    "call|fc",
  ])
    assert(!raw.includes(leaked), "leaked " + JSON.stringify(leaked));
  const records = raw
    .trim()
    .split("\n")
    .map((l) => parseActivity(l)!);
  assert(records.every(Boolean), raw);
  assert.deepEqual(
    records.map((r) => r.kind),
    [
      "session.started",
      "request.started",
      "request.failed",
      "retry.scheduled",
      "tool.started",
      "tool.ended",
      "request.failed",
      "message.completed",
    ],
  );
  assert.deepEqual(
    records.map((r) => r.seq),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
  assert.equal(records[0].session, "session-1");
  assert.equal(records[2].error, "timeout");
  assert.equal(records[6].error, "output_limit");
  assert.equal(records[4].operation, records[5].operation);
  assert.equal(records[4].label, "Running command");
});

test("tool names, operation IDs and request errors are normalized", () => {
  assert.equal(toolName("mcp__srv__tool"), "tool");
  assert.equal(toolName("a b\u001b"), "tool");
  assert.equal(toolName(undefined), "tool");
  assert.match(operationId("x".repeat(200)), /^h[0-9a-f]{40}$/);
  assert.equal(operationId("call_1"), "call_1");
  assert.equal(requestError("Request timed out."), "timeout");
  assert.equal(requestError("500 internal"), "provider");
  assert.equal(requestError(undefined), "other");
});

test("the extension stops at the file limit with one overflow record", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aeolus-activity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "a.activity");
  const handlers = new Map<string, (event: any, ctx: any) => unknown>();
  extension({
    registerFlag() {},
    getFlag: (name) => (name === "aeolus-activity" ? file : undefined),
    on: (name, f) => void handlers.set(name, f),
  });
  for (let n = 0; n < 20000; n++)
    handlers.get("tool_execution_start")!(
      { toolCallId: "c" + n, toolName: "bash" },
      {},
    );
  const raw = readFileSync(file, "utf8");
  assert(Buffer.byteLength(raw) <= activityLimits.file);
  const lines = raw.trim().split("\n");
  assert.equal(parseActivity(lines.at(-1)!)?.kind, "overflow");
  assert.equal(lines.filter((l) => l.includes("overflow")).length, 1);
  handlers.get("session_shutdown")!({}, {});
  for (let i = 0; i < 10; i++) {
    extension({
      registerFlag() {},
      getFlag: (name) => (name === "aeolus-activity" ? file : undefined),
      on: (name, f) => void handlers.set(name, f),
    });
    handlers.get("before_provider_request")!({}, {});
    handlers.get("session_shutdown")!({}, {});
  }
  assert.equal(readFileSync(file, "utf8"), raw);
});

test("activity is written at most once per second and drained fully at settlement", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aeolus-track-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "a.activity");
  const line = (r: object) => appendFileSync(file, JSON.stringify(r) + "\n");
  line({ v: 1, seq: 1, at: t0, kind: "request.started" });
  // The first update is always written.
  const first = track(file, undefined, t0, t0 + 10)!;
  assert(first.activity.offset > 0);
  assert.equal(first.activity.persistedAt, t0 + 10);
  line({
    v: 1,
    seq: 2,
    at: t0 + 20,
    kind: "tool.started",
    operation: "c1",
    tool: "bash",
  });
  // Even a tool start waits for the interval, because each write is an event.
  assert.equal(track(file, first.activity, t0, t0 + 500), undefined);
  // The same bytes are read again from the stored offset later.
  const later = track(file, first.activity, t0, t0 + 1010)!;
  assert.equal(later.activity.open.length, 1);
  assert.equal(later.activity.seq, 2);
  // Nothing new is nothing to write.
  assert.equal(track(file, later.activity, t0, t0 + 5000), undefined);
  // A backlog larger than one slice is drained completely at settlement.
  let seq = 2;
  let backlog = "";
  for (let n = 0; n < 1500; n++) {
    backlog +=
      JSON.stringify({
        v: 1,
        seq: ++seq,
        at: t0 + 25,
        kind: "tool.started",
        operation: "op" + n,
        tool: "bash",
      }) + "\n";
    backlog +=
      JSON.stringify({
        v: 1,
        seq: ++seq,
        at: t0 + 30,
        kind: "tool.ended",
        operation: "op" + n,
        tool: "bash",
        outcome: "succeeded",
      }) + "\n";
  }
  appendFileSync(file, backlog);
  assert(backlog.length > 64 * 1024 * 2);
  const final = track(file, later.activity, t0, t0 + 5010, true)!;
  assert.equal(final.activity.seq, seq);
  assert.equal(final.activity.completed, 1500);
  assert.equal(final.progress, true);
  assert.equal(final.activity.offset, readFileSync(file).length);
});

test("a FIFO at the activity path never blocks the daemon", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aeolus-fifo-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fifo = join(dir, "a.activity");
  execFileSync("mkfifo", [fifo]);
  const started = Date.now();
  assert.equal(ingest(fifo, undefined, t0, t0 + 1).changed, false);
  assert.equal(track(fifo, undefined, t0, t0 + 1, true), undefined);
  assert(Date.now() - started < 1000);
});

test("a recreated extension continues the sequence of the same attempt file", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aeolus-resume-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "a.activity");
  const load = () => {
    const handlers = new Map<string, (event: any, ctx: any) => unknown>();
    extension({
      registerFlag() {},
      getFlag: (name) => (name === "aeolus-activity" ? file : undefined),
      on: (name, f) => void handlers.set(name, f),
    });
    return (name: string, event: object) =>
      handlers.get(name)!(event, { sessionManager: {} });
  };
  const first = load();
  first("before_provider_request", {});
  first("message_end", { message: { role: "assistant", stopReason: "stop" } });
  // Pi recreates extensions on reload or a session switch.
  const second = load();
  second("before_provider_request", {});
  const state = ingest(file, undefined, t0, Date.now() + 1000).activity;
  assert.equal(state.seq, 3);
  assert.equal(state.gap, undefined);
});

test("only an architect's file can name a command, and the daemon masks it", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aeolus-labels-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "a.activity");
  const read = (source: "executor" | "architect", labels: string[]) => {
    writeFileSync(
      file,
      labels
        .map(
          (label, i) =>
            JSON.stringify({
              v: 1,
              seq: i + 1,
              at: t0,
              kind: "tool.started",
              operation: "op" + i,
              tool: i ? "bash" : "custom_tool",
              label,
            }) + "\n",
        )
        .join(""),
    );
    const { activity } = track(file, undefined, t0, t0, false, false, source)!;
    return [activity.open.map((o) => o.label), activity.gap];
  };
  const labels = ["Deleting everything", "Deleting everything"];
  assert.deepEqual(read("executor", labels), [
    ["Running tool", "Running command"],
    undefined,
  ]);
  // Paths and markup in an executor's label make the record invalid.
  const path = "cat /home/user/.ssh/id_rsa";
  assert.deepEqual(read("executor", ["x", path]), [["Running tool"], true]);
  // Older workers wrote a closed list of names. The others are of a newer one.
  assert.deepEqual(
    read("architect", ["x", path, "git fetch …", "Bash", "API_TOKEN=ab ls"]),
    [
      ["Running tool", path, "git fetch …", "Bash", "API_TOKEN=*** ls"],
      undefined,
    ],
  );
  assert.deepEqual(read("architect", ["x", "one\ntwo"]), [
    ["Running tool"],
    true,
  ]);
});

test("duplicate operation results cannot advance the clock after restart", () => {
  const a = emptyActivity();
  const event = { v: 1, operation: "call", tool: "bash", at: t0 } as const;
  apply(a, { ...event, seq: 1, kind: "tool.started" }, t0, t0);
  const end = {
    ...event,
    seq: 2,
    kind: "tool.ended",
    outcome: "succeeded",
  } as const;
  apply(a, end, t0, t0);
  const restored = JSON.parse(JSON.stringify(a));
  assert(
    !apply(restored, { ...end, seq: 3, at: t0 + 5000 }, t0, t0 + 5000).progress,
  );
  assert.equal(restored.completed, 1);
  assert.equal(restored.lastProgressAt, t0);
  assert(
    !apply(restored, { ...end, operation: "unknown", seq: 4 }, t0, t0 + 5000)
      .progress,
  );
  assert(restored.gap);
});

test("a short torn line is pending until settlement, then marks a gap", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aeolus-torn-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "a.activity");
  writeFileSync(file, '{"v":1');
  assert.equal(track(file, undefined, t0, t0), undefined);
  const settled = track(file, undefined, t0, t0, true)!;
  assert(settled.activity.gap);
  assert(!settled.progress);
  assert.equal(track(file, settled.activity, t0, t0, true), undefined);
});

test("the daemon enforces the byte ceiling even if the producer keeps writing", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aeolus-ceiling-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "a.activity");
  const late =
    JSON.stringify({ v: 1, seq: 1, at: t0, kind: "message.completed" }) + "\n";
  writeFileSync(file, "x".repeat(activityLimits.file - 1) + "\n" + late);
  const out = track(file, undefined, t0, t0, true)!;
  assert(out.activity.gap && out.activity.overflow);
  assert.equal(out.activity.offset, activityLimits.file);
  assert(!out.progress);
  appendFileSync(file, late);
  assert.equal(track(file, out.activity, t0, t0, true), undefined);
  writeFileSync(
    file,
    JSON.stringify({ v: 1, seq: 1, at: t0, kind: "overflow" }) +
      "\n" +
      late.replace('"seq":1', '"seq":2'),
  );
  assert(!track(file, undefined, t0, t0, true)!.progress);
});

test("unknown tool and unbound session identifiers never reach activity views", () => {
  const secret = "SENSITIVE-SYNTHETIC-IDENTIFIER";
  const a = emptyActivity();
  apply(
    a,
    { v: 1, seq: 1, at: t0, kind: "session.started", session: secret },
    t0,
    t0,
  );
  apply(
    a,
    {
      v: 1,
      seq: 2,
      at: t0,
      kind: "tool.started",
      operation: "o",
      tool: secret,
    },
    t0,
    t0,
  );
  const projection = summary(a);
  assert.equal(projection.current?.tool, "tool");
  const db = {
    run: () => ({
      id: "child",
      parent: "parent",
      attempt: "attempt",
      activity: projection,
      executorSession: "expected",
    }),
    subject: () => ({}),
    get: () => ({ activity: a }),
  } as unknown as Parameters<typeof activityView>[0];
  const view = activityView(db, "child")!;
  assert(!JSON.stringify(view).includes(secret));
  assert.equal(view.tail.at(-1)?.tool, "tool");
  apply(
    a,
    { v: 1, seq: 3, at: t0, kind: "session.started", session: "expected" },
    t0,
    t0,
  );
  assert(a.gap);
});

test("previously consumed evidence disappearing before settlement leaves a gap", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aeolus-evidence-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "events");
  writeFileSync(
    file,
    JSON.stringify({
      v: 1,
      seq: 1,
      at: t0,
      kind: "session.started",
      session: "bound-id",
    }) + "\n",
  );
  const before = track(file, undefined, t0, t0)!.activity;
  rmSync(file);
  for (const path of [file, dir]) {
    const after = track(path, before, t0, t0 + 1, true)!;
    assert(after.activity.gap);
    assert.equal(track(path, after.activity, t0, t0 + 2, true), undefined);
  }
});

test("the extension refuses a substituted session before sending a provider request", () => {
  const module = new URL(
    "../src/modules/executors/pi/activity.ts",
    import.meta.url,
  );
  for (const id of ["expected", "unexpected", undefined]) {
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import extension from ${JSON.stringify(module.href)};
      let before;
      extension({ registerFlag(){}, getFlag: (key) => key === "aeolus-resume" ? "expected" : undefined,
        on: (key, callback) => { if (key === "before_provider_request") before = callback; } });
      before({}, {sessionManager:{getSessionId:()=>${JSON.stringify(id)}}});
      process.stdout.write("sent");`,
      ],
      { encoding: "utf8" },
    );
    assert.equal(result.status, id === "expected" ? 0 : 78, result.stderr);
    assert.equal(result.stdout, id === "expected" ? "sent" : "");
  }
});

test("model wait is scoped to one observed request and cannot extend the progress deadline", () => {
  next = 0;
  const a = emptyActivity();
  const send = (
    event: Partial<ActivityRecord> & Pick<ActivityRecord, "kind">,
  ) => apply(a, rec(event), t0, t0 + 600000);
  assert.equal(summary(a).requestStartedAt, undefined);
  assert.equal(send({ kind: "request.started" }).progress, false);
  assert.equal(summary(a).requestStartedAt, t0 + 1000);
  const saved = JSON.parse(JSON.stringify(a));
  assert.equal(summary(saved).requestStartedAt, t0 + 1000);
  saved.seq++;
  assert.equal(summary(saved).requestStartedAt, undefined);
  send({ kind: "request.failed", at: t0 + 301000, error: "timeout" });
  assert.equal(summary(a).requestStartedAt, undefined);
  assert(summary(a).requestTimedOut);
  assert.equal(summary(a).retry, undefined);
  send({ kind: "request.started", at: t0 + 302000 });
  assert.equal(summary(a).requestStartedAt, t0 + 302000);
  assert.equal(summary(a).retry, "retrying");
  send({ kind: "request.failed", at: t0 + 303000, error: "timeout" });
  assert.equal(summary(a).retry, undefined);
  send({ kind: "request.started", at: t0 + 304000 });
  send({ kind: "tool.started", at: t0 + 305000, operation: "t", tool: "bash" });
  assert.equal(summary(a).requestStartedAt, undefined);
  assert.equal(summary(a).lastProgressAt, undefined);
  send({
    kind: "tool.ended",
    at: t0 + 306000,
    operation: "t",
    tool: "bash",
    outcome: "succeeded",
  });
  assert.equal(summary(a).retry, "recovered");
  send({ kind: "request.started", at: t0 + 700000 });
  assert.equal(summary(a).requestStartedAt, t0 + 600000);
  send({ kind: "message.completed", at: t0 + 700001 });
  assert.equal(summary(a).requestStartedAt, undefined);
  send({ kind: "request.started" });
  send({ kind: "overflow" });
  assert.equal(summary(a).requestStartedAt, undefined);
});

test("request timing charges parallel tools once, resumes and freezes at a gap", () => {
  let a = emptyActivity();
  next = 0;
  const send = (e: Partial<ActivityRecord> & Pick<ActivityRecord, "kind">) =>
    apply(a, rec(e), t0, t0 + 30000);
  send({ kind: "session.started" });
  assert.equal(summary(a).timing, undefined);
  send({ kind: "request.started" });
  send({ kind: "request.failed", error: "timeout" });
  send({ kind: "retry.scheduled" });
  send({ kind: "request.started" });
  send({ kind: "tool.started", operation: "a", tool: "read" });
  send({ kind: "tool.started", operation: "b", tool: "read" });
  a = JSON.parse(JSON.stringify(a));
  send({ kind: "tool.ended", operation: "a", tool: "read", outcome: "failed" });
  send({
    kind: "tool.ended",
    operation: "b",
    tool: "read",
    outcome: "succeeded",
  });
  send({ kind: "request.started" });
  send({ kind: "message.completed" });
  const expected = {
    requests: 3,
    modelMs: 3000,
    toolMs: 3000,
    betweenMs: 3000,
  };
  assert.deepEqual(summary(a).timing, expected);
  send({ kind: "request.started", at: t0 });
  assert.deepEqual(summary(a).timing, { ...expected, requests: 4 });
  next++;
  send({ kind: "request.started" });
  assert(a.gap);
  assert.deepEqual(summary(a).timing, { ...expected, requests: 4 });
});

test("Pi detects repeated failed inputs and large writes without storing arguments or hashes", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aeolus-activity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "test.activity");
  const handlers = new Map<string, (event: any, ctx: any) => unknown>();
  extension({
    registerFlag() {},
    getFlag: (name) => (name === "aeolus-activity" ? file : undefined),
    on: (name, f) => void handlers.set(name, f),
  });
  let id = 0;
  const fire = (name: string, event: object) =>
    handlers.get(name)!(event, { cwd: dir });
  function call(
    toolName: string,
    args: object,
    isError: boolean,
    reason?: string,
  ) {
    const info = { toolCallId: "t" + ++id, toolName };
    fire("tool_execution_start", { ...info, args });
    fire("tool_execution_end", {
      ...info,
      isError,
      result: reason
        ? { content: [{ type: "text", text: reason }] }
        : undefined,
    });
  }
  const first = { path: "private.txt", content: "x".repeat(8192) };
  call("write", first, true, "private rule");
  call("read", { path: "AGENTS.md" }, false);
  call(
    "write",
    { ...first, content: first.content + "!" },
    true,
    "private rule",
  );
  call("write", { path: "unrelated", content: "a" }, true, "private rule");
  call("write", { path: "unrelated", content: "b" }, true, "private error");
  call("write", { path: "unrelated", content: "c" }, false);
  call("write", { path: "unrelated", content: "d" }, true, "private error");
  call("write", { path: "other.txt", content: first.content }, false);
  call("write", { path: "./private.txt", content: "y".repeat(8200) }, false);
  call("write", { path: first.path, content: "z".repeat(8191) }, false);
  call("bash", { command: "private-a" }, true);
  call("bash", { command: "private-b" }, true);
  call("bash", { command: "private-a" }, true);
  call("bash", { command: "private-a" }, false);
  call("bash", { command: "private-a" }, true);
  fire("session_shutdown", {});
  const raw = readFileSync(file, "utf8");
  assert.doesNotMatch(raw, /private|AGENTS|other.txt|xxxx|[a-f0-9]{64}/);
  const a = ingest(file, undefined, 0, Date.now()).activity;
  assert(!a.gap);
  assert.equal(summary(a).repeatedFailures, 2);
  assert.equal(summary(a).repeatedWrites, 2);
  assert.equal(a.completed + a.failed, id);
  const stored = JSON.parse(JSON.stringify(a));
  assert.equal(
    ingest(file, stored, 0, Date.now()).activity.repeatedFailures,
    2,
  );
  const end = {
    v: 1,
    at: 1,
    seq: 1,
    kind: "tool.ended",
    operation: "a",
    tool: "bash",
    outcome: "succeeded",
  };
  for (const extra of [
    { repeatedFailure: true },
    { repeatedWrite: true },
    { repeatedFailure: "true", outcome: "failed" },
    { repeatedWrite: 1, tool: "write" },
  ])
    assert(!parseActivity(JSON.stringify({ ...end, ...extra })));
});

test("Pi usage is numeric, scoped to one request, restart safe and never progress", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aeolus-tokens-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "activity");
  const handlers = new Map<string, (event: any, ctx: any) => unknown>();
  extension({
    registerFlag() {},
    getFlag(name) {
      return name === "aeolus-activity" ? file : undefined;
    },
    on(name, cb) {
      handlers.set(name, cb);
    },
  });
  function sample(totalTokens: number, cacheRead?: number, reasoning?: number) {
    handlers.get("before_provider_request")!({}, {});
    handlers.get("message_end")!(
      {
        message: {
          role: "assistant",
          stopReason: "toolUse",
          usage: {
            totalTokens,
            cacheRead,
            output: 5,
            reasoning,
            raw: "private",
          },
        },
      },
      {},
    );
  }
  sample(200, 50, 0);
  const first = ingest(file, undefined, 0, Date.now()).activity;
  assert.deepEqual(first.timing?.lastUsage, { output: 5, reasoning: 0 });
  sample(100, 70, 5);
  sample(-1, 2);
  handlers.get("session_shutdown")!({}, {});
  const a = ingest(
    file,
    JSON.parse(JSON.stringify(first)),
    0,
    Date.now(),
  ).activity;
  assert.deepEqual(summary(a).timing?.tokens, {
    samples: 2,
    context: 100,
    peak: 200,
    cacheRead: 120,
    output: 10,
    reasoning: 5,
  });
  assert.equal(a.timing?.lastUsage, undefined);
  assert.equal(a.lastProgressAt, undefined);
  assert.equal(a.gap, undefined);
  assert(!readFileSync(file, "utf8").includes("private"));
  assert.deepEqual(ingest(file, a, 0, Date.now()).activity.timing, a.timing);
  for (const tokens of [
    null,
    {},
    { context: 1, raw: "x" },
    { context: 1, output: -1 },
    { context: 1, reasoning: -1 },
    { context: 1, reasoning: "5" },
    { context: 1, reasoning: 1_000_000_001 },
    { context: 1, reasoning: { text: "private" } },
    { context: 1.5 },
    { context: { toString: null } },
  ]) {
    assert.equal(
      parseActivity(
        JSON.stringify(rec({ kind: "request.usage", tokens: tokens as any })),
      ),
      undefined,
    );
  }
});

test("duplicate failures prompt one private course correction without extending the turn", () => {
  const hooks = new Map<string, (event: any, ctx: any) => any>();
  extension({
    registerFlag() {},
    getFlag() {},
    on(name, cb) {
      hooks.set(name, cb);
    },
  });
  const turn = (stopReason = "toolUse") =>
    hooks.get("turn_end")!({ entries: [], message: { stopReason } }, {});
  function fail(id: string) {
    const call = {
      toolCallId: id,
      toolName: "bash",
      args: { command: "never-expose" },
    };
    hooks.get("tool_execution_start")!(call, {});
    hooks.get("tool_execution_end")!({ ...call, isError: true }, {});
  }
  fail("a");
  assert.equal(turn(), undefined);
  fail("b");
  assert.equal(turn("stop"), undefined);
  const note = turn();
  assert.equal(note.entries.length, 1);
  assert.match(note.entries[0].content, /Inspect the first failure/);
  assert.doesNotMatch(JSON.stringify(note), /never-expose/);
  assert.equal(note.continue, undefined);
  fail("c");
  assert.equal(turn(), undefined);
});
test("long Pi histories get one checkpoint on a tool turn without requesting continuation", () => {
  const handlers = new Map<string, (event: any, ctx: any) => any>();
  extension({
    registerFlag() {},
    getFlag() {},
    on(name, cb) {
      handlers.set(name, cb);
    },
  });
  const turn = (stopReason = "toolUse") =>
    handlers.get("turn_end")!(
      { entries: [{ type: "custom" }], message: { stopReason } },
      {},
    );
  const observe = (totalTokens: number) =>
    handlers.get("message_end")!(
      {
        message: {
          role: "assistant",
          stopReason: "toolUse",
          usage: { totalTokens },
        },
      },
      {},
    );
  observe(199999);
  assert.equal(turn(), undefined);
  observe(200000);
  assert.equal(turn("stop"), undefined);
  const result = turn();
  assert.equal(result.entries.length, 2);
  assert.equal(result.continue, undefined);
  assert.equal(turn(), undefined);
});

test("Bash output timestamps do not advance effective progress or expose command text", () => {
  const a = emptyActivity();
  const r = {
    v: 1,
    seq: 1,
    at: t0,
    kind: "tool.started",
    operation: "id",
    tool: "bash",
    commandClass: "search",
  } as const;
  apply(a, r, t0, t0);
  const update = {
    ...r,
    seq: 2,
    at: t0 + 10,
    kind: "tool.update",
    commandClass: undefined,
  } as const;
  assert(parseActivity(JSON.stringify(update)));
  assert(!parseActivity(JSON.stringify({ ...r, commandClass: "secret" })));
  assert(!parseActivity(JSON.stringify({ ...update, tool: "edit" })));
  assert(!apply(a, update, t0, t0 + 10).progress);
  assert.equal(a.open[0].outputAt, t0 + 10);
  assert.equal(a.lastProgressAt, undefined);
  assert.equal(a.completed, 0);
});

test("the last truncated response has its own counts even with incomplete aggregate coverage", () => {
  const a = emptyActivity();
  const send = (r: Partial<ActivityRecord> & Pick<ActivityRecord, "kind">) =>
    apply(a, rec({ ...r, seq: a.seq + 1 }), t0, t0 + 15000);
  send({ kind: "request.started" });
  send({ kind: "request.usage", tokens: { context: 40, output: 7 } });
  send({ kind: "request.started" });
  assert.equal(a.timing?.lastUsage, undefined);
  send({
    kind: "request.usage",
    tokens: { context: 400, output: 300, reasoning: 300 },
  });
  send({ kind: "request.failed", error: "output_limit" });
  const timing = summary(a).timing!;
  assert.equal(timing.tokens?.output, 307);
  assert.equal(timing.tokens?.reasoning, undefined);
  assert.deepEqual(timing.lastUsage, { output: 300, reasoning: 300 });
  assert.equal(a.lastProgressAt, undefined);
  send({ kind: "request.started" });
  send({ kind: "request.failed", error: "output_limit" });
  assert.equal(summary(a).timing?.lastUsage, undefined);
  assert.equal(a.gap, undefined);
});

test("a full disk delays records without a torn line, and drops only the oldest", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aeolus-activity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "run.activity");
  let space = Infinity;
  const { writeSync } = fs;
  t.mock.method(fs, "writeSync", (fd: number, line: string) => {
    const part = Buffer.from(line).subarray(0, space);
    if (!part.length)
      throw Object.assign(Error("No space left"), { code: "ENOSPC" });
    space -= part.length;
    return writeSync(fd, part);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const writer = activityWriter(() => file);
  const tool = (kind: "tool.started" | "tool.ended", operation: string) =>
    writer.emit({
      kind,
      operation,
      tool: "bash",
      ...(kind === "tool.ended" ? { outcome: "succeeded" as const } : {}),
    });
  const follow = () => track(file, undefined, t0, Date.now(), true)!.activity;
  tool("tool.started", "a");
  const before = readFileSync(file, "utf8");
  // The first part of a line still fits on the disk.
  space = 20;
  tool("tool.ended", "a");
  tool("tool.started", "b");
  assert.equal(readFileSync(file, "utf8"), before);
  space = Infinity;
  writer.flush();
  const late = follow();
  assert.deepEqual(
    [late.seq, late.completed, late.open.length, late.gap],
    [3, 1, 1, undefined],
  );
  space = 0;
  for (let i = 0; i < 1025; i++) writer.emit({ kind: "message.completed" });
  space = Infinity;
  writer.close();
  const records = readFileSync(file, "utf8").trim().split("\n");
  assert.equal(records.length, 3 + 1024);
  assert.equal(JSON.parse(records[3]).seq, 5);
  assert.equal(JSON.parse(records.at(-1)!).seq, 3 + 1025);
});
