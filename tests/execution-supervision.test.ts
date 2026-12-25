// Inactivity checks for delegated children: claims, deferrals, restart,
// stale results and the visible fallback while no inspector exists.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Run } from "../src/core/db.ts";
import type { Decision } from "../src/contracts/supervision.ts";
import { setup } from "./fixture.ts";

const home = mkdtempSync(join(tmpdir(), "aeolus-supervision-"));
process.env.AEOLUS_HOME = home;
process.env.AEOLUS_CONFIG = join(home, "config.json");
mkdirSync(join(home, "workers"));
after(() => rmSync(home, { recursive: true, force: true }));
const { Store } = await import("../src/core/db.ts");
const { disposition } = await import("../src/core/inbox.ts");
const { Supervisor } = await import("../src/modules/supervision/index.ts");

const { testDispatcher } = await import("./runtime.ts");
const { config, identity } = await import("../src/core/config.ts");
const { collaboration } = await import("../src/modules/delegation/index.ts");
const minute = 60_000;
const hour = 60 * minute;
// 2030-01-01T00:00:00Z
const t0 = Date.UTC(2030, 0, 1);
const db = new Store();
db.create({
  id: "s",
  title: "Long job",
  cwd: home,
  key: "k",
  adapter: "claude",
  generation: "g",
  through: 0,
  session: "x",
  resume: false,
  turns: 0,
} as any);

let serial = 0;
// One delegated child running attempt `a<n>`, armed at `start`.
function child(clock: { now: number }, start = t0, policy?: any) {
  const n = ++serial;
  const parent: Run = {
    id: "p" + n,
    subject: "s",
    text: "Measure",
    status: "delegated",
    child: "c" + n,
    policy: policy && {
      instructions: "",
      targets: {},
      required: false,
      supervision: policy,
    },
  };
  const r: Run = {
    id: "c" + n,
    subject: "s",
    parent: parent.id,
    text: "Wait for the sample",
    status: "running",
    attempt: "a" + n,
  };
  const supervisor = new Supervisor(db, () => clock.now);
  db.tx(() => {
    supervisor.arm(r, r.attempt!, start, policy);
    db.put("runs", parent);
    db.put("runs", r);
  });
  return { r, parent, supervisor };
}

// An inspector that records calls and resolves on demand.
function inspector() {
  const calls: { child: string; signal: AbortSignal }[] = [];
  const pending: ((d: Decision) => void)[] = [];
  return {
    calls,
    answer: (d: Decision) => pending.shift()!(d),
    fn: (request: { child: Run; signal: AbortSignal }) => {
      calls.push({ child: request.child.id, signal: request.signal });
      return new Promise<Decision>((resolve) => pending.push(resolve));
    },
  };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
const stored = (id: string) => db.run(id).supervision!;
// Isolate each case's runs from the others' due checks.
function finishAll() {
  db.tx(() => {
    for (const r of db.active())
      if (r.parent && r.status === "running")
        db.put("runs", { ...r, status: "completed" });
  });
}

test("a silent child gets exactly one inspection at the idle threshold", async () => {
  finishAll();
  const clock = { now: t0 };
  const { r, supervisor } = child(clock);
  const probe = inspector();
  supervisor.inspect = probe.fn as any;
  // Ticks before the deadline write nothing and call nothing.
  const seq = db.seq();
  for (clock.now = t0; clock.now < t0 + hour; clock.now += 180)
    supervisor.tick();
  assert.equal(probe.calls.length, 0);
  assert.equal(db.seq(), seq, "a tick before the deadline wrote state");
  clock.now = t0 + hour;
  for (let n = 0; n < 50; n++) supervisor.tick();
  assert.equal(probe.calls.length, 1);
  assert.equal(stored(r.id).inspection?.owner, supervisor.owner);
  probe.answer({ decision: "continue", reason: "Build still linking" });
  await settle();
  const s = stored(r.id);
  assert.equal(s.inspection, undefined);
  assert.equal(s.checkAt, t0 + 2 * hour);
  assert.equal(s.last?.decision, "continue");
  supervisor.dispose();
});

test("story A: a deferral to 08:00 survives a restart and checks once at 08:00", async () => {
  finishAll();
  const clock = { now: t0 + hour };
  const { r, supervisor } = child(clock);
  const probe = inspector();
  supervisor.inspect = probe.fn as any;
  supervisor.tick();
  clock.now = t0 + hour + 3 * minute;
  probe.answer({
    decision: "defer",
    at: t0 + 8 * hour,
    reason: "Sample at 08:00 UTC",
  });
  await settle();
  assert.equal(stored(r.id).checkAt, t0 + 8 * hour);
  supervisor.dispose();
  // A new daemon process reads the absolute deadline.
  const restarted = new Supervisor(db, () => clock.now);
  const second = inspector();
  restarted.inspect = second.fn as any;
  restarted.recover();
  for (
    clock.now = t0 + 2 * hour;
    clock.now < t0 + 8 * hour;
    clock.now += 7 * minute
  )
    restarted.tick();
  assert.equal(second.calls.length, 0);
  clock.now = t0 + 8 * hour;
  restarted.tick();
  restarted.tick();
  assert.equal(second.calls.length, 1);
  restarted.dispose();
});

test("progress during an inspection aborts it and its answer is ignored", async () => {
  finishAll();
  const clock = { now: t0 + hour };
  const { r, supervisor } = child(clock);
  const probe = inspector();
  supervisor.inspect = probe.fn as any;
  supervisor.tick();
  assert.equal(probe.calls.length, 1);
  db.tx(() => {
    const current = db.run(r.id);
    supervisor.progress(current, t0 + hour + minute);
    db.put("runs", current);
  });
  assert.equal(probe.calls[0].signal.aborted, true);
  probe.answer({ decision: "defer", at: t0 + 30 * hour, reason: "stale" });
  await settle();
  const s = stored(r.id);
  assert.equal(s.last, undefined, "a stale decision was applied");
  assert.equal(s.checkAt, t0 + 2 * hour + minute);
  supervisor.dispose();
});

test("without an inspector an overdue check is visible and backs off without spinning", () => {
  finishAll();
  const clock = { now: t0 + hour };
  const { r, supervisor } = child(clock);
  supervisor.tick();
  const s = stored(r.id);
  assert.match(s.unavailable!.reason, /not available/);
  assert.equal(s.checkAt, t0 + hour + 5 * minute);
  assert.equal(db.run(r.id).status, "running");
  const seq = db.seq();
  for (; clock.now < t0 + hour + 5 * minute; clock.now += 180)
    supervisor.tick();
  assert.equal(db.seq(), seq, "ticks during backoff wrote state");
  clock.now = t0 + hour + 5 * minute;
  supervisor.tick();
  assert.equal(stored(r.id).checkAt, t0 + hour + 15 * minute);
  supervisor.dispose();
});

test("a restart repairs a legacy paused review once and retires it when the child settles", async () => {
  finishAll();
  const clock = { now: t0 };
  const { r, supervisor } = child(clock, t0, {
    idleMs: hour,
    deferralLimit: 1,
  });
  const probe = inspector();
  supervisor.inspect = probe.fn as any;
  clock.now += hour;
  supervisor.tick();
  probe.answer({ decision: "continue" });
  await settle();
  supervisor.dispose();
  const notice = db
    .pendingNotices()
    .find((i) => i.source === "supervision:" + r.attempt)!;
  // Recreate an older paused record with no deadline.
  const legacy = db.run(r.id);
  legacy.supervision!.paused = true;
  legacy.supervision!.checkAt = undefined;
  db.put("runs", legacy);
  // The first writer recorded a review with no transcript address.
  db.db
    .prepare("DELETE FROM entries WHERE json_extract(body,'$.id')=?")
    .run(notice.id);
  db.db
    .prepare(
      "UPDATE inbox SET body=json_remove(body,'$.requiresResolution') WHERE id=?",
    )
    .run(notice.id);
  const reopened = new Supervisor(db, () => clock.now);
  try {
    reopened.recover();
    assert.equal(stored(r.id).checkAt, t0 + 2 * hour);
    clock.now += minute;
    reopened.recover();
    assert.equal(stored(r.id).checkAt, t0 + 2 * hour);
    const repaired = db.pendingNotices().find((i) => i.id === notice.id);
    assert.deepEqual(repaired, notice);
    db.tx(() => disposition(db, notice.id, "ignore", {}));
    reopened.recover();
    assert(db.snapshot().inbox.some((i) => i.id === notice.id && i.muted));
    const entries = db.snapshot().entries.filter((e) => e.id === notice.id);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].run, r.id);
    // An earlier writer can settle a child without supervision cleanup.
    db.put("runs", { ...db.run(r.id), status: "completed" });
    reopened.recover();
    assert(!db.snapshot().inbox.some((i) => i.id === notice.id));
    assert.throws(
      () => disposition(db, notice.id, "restore", {}),
      /unknown inbox/,
    );
    assert.equal(probe.calls.length, 1);
  } finally {
    reopened.dispose();
  }
});

test("repeated quiet deferrals keep one review and continue checks until progress", async () => {
  finishAll();
  const clock = { now: t0 };
  const { r, supervisor } = child(clock, t0, {
    idleMs: hour,
    deferralLimit: 2,
  });
  const probe = inspector();
  supervisor.inspect = probe.fn as any;
  for (let n = 1; n <= 2; n++) {
    clock.now = t0 + n * hour;
    supervisor.tick();
    probe.answer({ decision: "continue" });
    await settle();
  }
  const s = stored(r.id);
  assert.equal(s.paused, undefined);
  assert.equal(s.checkAt, t0 + 3 * hour);
  const notices = db
    .all<any>("inbox")
    .filter((i) => i.source === "supervision:" + r.attempt);
  assert.equal(notices.length, 1);
  assert.match(notices[0].text, /quiet for 120 minutes after 2 checks/);
  assert.equal(notices[0].requiresResolution, true);
  assert(
    db
      .snapshot()
      .entries.some(
        (e) =>
          e.id === notices[0].id &&
          e.run === r.id &&
          e.text === notices[0].text,
      ),
  );
  db.tx(() => disposition(db, notices[0].id, "ignore", {}));
  assert.equal(stored(r.id).checkAt, t0 + 3 * hour);
  assert.equal(db.run(r.id).interrupt, undefined);
  clock.now = t0 + 50 * hour;
  supervisor.tick();
  assert.equal(probe.calls.length, 3);
  probe.answer({ decision: "continue" });
  await settle();
  assert.equal(stored(r.id).checkAt, t0 + 51 * hour);
  assert.equal(
    db.snapshot().entries.filter((e) => e.id === notices[0].id).length,
    1,
  );
  assert.equal(
    db
      .pendingNotices(true)
      .filter((e) => e.source === "supervision:" + r.attempt && e.muted).length,
    1,
  );
  assert.equal(db.run(r.id).status, "running");
  db.tx(() => {
    const current = db.run(r.id);
    supervisor.progress(current, t0 + 50 * hour);
    db.put("runs", current);
  });
  assert.equal(
    db.all<any>("inbox").filter((i) => i.source === "supervision:" + r.attempt)
      .length,
    0,
  );
  assert.equal(stored(r.id).checkAt, t0 + 51 * hour);
  supervisor.dispose();
});

test("a claim left by a stopped daemon is released once and never applied", async () => {
  finishAll();
  const clock = { now: t0 + hour };
  const { r, supervisor } = child(clock);
  const probe = inspector();
  supervisor.inspect = probe.fn as any;
  supervisor.tick();
  supervisor.dispose();
  clock.now = t0 + 3 * hour;
  const restarted = new Supervisor(db, () => clock.now);
  restarted.recover();
  const s = stored(r.id);
  assert.equal(s.inspection, undefined);
  assert.equal(s.checkAt, t0 + 3 * hour + 5 * minute);
  // The old process's answer can no longer apply.
  probe.answer({ decision: "defer", at: t0 + 40 * hour, reason: "late" });
  await settle();
  assert.equal(stored(r.id).last, undefined);
  restarted.dispose();
});

test("completion or cancellation before a deferred deadline prevents the check", async () => {
  finishAll();
  const clock = { now: t0 + hour };
  const { r, supervisor } = child(clock);
  const probe = inspector();
  supervisor.inspect = probe.fn as any;
  supervisor.tick();
  probe.answer({ decision: "defer", at: t0 + 8 * hour, reason: "wait" });
  await settle();
  db.tx(() => {
    const current = db.run(r.id);
    current.status = "completed";
    supervisor.settle(current);
    db.put("runs", current);
  });
  clock.now = t0 + 9 * hour;
  supervisor.tick();
  assert.equal(probe.calls.length, 1);
  const cancelled = child(clock, clock.now);
  cancelled.supervisor.inspect = probe.fn as any;
  db.tx(() => db.put("runs", { ...db.run(cancelled.r.id), cancel: true }));
  clock.now += 2 * hour;
  cancelled.supervisor.tick();
  assert.equal(probe.calls.length, 1, "a cancelled child was inspected");
  supervisor.dispose();
  cancelled.supervisor.dispose();
});

test("a planned check counts from the actual start and a failed inspection backs off", async () => {
  finishAll();
  const clock = { now: t0 + 2 * hour };
  const n = serial + 1;
  const { r, supervisor } = (() => {
    const result = child(clock, t0 + 2 * hour);
    return result;
  })();
  assert.equal(r.id, "c" + n);
  db.tx(() => {
    const current = db.run(r.id);
    current.checkAfterMs = 8 * hour;
    supervisor.arm(current, current.attempt!, t0 + 2 * hour);
    db.put("runs", current);
  });
  assert.equal(stored(r.id).checkAt, t0 + 10 * hour);
  supervisor.inspect = async () => {
    throw Error("Inspection timed out");
  };
  clock.now = t0 + 10 * hour;
  supervisor.tick();
  await settle();
  await settle();
  const s = stored(r.id);
  assert.equal(s.unavailable?.reason, "Inspection timed out");
  assert.equal(s.checkAt, t0 + 10 * hour + 5 * minute);
  supervisor.dispose();
});

test("a delegated wait arms a planned check and a quiet job shows the missing inspection", async (t) => {
  const f = await setup({
    timeoutMs: 900000,
    executors: {
      quiet: {
        command: process.execPath,
        args: [
          "-e",
          "process.stdin.resume();process.stdin.on('end',()=>setTimeout(()=>console.log('sampled'),30000))",
        ],
      },
    },
    modules: { quota: { enabled: false } },
  });
  t.after(f.close);
  writeFileSync(
    f.dir + "/config/delegation.yaml",
    "supervision: {idleTimeout: 10s, deferralLimit: 2}\nassignments:\n  code: {scope: Modify source files, executor: quiet}\n",
  );
  await f.restart();
  const planned = await f.follow("wait8h");
  const armed = await f.until((s) =>
    s.runs.some((r: any) => r.parent === planned.runId && r.supervision),
  );
  const first = armed.runs.find((r: any) => r.parent === planned.runId);
  assert.equal(first.checkAfterMs, 8 * hour);
  assert.equal(first.supervision.checkReason, "planned");
  assert.equal(first.supervision.checkAt, first.started + 8 * hour);
  assert.equal(first.supervision.idleMs, 10_000);
  assert.equal(first.supervision.hardLimitMs, 900000);
  const configPath = f.dir + "/config/config.json";
  const settings = JSON.parse(readFileSync(configPath, "utf8"));
  delete settings.timeoutMs;
  writeFileSync(configPath, JSON.stringify(settings));
  await f.restart();
  const restored = (await f.api()).runs.find((r: any) => r.id === first.id);
  assert.equal(restored.supervision.hardLimitMs, 900000);
  // The planned check holds the attempt while it is quiet.
  await f.api("runs/" + planned.runId + "/cancel", {});
  await f.until(
    (s) => s.runs.find((r: any) => r.id === first.id).status === "cancelled",
  );
  const quiet = await f.follow("stall");
  // The idle threshold is ten seconds. Allow for launch and ticks.
  let due: any;
  for (const end = Date.now() + 30000; Date.now() < end;) {
    const s = await f.api();
    if (
      s.runs.find((r: any) => r.parent === quiet.runId)?.supervision
        ?.unavailable
    ) {
      due = s;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert(due, "the quiet job was never checked");
  const child = due.runs.find((r: any) => r.parent === quiet.runId);
  assert.equal(child.status, "running");
  assert(child.supervision.unavailable.retryAt - Date.now() > 4 * minute);
  assert(
    !due.inbox.some((i: any) => i.kind === "review"),
    "an unavailable check asked the user",
  );
});

test("executor progress observed by the daemon moves the next check", async (t) => {
  const { profile } = await import("./executor-routing-fixture.ts");
  const f = await setup({
    executors: { worker: { adapter: "pi" } },
    modules: { quota: { enabled: false } },
  });
  t.after(f.close);
  profile(f.dir + "/state", "worker");
  // Completes one reply now and another once the test releases it.
  writeFileSync(
    f.dir + "/pi",
    "#!" +
      process.execPath +
      "\n" +
      String.raw`
const fs = require("node:fs");
const args = process.argv;
const file = args[args.indexOf("--aeolus-activity") + 1];
fs.readFileSync(0, "utf8");
const emit = (seq) => fs.appendFileSync(file, JSON.stringify({ v: 1, seq, at: Date.now(), kind: "message.completed" }) + "\n");
emit(1);
const timer = setInterval(() => {
  if (!fs.existsSync("more")) return;
  emit(2);
  fs.writeFileSync("emitted", String(Date.now()));
  clearInterval(timer);
  setTimeout(() => console.log("done"), 3000);
}, 50);
`,
    { mode: 0o700 },
  );
  writeFileSync(
    f.dir + "/config/delegation.yaml",
    "supervision: {idleTimeout: 2h}\nassignments:\n  code: {scope: Implement code, executor: worker}\n",
  );
  await f.restart();
  const a = await f.follow("stall");
  const first = await f.until((s) => {
    const c = s.runs.find((r: any) => r.parent === a.runId);
    return c?.supervision?.progressSeq === 1;
  });
  const before = first.runs.find((r: any) => r.parent === a.runId).supervision;
  assert.equal(before.checkAt, before.lastProgressAt + 2 * hour);
  writeFileSync(f.cwd + "/more", "");
  const second = await f.until((s) => {
    const c = s.runs.find((r: any) => r.parent === a.runId);
    return c?.supervision?.progressSeq === 2;
  });
  const after = second.runs.find((r: any) => r.parent === a.runId).supervision;
  assert(after.lastProgressAt > before.lastProgressAt);
  assert.equal(after.checkAt, after.lastProgressAt + 2 * hour);
  assert.equal(after.checkReason, "idle");
});

function liveAttempt() {
  finishAll();
  const clock = { now: t0 };
  const { r, parent } = child(clock, t0, { idleMs: 10000, deferralLimit: 3 });
  const dispatcher = testDispatcher(db, config());
  const path = join(home, "workers", r.attempt!);
  db.put("attempts", {
    id: r.attempt!,
    run: r.id,
    started: t0,
    pid: process.pid,
    birth: identity(process.pid),
  });
  let seq = 0;
  function emit(at: number, record: object) {
    appendFileSync(
      path + ".activity",
      JSON.stringify({ v: 1, seq: ++seq, at, ...record }) + "\n",
    );
  }
  return { r, parent, path, dispatcher, emit };
}

test("an attempt owned by a different job cannot publish, be inspected or receive a signal", (t) => {
  t.mock.method(Date, "now", () => t0 + 10_000);
  const { r, parent, dispatcher, path } = liveAttempt();
  const a = { id: r.attempt!, run: "other", started: t0 };
  db.put("attempts", a);
  const probe = inspector();
  dispatcher.supervisor.inspect = probe.fn;
  dispatcher.supervisor.tick();
  assert.equal(probe.calls.length, 0);
  dispatcher.observe({ ...r, cancel: true });
  assert(!existsSync(path + ".cancel"));
  assert.equal(dispatcher.activity(r.id), undefined);
  writeFileSync(
    path + ".done",
    JSON.stringify({ result: "report for someone else" }),
  );
  dispatcher.observe(r);
  assert.equal(db.run(r.id).status, "running");
  assert.equal(db.run(parent.id).status, "delegated");
  assert.deepEqual(db.get("attempts", a.id), a);
});

test("snapshots project timing and pending decisions without coordination handles", () => {
  const { r } = liveAttempt();
  const s = r.supervision!;
  s.inspection = {
    id: "claim",
    owner: "private owner",
    claimedAt: t0,
    revision: 1,
    progressSeq: 1,
  };
  db.put("runs", r);
  const project = () =>
    JSON.parse(
      JSON.stringify(
        db.snapshot().runs.find((item) => item.id === r.id)!.supervision,
      ),
    );
  assert.deepEqual(project().inspection, { claimedAt: t0 });
  delete s.inspection;
  s.pending = {
    id: "pending",
    binding: "private proof",
    question: "Check this?",
    progressSeq: 1,
    revision: 1,
  };
  db.put("runs", r);
  assert.deepEqual(project().pending, { kind: "question" });
  assert.equal(project().startedAt, t0);
});

for (const backlog of [false, true])
  test(
    "a due check reconciles " +
      (backlog
        ? "a backlog on restart"
        : "progress inside the one-second write window"),
    (t) => {
      let now = t0 + 9600;
      t.mock.method(Date, "now", () => now);
      const { r, dispatcher, emit } = liveAttempt();
      const probe = inspector();
      const operation = { operation: "test", tool: "bash" };
      if (backlog) {
        for (let i = 0; i < 1600; i++) emit(now, { kind: "request.started" });
      } else {
        emit(now, { kind: "tool.started", ...operation });
        dispatcher.observe(db.run(r.id));
      }
      if (backlog) emit(now, { kind: "tool.started", ...operation });
      emit(t0 + 9900, {
        kind: "tool.ended",
        ...operation,
        outcome: "succeeded",
      });
      now = t0 + 10000;
      const d = backlog ? testDispatcher(db, config()) : dispatcher;
      d.supervisor.inspect = probe.fn;
      d.tick();
      assert.equal(probe.calls.length, 0);
      assert.equal(db.run(r.id).activity?.completed, 1);
      assert.equal(stored(r.id).checkAt, t0 + 19900);
      d.supervisor.dispose();
    },
  );

for (const change of [
  "completion",
  "progress",
  "parent change",
  "generation change",
] as const)
  test(
    "inspection cannot publish a stale question after " + change,
    async (t) => {
      t.mock.method(Date, "now", () => t0 + 10000);
      const { r, parent, path, dispatcher: d, emit } = liveAttempt();
      const probe = inspector();
      d.supervisor.inspect = probe.fn;
      d.tick();
      assert.equal(probe.calls.length, 1);
      if (change === "completion")
        writeFileSync(path + ".done", JSON.stringify({ result: "Finished" }));
      else if (change === "progress")
        emit(t0 + 9999, { kind: "message.completed" });
      else if (change === "generation change")
        db.put("subjects", { ...db.subject("s"), generation: "changed" });
      else db.put("runs", { ...parent, child: "replacement" });
      probe.answer({ decision: "needs_user", question: "Still waiting?" });
      await settle();
      assert(
        !db.db
          .prepare("SELECT 1 FROM inbox WHERE source=?")
          .get("inspection:" + r.attempt),
      );
      assert.equal(stored(r.id).last, undefined);
      if (change === "completion") {
        assert.equal(db.run(r.id).status, "completed");
        db.put("runs", { ...db.run(parent.id), status: "completed" });
      }
      if (change === "progress")
        assert.equal(stored(r.id).lastProgressAt, t0 + 9999);
      d.supervisor.dispose();
    },
  );

test("an invalid saved delegation cannot prevent startup or launch a child on restart", (t) => {
  finishAll();
  const original: Run = {
    id: "bad-receipt",
    subject: "s",
    status: "running",
    attempt: "broken",
    text: "Check the plan",
    policy: { targets: { code: "example" }, required: false, instructions: "" },
  };
  db.put("runs", original);
  db.put("attempts", { id: "broken", run: original.id, started: t0 });
  const file = join(home, "workers", "broken.done");
  const receipt = JSON.stringify({
    result: "",
    delegate: { category: "code", task: "Check a plan", checkAfter: "1s" },
  });
  writeFileSync(file, receipt);
  const cfg = {
    ...config(),
    executors: { example: { command: process.execPath, args: [] } },
  };
  let launches = 0;
  for (let turn = 0; turn < 2; turn++) {
    const d = testDispatcher(db, cfg);
    d.collaboration = collaboration;
    t.mock.method(d, "start", () => {
      launches++;
    });
    d.tick();
    assert.equal(db.run(original.id).status, "waiting");
    assert.match(db.run(original.id).question!, /invalid delegation/i);
    assert.equal(db.run(original.id).child, undefined);
    assert.equal(readFileSync(file, "utf8"), receipt);
    d.supervisor.dispose();
  }
  assert.equal(launches, 0);
  const other: Run = {
    id: "another",
    subject: "s",
    status: "running",
    attempt: "usable",
    text: "Other work",
  };
  db.put("runs", other);
  db.put("attempts", { id: "usable", run: other.id, started: t0 });
  writeFileSync(
    join(home, "workers", "usable.done"),
    JSON.stringify({ result: "Done" }),
  );
  testDispatcher(db, cfg).tick();
  assert.equal(db.run(other.id).status, "completed");
});

// One inspection answered with `d`, applied to a fresh quiet child.
async function proposed(d: Decision) {
  finishAll();
  const clock = { now: t0 };
  const fixture = child(clock);
  const probe = inspector();
  fixture.supervisor.inspect = probe.fn as any;
  clock.now = t0 + hour;
  fixture.supervisor.tick();
  probe.answer(d);
  await settle();
  const source = "inspection:" + fixture.r.attempt;
  const item = () =>
    db.db
      .prepare("SELECT body FROM inbox WHERE source=?")
      .all(source)
      .map((row: any) => JSON.parse(row.body));
  return { ...fixture, clock, item };
}

test("a stop proposal asks for approval and records an interruption only once approved", async () => {
  const { r, parent, supervisor, item } = await proposed({
    decision: "investigate_stop",
    reason: "The same compile error repeated 40 times",
  });
  const [notice] = item();
  assert.equal(item().length, 1);
  assert.equal(notice.kind, "confirmation");
  assert.equal(notice.subject, "s");
  assert.match(notice.text, /repeated 40 times/);
  // The full text is a transcript entry addressed by the notice.
  const entry = db.db
    .prepare("SELECT body FROM entries WHERE json_extract(body,'$.id')=?")
    .get(notice.id) as any;
  assert.match(JSON.parse(entry.body).text, /Approve to stop it/);
  db.tx(() =>
    disposition(db, notice.id, "ignore", { questionId: notice.questionId }),
  );
  assert.equal(item()[0].muted, true);
  assert.equal(stored(r.id).pending?.id, notice.questionId);
  // A proposal alone neither stops the child nor changes the parent.
  assert.equal(db.run(r.id).interrupt, undefined);
  assert.equal(db.run(r.id).status, "running");
  assert.equal(db.run(parent.id).status, "delegated");
  assert.throws(
    () => supervisor.answer(notice, { text: "stop it" }),
    /Approve or decline/,
  );
  supervisor.answer(notice, { decision: "approve" });
  const stopped = db.run(r.id);
  assert.equal(stopped.interrupt?.attempt, r.attempt);
  assert.equal(stopped.interrupt?.actor, "user");
  assert.equal(stopped.interrupt?.inspection, notice.questionId);
  assert.match(stopped.interrupt!.reason, /repeated 40 times/);
  assert.equal(stopped.status, "running", "approval is not proof of exit");
  assert.equal(item().length, 0);
});

test("a declined stop keeps the child running and records nothing", async () => {
  const { r, supervisor, item } = await proposed({
    decision: "investigate_stop",
    reason: "No output for three hours",
  });
  supervisor.answer(item()[0], { decision: "decline" });
  assert.equal(db.run(r.id).interrupt, undefined);
  assert.equal(item().length, 0);
});

test("an inspection question is answered beside the live job, never into it", async () => {
  const { r, parent, supervisor, item } = await proposed({
    decision: "needs_user",
    question: "May the job use the shared GPU queue?",
  });
  const [notice] = item();
  assert.equal(notice.kind, "question");
  assert.deepEqual(notice.form, { choices: [], custom: true });
  assert.throws(() => supervisor.answer(notice, { text: " " }), /Enter/);
  assert.throws(
    () => supervisor.answer(notice, { choices: [0], text: "yes" }),
    /Enter/,
  );
  const receipt = supervisor.answer(notice, { text: "Yes, up to two GPUs" });
  // A client finds its own message by the receipt, not by the text.
  const said = db
    .snapshot()
    .entries.find((e) => "itemId" in receipt && e.id === receipt.itemId)!;
  assert.equal(said.role, "You");
  assert.equal(said.text, "Yes, up to two GPUs");
  assert.equal(said.run, parent.id);
  // The parent stays delegated. The answer waits for its next turn.
  assert.equal(db.run(parent.id).status, "delegated");
  assert.equal(db.run(r.id).status, "running");
  const work = db.db
    .prepare("SELECT body FROM work WHERE subject=? AND source=?")
    .get("s", "inspection-answer:" + notice.questionId) as any;
  const record = JSON.parse(work.body);
  assert.equal(record.origin, "user");
  assert.equal(record.run, parent.id);
  assert.match(record.text, /shared GPU queue[\s\S]*two GPUs/);
  assert.equal(item().length, 0);
});

test("progress, settlement or a stale attempt retire an inspection request", async () => {
  let f = await proposed({
    decision: "needs_user",
    question: "Which dataset?",
  });
  const [first] = f.item();
  db.tx(() => {
    const r = db.run(f.r.id);
    f.supervisor.progress(r, f.clock.now + 1);
    db.put("runs", r);
  });
  assert.equal(f.item().length, 0, "progress kept the request");
  f = await proposed({ decision: "investigate_stop", reason: "Stuck" });
  db.tx(() => {
    const r = db.run(f.r.id);
    r.status = "completed";
    f.supervisor.settle(r);
    db.put("runs", r);
  });
  assert.equal(f.item().length, 0, "settlement kept the request");
  // An answer to a retired request cannot reach a later attempt.
  assert.throws(
    () => f.supervisor.answer(first, { text: "the old one" }),
    /job changed/,
  );
  f = await proposed({ decision: "investigate_stop", reason: "Stuck" });
  const [notice] = f.item();
  db.put("runs", { ...db.run(f.r.id), attempt: "newer" });
  assert.throws(
    () => f.supervisor.answer(notice, { decision: "approve" }),
    /job changed/,
  );
  assert.equal(db.run(f.r.id).interrupt, undefined);
});

test("an addressed inspection waits for the user without replacing the question or repeating inference", async () => {
  const question =
    "Should the next job use " + "alternate ".repeat(45) + "queue gamma?";
  const f = await proposed({ decision: "needs_user", question });
  const [notice] = f.item();
  const supervisor = new Supervisor(db, () => f.clock.now);
  const probe = inspector();
  supervisor.inspect = probe.fn;
  f.clock.now += 8 * hour;
  supervisor.recover();
  supervisor.tick();
  assert.equal(probe.calls.length, 0);
  assert.equal(f.item()[0].id, notice.id);
  supervisor.answer(notice, { text: "Use queue gamma" });
  const row = db.db
    .prepare("SELECT body FROM work WHERE source=?")
    .get("inspection-answer:" + notice.questionId)!;
  assert(JSON.parse(String(row.body)).text.includes(question));
  assert.equal(stored(f.r.id).checkAt, f.clock.now + hour);
  assert.throws(
    () => supervisor.answer(notice, { text: "again" }),
    /job changed/,
  );
  supervisor.dispose();
});
for (const change of [
  "progress",
  "receipt",
  "generation",
  "lost process",
  "extra fields",
] as const)
  test("a proposed stop is rechecked on approval after " + change, async () => {
    const f = await proposed({
      decision: "investigate_stop",
      reason: "Same action repeated",
    });
    const [item] = f.item();
    const body: Record<string, unknown> = { decision: "approve" };
    const original = db.subject("s");
    f.supervisor.reconcile = (c) => {
      if (change === "progress") {
        f.supervisor.progress(c, f.clock.now + 1);
        db.put("runs", c);
      } else if (change === "receipt")
        db.put("runs", { ...c, status: "completed" });
    };
    if (change === "generation")
      db.put("subjects", { ...original, generation: "next-generation" });
    if (change === "lost process")
      f.supervisor.processes = () => ({ worker: false, group: true });
    if (change === "extra fields") body.text = "Approve and run another task";
    try {
      assert.throws(() => f.supervisor.answer(item, body));
      assert(!db.run(f.r.id).interrupt);
    } finally {
      db.put("subjects", original);
    }
  });

test("unavailable inspection messages do not publish private client diagnostics", async () => {
  finishAll();
  const clock = { now: t0 + hour };
  const f = child(clock);
  f.supervisor.inspect = async () => {
    throw Error("Private output token=example /home/example/project");
  };
  f.supervisor.tick();
  await settle();
  assert.equal(stored(f.r.id).unavailable?.reason, "Inspection failed");
  f.supervisor.dispose();
});

for (const change of ["progress", "new revision", "settled", "orphan"] as const)
  test(
    "reopening after an older writer retires a stale stop on " + change,
    async () => {
      const f = await proposed({
        decision: "investigate_stop",
        reason: "Repetitive failures",
      });
      const [item] = f.item();
      f.supervisor.dispose();
      const child = db.run(f.r.id);
      // An older writer preserves unknown JSON fields and the inbox row.
      if (change === "progress") child.supervision!.progressSeq++;
      if (change === "new revision") child.supervision!.revision++;
      if (change === "settled") child.status = "completed";
      if (change === "orphan") child.supervision = undefined;
      db.put("runs", child);
      const current = new Supervisor(db, () => f.clock.now);
      current.recover();
      current.recover();
      assert.equal(f.item().length, 0);
      assert.throws(
        () => current.answer(item, { decision: "approve" }),
        /job changed/,
      );
      assert(!db.run(child.id).interrupt);
      current.dispose();
    },
  );

for (const reported of [undefined, "unexpected"])
  test(
    "continuation cannot claim success without its own session receipt: " +
      (reported ?? "missing"),
    () => {
      const { r, parent, dispatcher, path, emit } = liveAttempt();
      db.put("runs", {
        ...r,
        executorResume: true,
        executorSession: "expected",
        resumeFrom: {
          job: "previous",
          attempt: "before",
          workspace: "reviewed",
        },
      });
      if (reported) emit(t0, { kind: "session.started", session: reported });
      writeFileSync(
        path + ".done",
        JSON.stringify({ result: "Looks complete" }),
      );
      dispatcher.observe(db.run(r.id));
      assert.equal(db.run(r.id).status, "uncertain");
      assert.equal(db.run(parent.id).status, "delegated");
      assert.equal(db.run(parent.id).review, undefined);
      db.put("runs", { ...db.run(r.id), status: "completed" });
    },
  );

test("a staged routed continuation cannot block startup after the alias becomes a command", () => {
  finishAll();
  const { parent, r } = child({ now: t0 });
  const route = {
    route: "first",
    model: "test",
    revision: "version",
    fallbackModels: [],
  };
  const job = {
    ...r,
    status: "completed",
    executor: "example",
    category: "code",
    executorSession: "session",
    executorRoute: route,
    executorTarget: { model: "test", modelId: "example", platform: "one" },
  } as const;
  db.put("runs", job);
  const row: Run = {
    ...parent,
    status: "running",
    attempt: "changed-alias",
    policy: { targets: { code: route }, required: false, instructions: "" },
  };
  db.put("runs", row);
  db.put("attempts", { id: row.attempt!, run: parent.id, started: t0 });
  writeFileSync(
    join(home, "workers", row.attempt + ".done"),
    JSON.stringify({
      result: "",
      delegate: { category: "code", task: "Finish testing", resume: true },
    }),
  );
  for (let i = 0; i < 2; i++) {
    const d = testDispatcher(db, {
      ...config(),
      executors: { example: { command: process.execPath, args: [] } },
    });
    d.collaboration = collaboration;
    d.tick();
    assert.equal(db.run(parent.id).status, "waiting");
    assert.equal(db.run(parent.id).child, r.id);
  }
});

test("a sibling remains directly addressable during another job's review", async () => {
  finishAll();
  const { r, parent, supervisor } = child({ now: t0 });
  parent.status = "running";
  parent.attempt = "review-attempt";
  parent.child = "reported";
  parent.group = {
    jobs: ["reported", r.id],
    pending: [],
    reviewing: "reported",
  };
  r.member = { name: "target", after: [], resources: [] };
  db.put("runs", parent);
  db.put("runs", r);
  db.put("runs", {
    ...r,
    id: "reported",
    status: "completed",
    member: { ...r.member, review: "reviewing" },
  });
  const calls: string[] = [];
  supervisor.directions.client = {
    supports: () => true,
    decide: async ({ child }) => {
      calls.push(child.id);
      return { action: "reassign", text: "adjust the target only" };
    },
  };
  supervisor.processes = () => ({ worker: true, group: true });
  const start = (p: Run) =>
    db.tx(() =>
      supervisor.directions.start(p, "revise", {
        expectedRun: parent.id,
        expectedAttempt: parent.attempt,
        expectedJob: r.id,
        expectedJobAttempt: r.attempt,
      }),
    );
  assert.throws(() => start({ ...parent, status: "waiting" }), /changed/);
  assert.throws(() => start({ ...parent, group: undefined }), /changed/);
  start(parent);
  await settle();
  await settle();
  assert.deepEqual(calls, [r.id]);
  assert.equal(db.run(r.id).interrupt?.plan, "reassign");
  assert.equal(db.run(parent.id).group?.reviewing, "reported");
  assert.equal(db.run("reported").interrupt, undefined);
  supervisor.dispose();
});
test("an explicit decision cannot outlive cancellation, rotation, rollback, restart or a missing process", async () => {
  for (const race of [
    "cancel",
    "rotation",
    "rollback",
    "restart",
    "gone",
    "failure",
    "attempt",
  ]) {
    finishAll();
    const { r, parent, supervisor } = child({ now: t0 });
    parent.attempt = "architect";
    db.put("runs", parent);
    let calls = 0;
    const pending = Promise.withResolvers<{
      action: "reassign";
      text: string;
    }>();
    supervisor.directions.client = {
      supports: () => true,
      decide: async () => {
        calls++;
        return pending.promise;
      },
    };
    supervisor.processes = () => ({ worker: true, group: race !== "gone" });
    const start = () =>
      db.tx(() =>
        supervisor.directions.start(parent, "change", {
          expectedRun: parent.id,
          expectedAttempt: parent.attempt,
          expectedJob: r.id,
          expectedJobAttempt: r.attempt,
        }),
      );
    if (race === "rollback") {
      assert.throws(
        () =>
          db.tx(() => {
            start();
            throw Error("rollback");
          }),
        /rollback/,
      );
      await settle();
      assert.equal(calls, 0);
      assert.equal(db.run(r.id).direction, undefined);
      continue;
    }
    start();
    assert.throws(start, /changed/);
    await settle();
    assert.equal(calls, 1);
    const subject = db.subject(r.subject);
    if (race === "cancel")
      db.tx(() => {
        const c = db.run(r.id);
        c.cancel = true;
        supervisor.settle(c);
        db.put("runs", c);
      });
    if (race === "rotation")
      db.put("subjects", { ...subject, model: "rotated" });
    if (race === "attempt") db.put("runs", { ...parent, attempt: "new" });
    if (race === "restart") {
      supervisor.dispose();
      new Supervisor(db, () => t0).recover();
    }
    if (race === "failure") pending.reject(Error("sensitive provider details"));
    else pending.resolve({ action: "reassign", text: "obsolete" });
    await settle();
    db.put("subjects", subject);
    assert.equal(db.run(r.id).direction, undefined, race);
    assert.equal(db.run(r.id).interrupt, undefined, race);
    assert.equal(calls, 1);
    supervisor.dispose();
  }
});

test("explicit requests preempt a probe only on commit and prevent it from proposing a stop", async () => {
  finishAll();
  const clock = { now: t0 };
  const { r, parent, supervisor } = child(clock);
  parent.attempt = "p";
  db.put("runs", parent);
  const probe = inspector();
  supervisor.inspect = probe.fn as any;
  supervisor.directions.client = {
    supports: () => true,
    async decide() {
      return { action: "continue", text: "ok" };
    },
  };
  clock.now += hour;
  supervisor.tick();
  const start = () =>
    db.tx(() =>
      supervisor.directions.start(parent, "go", {
        expectedRun: parent.id,
        expectedAttempt: parent.attempt,
        expectedJob: r.id,
        expectedJobAttempt: r.attempt,
      }),
    );
  const version = () =>
    db.db.prepare("pragma user_version").get()?.user_version;
  const before = version();
  assert.throws(
    () =>
      db.tx(() => {
        start();
        throw Error("rollback");
      }),
    /rollback/,
  );
  await settle();
  assert.equal(version(), before);
  assert.equal(probe.calls[0].signal.aborted, false);
  start();
  await settle();
  assert.equal(version(), 10);
  assert.equal(probe.calls[0].signal.aborted, true);
  probe.answer({ decision: "investigate_stop", reason: "late" });
  await settle();
  assert.equal(stored(r.id).pending, undefined);
  assert.equal(db.run(r.id).interrupt, undefined);
  supervisor.dispose();
});
