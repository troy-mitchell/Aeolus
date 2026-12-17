// Inactivity checks for delegated children: claims, deferrals, restart,
// stale results and the visible fallback while no inspector exists.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  appendFileSync,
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

test("repeated quiet deferrals pause checks with one review and progress resumes them", async () => {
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
  assert.equal(s.paused, true);
  assert.equal(s.checkAt, undefined);
  const notices = db
    .all<any>("inbox")
    .filter((i) => i.source === "supervision:" + r.attempt);
  assert.equal(notices.length, 1);
  assert.match(notices[0].text, /quiet for 120 minutes after 2 checks/);
  clock.now = t0 + 50 * hour;
  supervisor.tick();
  assert.equal(probe.calls.length, 2, "a paused attempt was inspected");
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
    modules: { mainstage: { enabled: false }, quota: { enabled: false } },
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
    modules: { mainstage: { enabled: false }, quota: { enabled: false } },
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

for (const change of ["completion", "progress", "parent change"] as const)
  test(
    "inspection cannot publish a stale question after " + change,
    async (t) => {
      t.mock.method(Date, "now", () => t0 + 10000);
      const { r, parent, path, dispatcher: d, emit } = liveAttempt();
      const probe = inspector();
      d.supervisor.inspect = probe.fn;
      let applied = 0;
      d.supervisor.apply = () => {
        applied++;
      };
      d.tick();
      assert.equal(probe.calls.length, 1);
      if (change === "completion")
        writeFileSync(path + ".done", JSON.stringify({ result: "Finished" }));
      else if (change === "progress")
        emit(t0 + 9999, { kind: "message.completed" });
      else db.put("runs", { ...parent, child: "replacement" });
      probe.answer({ decision: "needs_user", question: "Still waiting?" });
      await settle();
      assert.equal(applied, 0);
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
