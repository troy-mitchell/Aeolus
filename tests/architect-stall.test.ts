import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdirSync, appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { consoleFixture, project } from "./console-fixture.ts";
import { home, identity, config } from "../src/core/config.ts";
import { architectIdle } from "../src/contracts/supervision.ts";
import { publish, type Notice } from "../src/core/inbox.ts";
import { browserState } from "../src/server/browser-state.ts";
import type { ActivityRecord } from "../src/contracts/activity.ts";
import { DatabaseSync } from "node:sqlite";
import { setup } from "./fixture.ts";
import { base } from "../src/control/inputs.ts";

const start = Date.UTC(2030, 0, 1);

function watch(t: TestContext, idle?: number) {
  let now = start;
  t.mock.method(Date, "now", () => now);
  const f = consoleFixture(t, () => {
    throw Error("unexpected inference");
  });
  const { runId } = f.dispatcher.action("/v1/subjects", {
    cwd: project,
    text: "Check status",
  });
  const run = f.db.run(runId!);
  run.status = "running";
  run.started = run.activityAt = start;
  run.attempt = crypto.randomUUID();
  run.architect = "claude";
  f.db.put("runs", run);
  const attempt = {
    id: run.attempt,
    run: run.id,
    started: start,
    pid: process.pid,
    birth: identity(process.pid),
    architectIdleMs: idle,
  };
  f.db.put("attempts", attempt);
  const file = base(run);
  mkdirSync(join(home, "workers"), { recursive: true });
  let seq = 0;
  const emit = (
    kind: ActivityRecord["kind"],
    operation = "first",
    at = now,
  ) => {
    const record: ActivityRecord = {
      v: 1,
      seq: ++seq,
      at,
      kind,
      tool: "bash",
      operation,
      label: kind === "tool.started" ? "git fetch …" : undefined,
      outcome: kind === "tool.ended" ? "succeeded" : undefined,
    };
    appendFileSync(file + ".activity", JSON.stringify(record) + "\n");
  };
  const tick = (elapsed: number) => {
    now = start + elapsed;
    f.dispatcher.tick();
  };
  const notices = () =>
    f.db
      .all<Notice>("inbox")
      .filter((n) => n.source.startsWith("architect-step:"));
  const writes = () =>
    Number(f.db.db.prepare("SELECT total_changes() AS n").get()!.n);
  return { f, run, file, attempt, emit, tick, notices, writes };
}

test("a client retry has its own clock and never releases the active writer", (t) => {
  const { f, run, tick, file, notices, writes } = watch(t, 10000);
  const observation = {
    state: "exhausted",
    checkedAt: start,
    windows: [],
    nativeRetryAt: start + 60000,
  };
  writeFileSync(file + ".quota", JSON.stringify(observation));
  tick(0);
  const before = writes();
  tick(10001);
  assert.equal(writes(), before);
  assert.equal(f.db.run(run.id).nativeQuotaRetryAt, start + 60000);
  assert.equal(f.db.run(run.id).status, "running");
  assert.equal(notices().length, 0);
  tick(60000);
  assert.equal(f.db.run(run.id).nativeQuotaRetryAt, undefined);
  assert.equal(notices().length, 0);
  tick(70001);
  assert.equal(notices().length, 1);
  writeFileSync(
    file + ".quota",
    JSON.stringify({ ...observation, nativeRetryAt: start + 9 * 86400000 }),
  );
  tick(70002);
  assert.equal(f.db.run(run.id).nativeQuotaRetryAt, undefined);
});

test("only bounded architect inactivity durations are accepted", () => {
  const filename = process.env.AEOLUS_CONFIG!;
  mkdirSync(join(filename, ".."), { recursive: true });
  assert.equal(architectIdle(), 600_000);
  for (const value of [
    10,
    null,
    "",
    "9s",
    "01m",
    "1.5h",
    "5 m",
    "-10s",
    "100",
    "8d",
    "0s",
    "1W",
    "10ms",
    {},
    false,
  ]) {
    writeFileSync(
      filename,
      JSON.stringify({ architect: { adapter: "claude", idleTimeout: value } }),
    );
    assert.throws(() => config(filename), /architect.idleTimeout/);
  }
  for (const [value, ms] of [
    ["10s", 10_000],
    ["10m", 600_000],
    ["2h", 7_200_000],
    ["7d", 604800000],
  ]) {
    writeFileSync(
      filename,
      JSON.stringify({ architect: { adapter: "claude", idleTimeout: value } }),
    );
    const cfg = config(filename);
    assert.equal(architectIdle(cfg.architect.idleTimeout), ms);
    assert.equal(cfg.timeoutMs, undefined);
  }
});

test("one quiet step publishes once at the deadline and stays read across restart", (t) => {
  const { f, tick, notices, emit, run, writes } = watch(t);
  emit("tool.started");
  tick(0);
  const before = writes();
  for (const ms of [1, 1000, 591_000, 599999]) tick(ms);
  assert.equal(writes(), before);
  assert.deepEqual(notices(), []);
  tick(600000);
  const [review] = notices();
  assert.equal(review.kind, "review");
  assert.match(
    review.text,
    /Bash has produced no activity for 10 minutes · git fetch …/,
  );
  assert(!review.questionId && !review.requiresResolution);
  assert.deepEqual(f.db.pendingNotices(true), []);
  const reminder = () =>
    f.db.snapshot().runs.find((r) => r.id === run.id)?.quietReview;
  assert.deepEqual(reminder(), {
    id: review.id,
    subject: run.subject,
    attempt: run.attempt,
    text: review.text,
    at: review.at,
  });
  const entry = f.db.snapshot().entries.find((e) => e.id === review.id);
  assert.equal(entry?.kind, "status");
  assert(!entry!.text.includes("git fetch"));
  const after = writes();
  tick(605000);
  assert.equal(writes(), after);
  f.restart();
  tick(610000);
  assert.deepEqual(notices(), [review]);
  assert.equal(reminder()?.id, review.id);
  f.dispatcher.action("/v1/inbox/" + review.id + "/read", {});
  assert.equal(reminder(), undefined);
  f.restart();
  tick(3_600_000);
  assert.deepEqual(notices(), []);
  assert.equal(f.db.run(run.id).status, "running");
  assert(!f.db.run(run.id).cancel);
  assert.equal(
    f.db.snapshot().entries.filter((e) => e.role === "Supervision").length,
    1,
  );
  assert.equal(f.requests.length, 0);
});

test("a quiet architect is shown on Running only, without hiding any other notices", (t) => {
  const { f, run, file, tick, notices } = watch(t, 10000);
  const browser = browserState(f.dispatcher);
  writeFileSync(file + ".closed", JSON.stringify(run.attempt));
  tick(0);
  const before = browser("");
  tick(10000);
  const [item] = notices();
  assert.match(item.text, /No observable architect activity/);
  assert.doesNotMatch(item.text, /Waiting for client exit/);
  const snapshot = f.db.snapshot();
  assert.equal(snapshot.runs[0].inputClosed, true);
  assert.equal(snapshot.runs[0].status, "running");
  assert.deepEqual(snapshot.inbox, []);
  const entry = snapshot.entries.find((e) => e.id === item.id)!;
  assert.match(entry.text, /input channel is closed/);
  assert.doesNotMatch(entry.text, /thinking/);
  const delta = browser(before.revision);
  assert.deepEqual(Object.keys(delta.patch!).sort(), [
    "entries",
    "runs",
    "timeline",
  ]);
  const state = browser("").state;
  assert.deepEqual(state.inbox, []);
  assert.deepEqual(
    (state.runs as Record<string, unknown>[])[0].quietReview,
    snapshot.runs[0].quietReview,
  );
  // Equal text never joins two different sources or resolves a decision.
  for (const [id, kind, requiresResolution] of [
    ["reply", "unread", false],
    ["failure", "review", false],
    ["safety", "review", true],
    ["question", "question", true],
  ] as const) {
    publish(f.db, {
      id,
      source: id === "safety" ? "architect-step:old" : id,
      subject: run.subject,
      kind,
      requiresResolution,
      text: item.text,
    });
  }
  const rest = ["reply", "failure", "safety", "question"];
  assert.deepEqual(
    f.db.pendingNotices().map((n) => n.id),
    rest,
  );
  assert.deepEqual(
    f.db.snapshot().inbox.map((n) => n.id),
    rest,
  );
  f.dispatcher.action("/v1/inbox/" + item.id + "/read", {});
  const after = browser("").state;
  assert.equal(
    (after.runs as Record<string, unknown>[])[0].quietReview,
    undefined,
  );
  assert.deepEqual(
    (after.inbox as { id: string }[]).map((n) => n.id),
    rest,
  );
});

test("a returned shell tool with background work stays live through restart and silence", (t) => {
  const { f, tick, emit, file, run, notices } = watch(t, 10000);
  const count = (seq: number, backgroundCommands: number, elapsed: number) =>
    appendFileSync(
      file + ".activity",
      JSON.stringify({
        v: 1,
        seq,
        kind: "background.commands",
        at: start + elapsed,
        backgroundCommands,
      }) + "\n",
    );
  emit("tool.started");
  emit("tool.ended");
  count(3, 2, 0);
  writeFileSync(file + ".closed", JSON.stringify(run.attempt));
  tick(0);
  const current = () => f.db.snapshot().runs[0];
  assert.equal(current().activity?.operations, 0);
  assert.equal(current().activity?.backgroundCommands, 2);
  f.restart();
  tick(10000);
  const reminder = current().quietReview!;
  assert.match(reminder.text, /last reported 2 background commands/);
  assert.deepEqual(f.db.snapshot().inbox, []);
  assert.equal(current().inputClosed, true);
  assert.equal(current().status, "running");
  count(4, 2, 11000);
  tick(11000);
  assert.deepEqual(current().quietReview, reminder);
  count(5, 1, 12000);
  tick(12000);
  assert.deepEqual(notices(), []);
  assert.equal(current().activity?.backgroundCommands, 1);
  assert.equal(current().activity?.lastProgressAt, start);
  tick(22000);
  assert.match(
    current().quietReview!.text,
    /last reported 1 background command$/,
  );
  count(6, 0, 23000);
  tick(23000);
  assert.deepEqual(notices(), []);
  assert.equal(current().activity?.backgroundCommands, undefined);
  assert.equal(current().status, "running");
  assert.deepEqual(f.db.snapshot().inbox, []);
  writeFileSync(file + ".done", JSON.stringify({ result: "Finished once" }));
  tick(24000);
  f.restart();
  tick(25000);
  assert.equal(current().status, "completed");
  const [reply] = f.db.pendingNotices();
  assert.equal(reply.kind, "unread");
  assert.equal(reply.source, run.id);
  assert.equal(f.db.snapshot().inbox.length, 1);
  assert.equal(f.requests.length, 0);
});

test("a matching end at the deadline wins and the next step can warn independently", (t) => {
  const { emit, tick, notices, f } = watch(t, 10000);
  emit("tool.started");
  tick(0);
  emit("tool.ended", "first", start + 10_000);
  tick(10000);
  assert.deepEqual(notices(), []);
  emit("tool.started", "later");
  tick(11000);
  tick(20000);
  assert.equal(notices().length, 1);
  emit("tool.ended", "later");
  tick(21000);
  assert.deepEqual(notices(), []);
  assert.equal(f.db.snapshot().runs[0].status, "running");
  assert.equal(f.requests.length, 0);
});

test("parallel tool calls retire the prior review without repeating it", (t) => {
  const { emit, tick, notices } = watch(t, 10000);
  emit("tool.started");
  tick(0);
  tick(10000);
  const [first] = notices();
  assert(first);
  emit("tool.started", "second");
  tick(11000);
  assert.deepEqual(notices(), []);
  tick(20000);
  assert.equal(notices().length, 1);
  assert.notEqual(notices()[0].id, first.id);
  emit("tool.ended", "second");
  tick(21000);
  tick(31000);
  assert.deepEqual(notices(), []);
});

for (const reason of [
  "completed",
  "cancelled",
  "lost",
  "replaced",
  "rebound",
  "progress",
] as const) {
  test("architect review retires on " + reason, (t) => {
    const { f, run, emit, tick, file, attempt, notices } = watch(t, 10_000);
    emit("tool.started");
    tick(0);
    tick(10000);
    const [item] = notices();
    assert(item);
    if (reason === "completed") {
      writeFileSync(file + ".done", JSON.stringify({ result: "Finished" }));
    } else if (reason === "cancelled") {
      f.dispatcher.action("/v1/runs/" + run.id + "/cancel", {});
      assert.deepEqual(notices(), []);
    } else if (reason === "lost") {
      const a = f.db.get<typeof attempt>("attempts", attempt.id);
      f.db.put("attempts", { ...a, birth: "lost" });
    } else if (reason === "rebound") {
      f.db.put("attempts", {
        ...f.db.get<typeof attempt>("attempts", attempt.id),
        generation: "foreign",
      });
      f.restart();
      assert.deepEqual(notices(), []);
    } else if (reason === "replaced") {
      f.db.put("runs", {
        ...f.db.run(run.id),
        attempt: "replacement",
        activity: undefined,
      });
      f.db.put("attempts", {
        ...attempt,
        id: "replacement",
        started: start + 10000,
      });
      f.restart();
      assert.deepEqual(notices(), []);
    } else {
      writeFileSync(
        file + ".progress",
        JSON.stringify({ at: start + 11_000, text: "Read" }),
      );
    }
    tick(11000);
    assert.deepEqual(notices(), []);
    assert(!f.db.snapshot().runs.some((r) => r.quietReview));
    assert.throws(
      () => f.dispatcher.action("/v1/inbox/" + item.id + "/read", {}),
      /unknown inbox/,
    );
    f.restart();
    tick(40000);
    if (reason === "replaced") {
      assert.equal(notices().length, 1);
      assert.equal(notices()[0].source, "architect-step:replacement");
      assert.notEqual(notices()[0].id, item.id);
    } else assert.deepEqual(notices(), []);
    assert.equal(f.requests.length, 0);
    const r = f.db.run(run.id);
    if (reason === "completed") assert.equal(r.status, "completed");
    if (reason === "lost") assert.equal(r.status, "uncertain");
    if (reason === "cancelled") assert.equal(r.cancel, true);
  });
}

test("a late worker result after loss is applied once and never reopens a quiet-step review", (t) => {
  const { f, run, emit, tick, file, attempt, notices } = watch(t, 10000);
  emit("tool.started");
  tick(0);
  tick(10000);
  assert.equal(notices().length, 1);
  const a = f.db.get<typeof attempt>("attempts", attempt.id);
  f.db.put("attempts", { ...a, birth: "lost" });
  tick(12000);
  assert.equal(f.db.run(run.id).status, "uncertain");
  writeFileSync(file + ".done", JSON.stringify({ result: "Late result" }));
  f.restart();
  tick(14000);
  tick(60000);
  assert.deepEqual(notices(), []);
  assert.equal(f.db.run(run.id).status, "completed");
  assert.equal(
    f.db.snapshot().entries.filter((e) => e.text === "Late result").length,
    1,
  );
});

test("a result beyond one read batch at the deadline prevents a false alarm", (t) => {
  const { emit, tick, notices, f, file } = watch(t, 10000);
  emit("tool.started");
  tick(0);
  const lines = Array.from({ length: 1100 }, (_, i) =>
    JSON.stringify({ v: 1, seq: i + 2, kind: "request.started", at: start }),
  );
  lines.push(
    JSON.stringify({
      v: 1,
      seq: 1102,
      kind: "tool.ended",
      operation: "first",
      tool: "bash",
      at: start + 10000,
      outcome: "succeeded",
    }),
  );
  const text = lines.join("\n") + "\n";
  assert(Buffer.byteLength(text) > 65536);
  appendFileSync(file + ".activity", text);
  tick(10000);
  assert.deepEqual(notices(), []);
  assert.equal(f.db.snapshot().runs[0].activity?.completed, 1);
});

for (const completed of [false, true])
  test(
    "silence without an open tool is informational and survives restart, prior tool " +
      completed,
    (t) => {
      const { f, run, tick, emit, notices, writes } = watch(t, 10000);
      if (completed) {
        emit("tool.started");
        emit("tool.ended");
      }
      tick(0);
      const before = writes();
      tick(9999);
      assert.equal(writes(), before);
      tick(10000);
      const [review] = notices();
      assert.match(
        review.text,
        /No observable architect activity or open tool/,
      );
      f.restart();
      tick(20000);
      assert.deepEqual(notices(), [review]);
      f.dispatcher.action("/v1/inbox/" + review.id + "/read", {});
      f.restart();
      tick(30000);
      assert.deepEqual(notices(), []);
      assert.equal(f.db.run(run.id).status, "running");
      assert.equal(f.requests.length, 0);
      emit("tool.started", "next");
      tick(31000);
      tick(40000);
      assert.match(notices()[0].text, /Bash/);
    },
  );

test("a foreign attempt and incomplete overflow evidence cannot trigger a warning", (t) => {
  const { f, attempt, tick, emit, file, notices } = watch(t, 10000);
  f.db.put("attempts", { ...attempt, run: "other" });
  emit("tool.started");
  tick(22000);
  assert.deepEqual(notices(), []);
  f.db.put("attempts", attempt);
  appendFileSync(
    file + ".activity",
    JSON.stringify({ v: 1, seq: 2, kind: "overflow", at: start + 22000 }) +
      "\n",
  );
  tick(32000);
  assert.deepEqual(notices(), []);
  assert(f.db.snapshot().runs[0].activity?.gap);
});

test("the launch captures the configured interval for the architect attempt", async (t) => {
  const f = await setup({
    architect: { adapter: "claude", idleTimeout: "42s" },
    modules: { quota: { enabled: false } },
  });
  t.after(f.close);
  await f.follow("sample");
  const done = await f.until((s) => s.runs[0]?.status === "completed");
  const db = new DatabaseSync(join(f.dir, "state", "state.sqlite"), {
    readOnly: true,
  });
  try {
    const row = db
      .prepare("SELECT body FROM attempts WHERE id=?")
      .get(done.runs[0].attempt)!;
    assert.equal(JSON.parse(String(row.body)).architectIdleMs, 42000);
    assert.equal(done.runs[0].supervision, undefined);
    assert.equal(done.runs[0].architectIdleMs, undefined);
  } finally {
    db.close();
  }
});

function declare(w: ReturnType<typeof watch>, extra: object = {}) {
  writeFileSync(
    w.file + ".delegate.wait",
    JSON.stringify({
      v: 1,
      attempt: w.run.attempt,
      at: start,
      reason: "CI checks",
      duration: "20m",
      interval: "1m",
      ...extra,
    }),
  );
}
test("external wait suppresses quiet notices, survives restart and requires a current decision", (t) => {
  const w = watch(t);
  const { f, run, tick, writes } = w;
  declare(w);
  tick(0);
  const before = writes();
  tick(600000);
  tick(1199999);
  assert.equal(writes(), before);
  assert.equal(f.db.run(run.id).externalWait?.deadline, start + 1200000);
  assert.equal(f.db.pendingNotices(true).length, 0);
  f.restart();
  tick(1200000);
  const [item] = f.db.pendingNotices(true);
  assert.equal(item.kind, "question");
  assert.match(item.text, /CI checks/);
  f.restart();
  tick(1200001);
  assert.deepEqual(f.db.pendingNotices(true), [item]);
  const path = "/v1/inbox/" + item.id + "/answer";
  assert.throws(() =>
    f.dispatcher.action(path, { questionId: "stale", choices: [1] }),
  );
  f.dispatcher.action(path, { questionId: item.questionId, choices: [0] });
  assert.equal(f.db.run(run.id).externalWait?.deadline, start + 1800001);
  assert.throws(() =>
    f.dispatcher.action(path, { questionId: item.questionId, choices: [1] }),
  );
  tick(1800001);
  const [again] = f.db.pendingNotices(true);
  assert.notEqual(again.id, item.id);
  f.dispatcher.action("/v1/inbox/" + again.id + "/answer", {
    questionId: again.questionId,
    choices: [1],
  });
  assert(f.db.run(run.id).cancel);
  assert(!f.db.run(run.id).externalWait);
  assert.equal(f.db.pendingNotices(true).length, 0);
  assert.equal(f.requests.length, 0);
});
test("ending the wait withdraws its decision and cannot renew it", (t) => {
  const w = watch(t);
  declare(w);
  w.tick(1200000);
  const [item] = w.f.db.pendingNotices(true);
  const receipt = w.f.dispatcher.action("/v1/inbox/" + item.id + "/answer", {
    questionId: item.questionId,
    text: "Stop task",
  });
  assert.equal(receipt.delivery, "held");
  assert(!w.f.db.run(w.run.id).cancel);
  writeFileSync(w.file + ".delegate.wait-end", "");
  w.emit("tool.started", "next", start + 1200001);
  w.tick(1200001);
  assert(!w.f.db.run(w.run.id).externalWait);
  assert.deepEqual(w.f.db.pendingNotices(true), []);
  w.tick(1800001);
  assert.equal(w.notices().length, 1);
});
for (const bad of [
  { attempt: "wrong" },
  { reason: "secret" },
  { duration: "0s" },
  { at: start - 1 },
  { interval: "2h" },
  { unknown: true },
]) {
  test(
    "invalid wait cannot suppress a quiet notice: " + JSON.stringify(bad),
    (t) => {
      const w = watch(t);
      declare(w, bad);
      w.tick(600000);
      assert(!w.f.db.run(w.run.id).externalWait);
      assert.equal(w.notices().length, 1);
    },
  );
}
test("wait is capped by hard timeout and abandoned after an activity gap", (t) => {
  const w = watch(t);
  w.f.db.put("runs", { ...w.run, timeoutMs: 30000 });
  declare(w);
  w.tick(0);
  assert.equal(w.f.db.run(w.run.id).externalWait?.deadline, start + 30000);
  w.emit("tool.ended", "unknown");
  w.tick(2000);
  assert(!w.f.db.run(w.run.id).externalWait);
});

for (const event of ["interrupted", "rebound", "finished", "failed"]) {
  test("external wait retires when " + event, (t) => {
    const w = watch(t);
    declare(w);
    w.tick(1200000);
    const { f, file, run } = w;
    const [item] = f.db.pendingNotices(true);
    const current = f.db.run(run.id);
    if (event === "interrupted") {
      current.interruptAttempt = run.attempt;
      current.watchInterrupt = true;
      f.db.put("runs", current);
      writeFileSync(
        file + ".timeline",
        JSON.stringify({
          attempt: run.attempt,
          segments: [{ id: "revision", started: start + 1200000 }],
        }),
      );
      w.tick(1200001);
      assert(
        f.db.run(run.id).externalWait,
        "unacknowledged interruption must not end a wait",
      );
      f.db.put("inputs", {
        id: "revision",
        attempt: run.attempt,
        run: run.id,
        subject: run.subject,
        mode: "interrupt",
        status: "started",
        actor: "user",
        text: "change",
        at: start + 1200000,
      });
      writeFileSync(file + ".inputs", JSON.stringify({ revision: "started" }));
    } else if (event === "rebound") {
      f.db.put("attempts", {
        ...f.db.get<typeof w.attempt>("attempts", run.attempt!),
        generation: "another",
      });
      f.restart();
    } else if (event === "failed") {
      w.emit("tool.started", "probe");
      appendFileSync(
        file + ".activity",
        JSON.stringify({
          v: 1,
          seq: 2,
          at: start + 1200001,
          kind: "tool.ended",
          tool: "bash",
          operation: "probe",
          outcome: "failed",
        }) + "\n",
      );
    } else writeFileSync(file + ".done", JSON.stringify({ result: "ok" }));
    w.tick(1200002);
    assert(!f.db.run(run.id).externalWait);
    assert(!f.db.pendingNotices(true).some((n) => n.id === item.id));
    assert.throws(() =>
      f.dispatcher.action("/v1/inbox/" + item.id + "/answer", {
        questionId: item.questionId,
        choices: [1],
      }),
    );
  });
}
