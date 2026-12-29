import { test, after, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  chmodSync,
} from "node:fs";
import { EventEmitter, once } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { spawnSync } from "node:child_process";
import childProcess from "node:child_process";
import net from "node:net";
import { setImmediate as flush } from "node:timers/promises";
import type { NativeInput, Run, Subject } from "../src/core/db.ts";

const root = mkdtempSync("/tmp/ae-fault-");
const home = root + "/state";
process.env.AEOLUS_HOME = home;
process.env.AEOLUS_CONFIG = root + "/config/config.json";
mkdirSync(home + "/workers", { recursive: true, mode: 0o700 });
mkdirSync(root + "/project");
const { Store } = await import("../src/core/db.ts");
const { testDispatcher } = await import("./runtime.ts");
const { workspace, config, id, identity } =
  await import("../src/core/config.ts");
const { publish } = await import("../src/core/inbox.ts");
const { snapshot } = await import("../src/server/http.ts");
const { precedingReply } = await import("../src/modules/mainstage/context.ts");
const { base, append, reconcile, syncTimeline } =
  await import("../src/control/inputs.ts");
const { rotate } = await import("../src/modules/sessions/index.ts");
after(() => rmSync(root, { recursive: true, force: true }));
function fixture() {
  const db = new Store(),
    d = testDispatcher(db, config());
  const s: Subject = {
    id: id(),
    title: "test",
    adapter: "claude",
    session: id(),
    turns: 0,
    resume: false,
    ...workspace(root + "/project"),
  };
  db.create(s);
  const r: Run = {
    id: id(),
    attempt: id(),
    session: s.session,
    subject: s.id,
    status: "running",
    text: "test",
  };
  db.put("runs", r);
  db.put("attempts", { id: r.attempt!, started: 0 });
  const close = () => {
    if (db.db.isOpen) {
      db.db.exec("DELETE FROM owner");
      db.db.close();
    }
  };
  return { db, s, r, d, close };
}
test("reject a shared state directory before opening any database", () => {
  const dir = root + "/shared";
  mkdirSync(dir);
  chmodSync(dir, 0o755);
  const p = spawnSync(process.execPath, ["src/daemon.ts"], {
    env: { ...process.env, AEOLUS_HOME: dir },
    timeout: 30000,
    encoding: "utf8",
  });
  assert.equal(p.status, 1);
  assert.match(p.stderr, /must be private/);
});
test("only unacknowledged writes turn unknown after connection loss", async (t) => {
  const { db, r, close } = fixture();
  const sockets: EventEmitter[] = [];
  t.mock.method(net, "createConnection", () => {
    const socket = Object.assign(new EventEmitter(), {
      setTimeout: () => {},
      end: (payload: string) => {
        assert.equal(JSON.parse(payload).prompt, "hello");
      },
    });
    sockets.push(socket);
    return socket;
  });
  syncBuiltinESMExports();
  try {
    const send = () => append(db, r, "hello", true).inputId;
    const status = (key: string) => db.get<NativeInput>("inputs", key).status;
    const rejected = send();
    writeFileSync(
      base(r) + ".inputs",
      JSON.stringify({ [rejected]: "rejected" }),
    );
    reconcile(db, r, false);
    const lost = send(),
      accepted = send(),
      pending = send();
    // A locally rejected write never opens a socket. Each remaining
    // write waits for the previous connection to finish.
    await flush();
    assert.equal(sockets.length, 0);
    await flush();
    assert.equal(sockets.length, 1);
    sockets[0].emit("connect");
    sockets[0].emit("error", new Error("connection reset"));
    sockets[0].emit("close");
    await flush();
    assert.equal(sockets.length, 2);
    sockets[1].emit("connect");
    writeFileSync(
      base(r) + ".inputs",
      JSON.stringify({ [accepted]: "completed" }),
    );
    reconcile(db, r, false);
    sockets[1].emit("error", new Error("late reset"));
    sockets[1].emit("close");
    await flush();
    assert.equal(sockets.length, 3);
    sockets[2].emit("connect");
    assert.equal(status(lost), "unknown");
    assert.equal(status(accepted), "completed");
    assert.equal(status(rejected), "rejected");
    assert.equal(status(pending), "sending");
    close();
    sockets[2].emit("error", new Error("after shutdown"));
    sockets[2].emit("close");
    await flush();
    assert.equal(sockets.length, 3);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    close();
  }
});
test("a pending question observed during send blocks another writer, legacy reply IDs survive rotation", () => {
  const { db, d, s, r, close } = fixture();
  try {
    writeFileSync(
      base(r) + ".done",
      JSON.stringify({ question: "continue?", result: "" }),
    );
    const result = d.action("/v1/subjects/" + s.id + "/send", {
      text: "unrelated",
    });
    assert.equal(result.delivery, "rejected");
    assert.equal(db.run(r.id).status, "waiting");
    d.action("/v1/subjects/" + s.id + "/rotate", {});
    assert(db.subject(s.id).rotatePending);
    d.action("/v1/runs/" + r.id + "/cancel", {});
    db.entry(s.id, "Architect", "earlier", r.id, "legacy");
    rotate(db, s);
    assert(
      workHistory(db, s.id).some(
        (e) => e.operation === "legacy" && e.text === "earlier",
      ),
    );
    assert.throws(
      () => d.start({ ...r, parent: id(), executor: "removed" }, s),
      /Executor not configured/,
    );
  } finally {
    close();
  }
});
test("worker spawn and stdin faults cannot release an outstanding write claim", async (t) => {
  const { db, d, s, r, close } = fixture();
  const fake = Object.assign(new EventEmitter(), {
    stdin: Object.assign(new EventEmitter(), { end() {} }),
    unref() {},
  });
  t.mock.method(childProcess, "spawn", () => fake);
  syncBuiltinESMExports();
  try {
    d.start(r, s);
    fake.emit("error", new Error("spawn failed"));
    fake.stdin.emit("error", new Error("broken pipe"));
    const attempt = db.get<{ id: string; started: number }>(
      "attempts",
      r.attempt!,
    );
    db.put("attempts", { ...attempt, started: 0 });
    d.observe(r);
    assert.equal(db.run(r.id).status, "uncertain");
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    close();
  }
});

test("a zombie process cannot hold the daemon or worker identity", async () => {
  const { spawn } = await import("node:child_process");
  const { identity } = await import("../src/core/config.ts");
  const child = spawn("python3", [
    "-c",
    `
import os,sys
pid=os.fork()
if not pid: os._exit(0)
try:
 os.waitid(os.P_PID,pid,os.WEXITED|os.WNOWAIT)
 print(pid,flush=True)
 sys.stdin.read()
finally:
 os.waitpid(pid,0)
`,
  ]);
  const exit = once(child, "close");
  try {
    const [data] = await once(child.stdout, "data");
    assert(Number(data) > 0);
    assert.equal(identity(Number(data)), undefined);
  } finally {
    child.stdin.end();
    await exit;
  }
});

test("identical tool calls refresh activity only on new evidence", () => {
  const { db, d, r, close } = fixture();
  try {
    const started = Date.now();
    db.put("attempts", {
      id: r.attempt!,
      started,
      pid: process.pid,
      birth: "stale",
    });
    for (const at of [started, started + 1]) {
      writeFileSync(
        base(r) + ".progress",
        JSON.stringify({ text: "Read", at }),
      );
      d.observe(r);
      assert.equal(db.run(r.id).activityAt, at);
      const seq = db.seq();
      d.observe(r);
      assert.equal(db.seq(), seq);
    }
  } finally {
    close();
  }
});

test("a late result survives restart, wins over stale confirmation and is applied once", async () => {
  const { db, d, r, s, close } = fixture();
  const input = append(db, r, "late", true);
  d.observe(r);
  assert.equal(db.run(r.id).issue, "worker_lost");
  close();
  const reopened = new Store();
  try {
    const dispatcher = testDispatcher(reopened, config());
    const path = "/v1/runs/" + r.id + "/resolve";
    const resolve = () => dispatcher.action(path, { confirmStopped: true });
    writeFileSync(
      base(r) + ".inputs",
      JSON.stringify({ [input.inputId]: "completed" }),
    );
    writeFileSync(
      base(r) + ".done",
      JSON.stringify({ result: "late answer", usage: { output_tokens: 5 } }),
    );
    assert.throws(
      () =>
        dispatcher.action(path, { confirmStopped: true, expectedIssue: null }),
      /Run changed/,
    );
    assert.throws(resolve, /result arrived/);
    dispatcher.tick();
    dispatcher.tick();
    const done = reopened.run(r.id);
    assert.equal(done.status, "completed");
    assert.equal(done.result, "late answer");
    assert.equal(done.issue, undefined);
    assert.equal(
      reopened.get<NativeInput>("inputs", input.inputId).status,
      "completed",
    );
    assert.equal(reopened.subject(s.id).turns, 1);
    assert.deepEqual(done.usage, { output_tokens: 5 });
    assert.throws(resolve, /State changed/);
  } finally {
    reopened.db.exec("DELETE FROM owner");
    reopened.db.close();
  }
});

test("manual resolution refuses live identities and ignores reused PIDs", async () => {
  const { identity } = await import("../src/core/config.ts");
  const { db, d, r, close } = fixture();
  try {
    d.observe(r);
    const resolve = () =>
      d.action("/v1/runs/" + r.id + "/resolve", { confirmStopped: true });
    const live = { pid: process.pid, birth: identity(process.pid) };
    db.put("attempts", { id: r.attempt!, ...live });
    assert.throws(resolve, /still running/);
    db.put("attempts", { id: r.attempt!, started: 0 });
    writeFileSync(base(r) + ".pid", JSON.stringify(live));
    assert.throws(resolve, /still running/);
    writeFileSync(base(r) + ".pid", JSON.stringify({ ...live, birth: "old" }));
    resolve();
    writeFileSync(base(r) + ".done", JSON.stringify({ result: "too late" }));
    d.tick();
    assert.equal(db.run(r.id).result, "Confirmed stopped");
  } finally {
    close();
  }
});

test("a client that outlives its worker is shown until it has ended", async () => {
  const { db, d, r, close } = fixture();
  const { browserState } = await import("../src/server/browser-state.ts");
  const client = childProcess.spawn(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)"],
    { detached: true, stdio: "ignore" },
  );
  const exit = once(client, "exit");
  try {
    const { pid } = client;
    writeFileSync(
      base(r) + ".pid",
      JSON.stringify({ pid, birth: identity(pid!) }),
    );
    d.tick();
    assert.equal(db.run(r.id).status, "uncertain");
    assert.equal(db.run(r.id).issue, "worker_lost");
    assert.match(db.run(r.id).result!, /client was still running/);
    const shown = () => {
      const { state } = JSON.parse(JSON.stringify(browserState(d)("")));
      return state.runs.find((v: Run) => v.id === r.id).clientAlive;
    };
    assert.equal(shown(), true);
    const resolve = () =>
      d.action("/v1/runs/" + r.id + "/resolve", { confirmStopped: true });
    assert.throws(
      resolve,
      RegExp(`Process ${pid} of this run is still running`),
    );
    // An earlier version left the run without this evidence.
    db.put("runs", { ...db.run(r.id), clientAlive: undefined });
    d.tick();
    assert.equal(db.run(r.id).clientAlive, true);
    const seq = db.seq();
    d.tick();
    assert.equal(db.seq(), seq);
    client.kill("SIGKILL");
    await exit;
    d.tick();
    assert.equal(db.run(r.id).status, "uncertain");
    assert.equal(shown(), undefined);
    resolve();
    assert.equal(db.run(r.id).status, "failed");
  } finally {
    client.kill("SIGKILL");
    close();
  }
});

test("rotation bounds intermediate replies and excludes background titles from user instructions", () => {
  const { db, s, r, close } = fixture();
  try {
    db.put("runs", {
      ...r,
      status: "completed",
      ended: Date.now(),
      result: "final",
    });
    db.entry(s.id, "You", "keep this", r.id);
    db.entry("main", "You", "background notice", r.id);
    for (let i = 0; i < 100; i++)
      db.entry(s.id, "Architect", "x".repeat(550), r.id, "command-" + i);
    rotate(db, s);
    const next = db.run(db.enqueue(s, "next").runId);
    const { packet, prompt } = packetFor(db, s, next, id(), 64000);
    assert.match(prompt, /keep this/);
    assert.doesNotMatch(prompt, /background notice/);
    assert(packet.references.length < 100);
    assert(workHistory(db, s.id).some((e) => e.operation === "command-99"));
    assert.match(prompt, /final/);
    rotate(db, s);
    assert.equal(packetFor(db, s, next, id(), 64000).prompt, prompt);
  } finally {
    close();
  }
});

test("confirmed group exit releases one interrupted review with the original partial report", () => {
  const { db, r, s, d, close } = fixture();
  try {
    const parent: Run = {
      id: id(),
      subject: s.id,
      status: "delegated",
      child: r.id,
      text: "Verify",
    };
    r.parent = parent.id;
    db.put("runs", parent);
    db.put("runs", r);
    const path = base(r);
    writeFileSync(path + ".pid", JSON.stringify({ pid: process.pid }));
    writeFileSync(
      path + ".done",
      JSON.stringify({ error: "Executor exited", result: "Two tests remain" }),
    );
    d.observe(r);
    assert.equal(db.run(r.id).status, "uncertain");
    assert.equal(db.run(r.id).issue, "process_alive");
    assert.equal(db.run(parent.id).status, "delegated");
    const resolve = () =>
      d.action("/v1/runs/" + r.id + "/resolve", {
        confirmStopped: true,
        expectedAttempt: r.attempt,
      });
    assert.throws(resolve, /still running/);
    writeFileSync(path + ".pid", "{}");
    resolve();
    const ready = db.run(parent.id);
    assert.equal(ready.status, "queued");
    const report = JSON.parse(ready.review!);
    assert.equal(report.interruption.established, "user");
    assert(report.interruption.unknownEffects);
    assert.equal(report.resumable, false);
    assert.equal(report.report, "Two tests remain");
    assert(!ready.question);
    assert.throws(resolve, /State changed/);
    assert.equal(db.run(parent.id).recoveries, 1);
  } finally {
    close();
  }
});

test("a failed preflight records a job that never started for the architect", async (t) => {
  const { db, s, r, d, close } = fixture();
  try {
    const parent: Run = {
      id: id(),
      subject: s.id,
      status: "delegated",
      child: r.id,
      text: "Verify",
    };
    db.put("runs", parent);
    db.put("runs", {
      ...r,
      status: "queued",
      attempt: undefined,
      parent: parent.id,
      executor: "missing",
    });
    t.mock.method(db, "active", () => [db.run(parent.id), db.run(r.id)]);
    d.tick();
    const child = db.run(r.id);
    assert.equal(child.status, "failed");
    assert.equal(child.issue, "launch_failed");
    assert.equal(child.interruption?.established, "not_started");
    assert.equal(child.interruption?.unknownEffects, false);
    assert.equal(child.attempt, undefined);
    assert.equal(
      JSON.parse(db.run(parent.id).review!).interruption.established,
      "not_started",
    );
    const { history } = await import("../src/modules/sessions/work.ts");
    assert.match(history(db, s.id).at(-1)!.text, /not_started/);
  } finally {
    close();
  }
});

test("a surviving child group prevents a stale workspace release", async () => {
  const { db, d, r, close } = fixture();
  const child = childProcess.spawn("python3", [
    "-c",
    `
import os,sys
r,w=os.pipe()
leader=os.fork()
if not leader:
 os.setpgid(0,0)
 os.read(r,1)
 os._exit(0)
os.setpgid(leader,leader)
member=os.fork()
if not member:
 os.setpgid(0,leader)
 sys.stdin.read()
 os._exit(0)
os.setpgid(member,leader)
os.write(w,b'x')
os.waitpid(leader,0)
print(leader,flush=True)
os.waitpid(member,0)
`,
  ]);
  try {
    const [pid] = await once(child.stdout, "data");
    d.observe(r);
    d.observe(r);
    const path = "/v1/runs/" + r.id + "/resolve";
    const resolve = () =>
      d.action(path, { confirmStopped: true, expectedAttempt: r.attempt });
    assert.throws(
      () => d.action(path, { confirmStopped: true, expectedAttempt: id() }),
      /Run changed/,
    );
    writeFileSync(base(r) + ".pid", JSON.stringify({ pid: Number(pid) }));
    assert.throws(resolve, /still running/);
    const stopped = once(child, "close");
    child.stdin.end();
    await stopped;
    resolve();
    assert.equal(db.run(r.id).status, "failed");
  } finally {
    child.stdin.end();
    close();
  }
});

test("reject unknown categories, missing aliases and repeated tasks before scheduling", async () => {
  const { db, d, r, close } = fixture();
  const { collaboration } = await import("../src/modules/delegation/index.ts");
  try {
    const submit = () => {
      collaboration.delegate(
        db,
        r,
        { category: "code", task: "fix  this" },
        d.cfg,
      );
      assert.equal(r.status, "waiting");
      assert.equal(r.child, undefined);
      return r.question!;
    };
    r.policy = { required: false, targets: {}, instructions: "" };
    assert.match(submit(), /unavailable/);
    r.policy.targets.code = "missing";
    assert.match(submit(), /unavailable/);
    d.cfg.executors.missing = { command: "/bin/false", args: [] };
    r.history = [JSON.stringify(["code", "fix this"])];
    assert.match(submit(), /already delegated/);
  } finally {
    close();
  }
});

test("a legacy count never blocks distinct work through 500 handoffs", async () => {
  const { db, s, d, r, close } = fixture();
  const { collaboration } = await import("../src/modules/delegation/index.ts");
  try {
    d.cfg.executors = { worker: { command: "/bin/false", args: [] } };
    r.policy = {
      required: false,
      targets: { code: "worker" },
      instructions: "",
    };
    Object.assign(r, { consecutiveHandoffs: 10 });
    db.put("runs", r);
    const parent = db.run(r.id);
    db.tx(() => {
      for (let i = 1; i <= 500; i++) {
        parent.status = "running";
        collaboration.delegate(
          db,
          parent,
          { category: "code", task: "Implement distinct parser case " + i },
          d.cfg,
        );
        assert.equal(String(parent.status), "delegated", String(i));
        const child = db.run(parent.child!);
        assert.equal(child.text, "Implement distinct parser case " + i);
        db.put("runs", {
          ...child,
          status: "completed",
          result: "Passed case " + i,
        });
      }
    });
    const visible = db.snapshot().runs.find((x) => x.id === r.id)!;
    assert(!("history" in visible));
    assert(!("delegationEvidence" in visible));
    assert.equal(db.run(r.id).history?.length, 500);

    db.put("runs", {
      ...parent,
      status: "completed",
      ended: Date.now(),
      result: "final",
    });
    rotate(db, s);
    assert.equal(
      workHistory(db, s.id).filter(
        (e) => e.kind === "job" && e.source.startsWith("legacy:job:"),
      ).length,
      3,
    );
  } finally {
    close();
  }
});

test("an old count pause survives tick until its own answer is supplied", () => {
  const { db, d, r, close } = fixture();
  try {
    const questionId = id();
    db.put("runs", {
      ...r,
      consecutiveHandoffs: 10,
      questionId,
      status: "waiting",
      question:
        "Ten consecutive handoffs. Review the results and specify what remains, or cancel.",
    });
    d.tick();
    assert.equal(db.run(r.id).status, "waiting");
    assert.throws(() =>
      d.action("/v1/runs/" + r.id + "/answer", {
        questionId: id(),
        text: "continue",
      }),
    );
    d.action("/v1/runs/" + r.id + "/answer", { questionId, text: "continue" });
    assert.equal(db.run(r.id).answer, "continue");
  } finally {
    close();
  }
});
test("unchanged evidence and a rephrased task get one architect review before asking", async () => {
  const { db, d, r, s, close } = fixture();
  const { collaboration } = await import("../src/modules/delegation/index.ts");
  try {
    d.cfg.executors = { worker: { command: "/bin/false", args: [] } };
    r.policy = {
      required: false,
      targets: { code: "worker" },
      instructions: "",
    };
    const submit = (verb: string) => {
      r.status = "running";
      collaboration.delegate(
        db,
        r,
        {
          category: "code",
          task:
            verb +
            " the same parser regression in tests/parser.ts with a focused test",
        },
        d.cfg,
      );
      return db.run(r.id).status;
    };
    const report = () =>
      db.put("runs", {
        ...db.run(r.child!),
        status: "completed",
        result: "Blocked because the parser fixture is missing",
      });
    assert.equal(submit("Check"), "delegated");
    report();
    assert.equal(submit("Investigate"), "delegated");
    report();
    writeFileSync(s.cwd + "/new-evidence", "fixed");
    assert.equal(submit("Revisit"), "delegated");
    report();
    assert.equal(submit("Verify"), "queued");
    assert.match(packetFor(db, s, r, id(), 16000).prompt, /repeated/i);
    assert.equal(submit("Inspect"), "waiting");
    assert.match(r.question!, /progress/);
    assert.equal(db.run(r.id).history?.length, 3);
  } finally {
    close();
  }
});

test("Codex rotates its native thread and usage baseline", () => {
  const { db, d, s, r, close } = fixture();
  try {
    s.adapter = "codex";
    db.put("subjects", s);

    const nativeSession = id();
    writeFileSync(
      base(r) + ".done",
      JSON.stringify({
        result: "answer",
        nativeSession,
        totals: { input_tokens: 15 },
        usage: { input_tokens: 15 },
      }),
    );
    d.observe(r);
    const resumed = db.subject(s.id);
    assert.equal(resumed.session, nativeSession);
    assert.equal(db.run(r.id).session, nativeSession);
    assert.equal(resumed.nativeUsage?.input_tokens, 15);
    rotate(db, resumed);
    assert.equal(db.subject(s.id).nativeUsage, undefined);
    assert.notEqual(db.subject(s.id).session, nativeSession);
  } finally {
    close();
  }
});

test("a missing Codex executable preserves the original question for another answer", async () => {
  const { db, d, r, s, close } = fixture();
  try {
    const { runWorker } = await import("../src/control/worker.ts");
    const { architect } = await import("../src/modules/architects/index.ts");
    const questionId = id();
    Object.assign(r, { questionId, question: "Proceed?", answer: "yes" });
    db.put("runs", r);
    await runWorker(
      base(r),
      {
        adapter: "codex",
        session: s.session,
        resume: true,
        prompt: "yes",
        commandId: r.attempt!,
        timeoutMs: 5000,
      },
      (spec) => ({ ...architect(spec), bin: root + "/missing" }),
    );
    d.observe(r);
    const saved = db.run(r.id);
    assert.equal(saved.status, "waiting");
    assert.equal(saved.questionId, questionId);
    assert.equal(saved.answer, undefined);
  } finally {
    close();
  }
});

test("thread-bound instructions rotate only at the next run boundary", async (t) => {
  const { db, d, s, close } = fixture();
  const { codex } = await import("../src/modules/architects/codex/adapter.ts");
  const { noAssignments } =
    await import("../src/modules/delegation/setting.ts");
  const specs: any[] = [];
  const fake = Object.assign(new EventEmitter(), {
    stdin: Object.assign(new EventEmitter(), {
      end(data: string) {
        specs.push(JSON.parse(data));
      },
    }),
    unref() {},
  });
  t.mock.method(childProcess, "spawn", () => fake);
  syncBuiltinESMExports();
  try {
    d.cfg.architect.adapter = s.adapter = "codex";
    let rules: string | undefined = "initial";
    d.collaboration = { prepare: () => rules, delegate() {} };
    for (const [next, resume] of [
      ["initial", true],
      ["revised", false],
      [undefined, false],
      [undefined, true],
    ] as const) {
      s.resume = true;
      s.sessionKey = codex.sessionKey!(rules);
      db.put("subjects", s);
      rules = next;
      const r = db.run(db.enqueue(s, "inspect").runId);
      d.start(r, s);
      const spec = specs.at(-1);
      assert.equal(spec.resume, resume);
      // Native guidance is per attempt. It must not enter the binding key
      // or introduce another rotation on the next unassigned request.
      assert.equal(spec.instructions, next ?? noAssignments);
      if (!next) {
        assert.equal(spec.delegation, false);
        assert.deepEqual(spec.tool.categories, []);
        assert.equal(spec.tool.planning, undefined);
      }
      assert.equal(db.subject(s.id).sessionKey, codex.sessionKey!(next));
    }
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    close();
  }
});

test("invalid control JSON advances the native baseline on a resumed Codex turn", async () => {
  const { db, d, s, r, close } = fixture();
  try {
    s.adapter = "codex";
    s.resume = true;
    s.nativeUsage = { input_tokens: 10 };
    db.put("subjects", s);
    const { runWorker } = await import("../src/control/worker.ts");
    const { architect } = await import("../src/modules/architects/index.ts");
    const lines = [
      { id: "init", result: {} },
      { id: "thread", result: { thread: { id: s.session } } },
      { id: "turn", result: { turn: { id: "t" } } },
      {
        method: "item/completed",
        params: {
          threadId: s.session,
          turnId: "t",
          item: { type: "userMessage", clientId: r.attempt },
        },
      },
      {
        method: "item/completed",
        params: {
          threadId: s.session,
          turnId: "t",
          item: { type: "agentMessage", text: '{"question":""}' },
        },
      },
      {
        method: "thread/tokenUsage/updated",
        params: {
          threadId: s.session,
          turnId: "t",
          tokenUsage: { total: { inputTokens: 15 } },
        },
      },
      {
        method: "turn/completed",
        params: { threadId: s.session, turn: { id: "t", status: "completed" } },
      },
    ]
      .map((event) => JSON.stringify(event))
      .join("\n");
    await runWorker(
      base(r),
      {
        adapter: s.adapter,
        session: s.session,
        previousUsage: s.nativeUsage,
        resume: true,
        prompt: "answer",
        commandId: r.attempt!,
        timeoutMs: 5000,
      },
      (spec) => ({
        ...architect(spec),
        bin: process.execPath,
        args: [
          "-e",
          `process.stdin.resume();console.log(${JSON.stringify(lines)})`,
        ],
      }),
    );
    d.observe(r);
    assert.equal(db.run(r.id).status, "failed");
    assert.deepEqual(db.run(r.id).usage, { input_tokens: 5 });
    assert.deepEqual(db.subject(s.id).nativeUsage, { input_tokens: 15 });
  } finally {
    close();
  }
});

test("unconfirmed first turn exposes its actual native handle without enabling resume", () => {
  const { s, r, db, d, close } = fixture();
  try {
    const native = id();
    writeFileSync(base(r) + ".session", JSON.stringify(native));
    writeFileSync(
      base(r) + ".done",
      JSON.stringify({ result: "", unconfirmed: true, error: "unconfirmed" }),
    );
    d.observe(r);
    assert.equal(db.run(r.id).session, native);
    assert.equal(
      db.get<{ nativeSession: string }>("attempts", r.attempt!).nativeSession,
      native,
    );
    assert.equal(db.subject(s.id).resume, false);
  } finally {
    close();
  }
});

const { prepare: packetFor, adopt } =
  await import("../src/modules/sessions/index.ts");
const { history: workHistory } =
  await import("../src/modules/sessions/work.ts");
const { Handoffs } = await import("../src/modules/handoff/index.ts");
test("a legacy quota receipt survives a failed lookup without admitting a writer", async (t) => {
  const { db, s, r, d, close } = fixture();
  t.after(close);
  const h = new Handoffs();
  r.status = "queued";
  r.handoffPending = true;
  writeFileSync(
    base(r) + ".quota",
    JSON.stringify({ state: "exhausted", checkedAt: Date.now(), windows: [] }),
  );
  const prepare = () => h.prepare(db, d.cfg, d.quotas, s, r);
  assert.throws(prepare, /disabled/);
  d.cfg.architect.autoHandoff = true;
  const probe = t.mock.method(d.quotas, "refresh", async () => {
    throw Error("disconnected");
  });
  assert.equal(prepare(), false);
  assert.equal(prepare(), false);
  h.prune([{ ...r, status: "cancelled" }]);
  await flush();
  assert.equal(prepare(), false);
  const wait = db.run(r.id);
  assert.equal(wait.status, "waiting_quota");
  assert.equal(wait.quotaWait?.availability, "unknown");
  assert(wait.exhaustedAt);
  assert.equal(probe.mock.callCount(), 1);
  h.prune([r]);
  await flush();
  assert.equal(prepare(), false);
  assert.equal(probe.mock.callCount(), 1);
  t.mock.method(Date, "now", () => wait.exhaustedAt! + 61000);
  assert.throws(
    () =>
      h.prepare(db, d.cfg, d.quotas, s, {
        ...wait,
        exhaustedAt: undefined,
      }),
    /expired/,
  );
  const restored = new Handoffs();
  assert(!restored.prepare(db, d.cfg, d.quotas, s, db.run(r.id)));
  d.action("/v1/runs/" + r.id + "/cancel", {});
  await flush();
  assert.equal(db.run(r.id).status, "cancelled");
  assert.equal(db.subject(s.id).adapter, "claude");
});

test("a handoff carries confirmed corrections and review evidence, and rolls back an oversized checkpoint", (t) => {
  const { db, s, r, d, close } = fixture();
  t.after(close);
  s.adapter = "codex";
  db.put("subjects", s);
  r.notify = true;
  r.handoffPending = true;
  writeFileSync(
    base(r) + ".quota",
    JSON.stringify({ state: "exhausted", checkedAt: Date.now(), windows: [] }),
  );
  r.status = "queued";
  r.review = "verify result";
  r.history = ["prior delegation"];
  db.put("runs", r);
  for (const status of ["completed", "rejected"]) {
    const input = { id: id(), status, run: r.id };
    db.put("inputs", input);
    db.entry(s.id, "You", status, r.id, input.id);
  }
  const child = { id: id(), parent: r.id, subject: s.id };
  db.put("runs", child);
  db.entry(s.id, "Execution result", "evidence", child.id);
  adopt(db, s);
  const data = packetFor(db, s, r, id(), 64000);
  assert.match(data.prompt, /completed/);
  assert.doesNotMatch(data.prompt, /rejected/);
  assert.match(data.prompt, /evidence/);
  assert(data.prompt.includes(r.review));
  assert(data.prompt.includes(r.history[0]));
  d.cfg.architect.autoHandoff = true;
  d.quotas.record("claude", {
    state: "available",
    checkedAt: Date.now(),
    windows: [],
  });
  const h = new Handoffs();
  const prepare = () =>
    h.prepare(db, d.cfg, d.quotas, db.subject(s.id), db.run(r.id));
  d.cfg.contextWindow = 5;
  assert.throws(() => d.start(db.run(r.id), db.subject(s.id)), /context limit/);
  assert.equal(db.subject(s.id).session, s.session);
  assert.equal(db.run(r.id).handoff, undefined);
  d.cfg.contextWindow = 64000;
  assert(prepare());
  assert.equal(db.subject(s.id).adapter, "claude");
  assert.equal(db.run(r.id).handoff?.session, s.session);
});

test("quota failures preserve partial replies and retire a cancelled first session", (t) => {
  const { db, d, r, s, close } = fixture();
  t.after(close);
  d.cfg.architect.autoHandoff = true;
  const out = {
    error: "quota",
    exhausted: true,
    result: "",
    nativeSession: id(),
    replies: [{ commandIds: [r.attempt], text: "partial" }],
  };
  writeFileSync(base(r) + ".done", JSON.stringify(out));
  writeFileSync(
    base(r) + ".quota",
    JSON.stringify({ state: "exhausted", checkedAt: Date.now(), windows: [] }),
  );
  d.observe(r);
  assert.equal(db.subject(s.id).session, out.nativeSession);
  assert(
    workHistory(db, s.id).some(
      (e) => e.kind === "report" && e.text === "partial",
    ),
  );
  assert.equal(db.run(r.id).handoffPending, true);
  d.end(r, "cancelled", "Cancelled");
  assert.equal(db.run(r.id).handoffPending, undefined);
  assert.notEqual(db.subject(s.id).session, out.nativeSession);
});

test("preflight rechecks source availability and a failed attempt cannot replay after restart", async (t) => {
  const { d, s, r, db, close } = fixture();
  t.after(close);
  d.cfg.architect.autoHandoff = true;
  const at = Date.now();
  d.quotas.record("claude", { state: "exhausted", checkedAt: at, windows: [] });
  t.mock.method(d.quotas, "refresh", async () => {
    d.quotas.record("codex", {
      state: "available",
      checkedAt: at,
      windows: [],
    });
  });
  const h = new Handoffs();
  r.status = "queued";
  assert(!h.prepare(db, d.cfg, d.quotas, s, r));
  assert.equal(r.handoffPending, undefined);
  await flush();
  d.quotas.record("claude", {
    state: "available",
    checkedAt: at + 1,
    windows: [],
  });
  assert(h.prepare(db, d.cfg, d.quotas, s, r));
  assert.equal(s.adapter, "claude");
  r.handoffPending = true;
  const reopened = testDispatcher(db, d.cfg);
  const retry = () => new Handoffs().prepare(db, d.cfg, reopened.quotas, s, r);
  assert.throws(retry, /expired/);
  writeFileSync(
    base(r) + ".quota",
    JSON.stringify({ state: "exhausted", checkedAt: at - 61000, windows: [] }),
  );
  assert.throws(retry, /expired/);
});

test("launch validation rolls back the switch and preserves the previous usage baseline", (t) => {
  const { d, s, r, db, close } = fixture();
  t.after(close);
  d.cfg.architect.autoHandoff = true;
  s.adapter = "codex";
  s.resume = true;
  db.put("subjects", s);
  const totals = { input_tokens: 50 };
  writeFileSync(
    base(r) + ".quota",
    JSON.stringify({ state: "exhausted", checkedAt: Date.now(), windows: [] }),
  );
  writeFileSync(
    base(r) + ".done",
    JSON.stringify({
      result: "",
      error: "quota",
      exhausted: true,
      nativeSession: s.session,
      totals,
    }),
  );
  d.observe(r);
  d.quotas.record("claude", {
    state: "available",
    checkedAt: Date.now(),
    windows: [],
  });
  d.cfg.contextWindow = 2000;
  d.collaboration = {
    prepare: () => "x".repeat(7000),
    delegate() {},
  };
  assert.throws(() => d.start(db.run(r.id), db.subject(s.id)), /Input exceeds/);
  assert.equal(db.subject(s.id).adapter, "codex");
  assert.equal(db.subject(s.id).session, s.session);
  assert.deepEqual(db.subject(s.id).nativeUsage, totals);
  assert.equal(db.run(r.id).handoff, undefined);
  assert(db.run(r.id).handoffPending);
  d.end(db.run(r.id), "failed", "no transfer");
  assert.equal(db.subject(s.id).session, s.session);
});

for (const kind of ["cancelled", "unconfirmed", "expired"]) {
  test("never transfer a quota failure when " + kind, (t) => {
    const { d, s, r, db, close } = fixture();
    t.after(close);
    d.cfg.architect.autoHandoff = true;
    r.cancel = kind === "cancelled";
    writeFileSync(
      base(r) + ".quota",
      JSON.stringify({
        state: "exhausted",
        checkedAt: Date.now() - (kind === "expired" ? 61000 : 0),
        windows: [],
      }),
    );
    writeFileSync(
      base(r) + ".done",
      JSON.stringify({
        result: "",
        error: "limit",
        exhausted: true,
        unconfirmed: kind === "unconfirmed",
      }),
    );
    d.observe(r);
    assert.equal(
      db.run(r.id).status,
      kind === "unconfirmed"
        ? "uncertain"
        : kind === "cancelled"
          ? "cancelled"
          : "failed",
    );
    assert.equal(db.run(r.id).handoffPending, undefined);
    assert.equal(db.subject(s.id).adapter, "claude");
  });
}

test("a delivered answer precedes live corrections and intermediate replies reach the console", (t) => {
  const { d, s, r, db, close } = fixture();
  t.after(close);
  d.cfg.architect.autoHandoff = true;
  r.notify = true;
  r.answer = "publish";
  db.put("runs", r);
  db.entry(s.id, "You", "original", r.id);
  for (const text of ["wait", "do not publish"]) {
    const input = {
      id: id(),
      attempt: r.attempt,
      status: "completed",
      run: r.id,
    };
    db.put("inputs", input);
    db.entry(s.id, "You", text, r.id, input.id);
  }
  writeFileSync(
    base(r) + ".quota",
    JSON.stringify({ state: "exhausted", checkedAt: Date.now(), windows: [] }),
  );
  writeFileSync(
    base(r) + ".done",
    JSON.stringify({
      result: "",
      error: "quota",
      exhausted: true,
      replies: [{ commandIds: [r.attempt], text: "progress reply" }],
    }),
  );
  d.observe(r);
  adopt(db, s);
  assert.deepEqual(
    workHistory(db, s.id)
      .filter((e) => e.origin === "user")
      .map((e) => e.text),
    ["original", "publish", "wait", "do not publish"],
  );
  const reply = db
    .all<import("../src/core/db.ts").Entry>("entries")
    .find(
      (e) =>
        e.subject === "main" && e.run === r.id && e.text === "progress reply",
    );
  assert.deepEqual(reply?.commandIds, [r.attempt]);
  assert.equal(reply?.routing, null);
});

test("preview receipts match the full reply, its attempt and its position, including a late read", (t) => {
  const { db, d, r, s, close } = fixture();
  t.after(close);
  const show = (index: number, text: string, truncated = false) => {
    writeFileSync(
      base(r) + ".interim",
      JSON.stringify({
        attempt: r.attempt,
        id: r.attempt + ":" + index,
        text,
        truncated,
        at: Date.now(),
        readId: "forged",
        read: true,
      }),
    );
    syncTimeline(db, db.run(r.id), false);
    return db.run(r.id).interimReply;
  };
  const read = (key: string) => d.action("/v1/inbox/" + key + "/read", {});
  const first = show(0, "Repeated")!;
  assert(first.readId && first.readId !== "forged" && !first.read);
  const second = show(1, "Repeated")!;
  assert(second.readId && second.readId !== first.readId);
  assert(!show(2, "Excerpt", true)?.readId);
  const fourth = show(3, "Draft")!;
  assert(fourth.readId);
  assert.throws(() => read("forged"));
  read(first.readId);
  read(fourth.readId);
  assert(!db.pendingNotices().some((i) => i.subject === s.id));
  writeFileSync(
    base(r) + ".inputs",
    JSON.stringify({ [r.attempt!]: "completed" }),
  );
  writeFileSync(
    base(r) + ".done",
    JSON.stringify({
      replies: ["Repeated", "Repeated", "Excerpt"].map((text, i) => ({
        commandIds: [i === 0 ? r.attempt : id()],
        text,
      })),
      result: "Revised",
    }),
  );
  d.observe(r); // An observer may hold a snapshot taken before a read.
  const notices = () => db.pendingNotices().filter((i) => i.subject === s.id);
  assert.deepEqual(
    notices().map((i) => i.text),
    ["Revised"],
  );
  assert.deepEqual(
    db
      .snapshot()
      .entries.filter((e) => e.text === "Repeated")
      .map((e) => e.id),
    [first.readId, second.readId],
  );
  read(second.readId);
  read(second.readId);
  db.put("subjects", { ...s, detached: true });
  assert.throws(() => read(second.readId!), /detached/);
  db.put("subjects", s);
  assert.throws(() => read(fourth.readId!));
  assert.deepEqual(
    notices().map((i) => i.text),
    ["Revised"],
  );
  assert(!db.run(r.id).previewReads);
});

test("a preview read rolls back with its event and cannot settle a matching question", (t) => {
  const { db, d, r, s, close } = fixture();
  t.after(close);
  const preview = {
    attempt: r.attempt!,
    id: r.attempt + ":0",
    at: Date.now(),
    text: "Ready to proceed?",
    truncated: false,
  };
  // An active attempt upgraded from a daemon without preview reads.
  db.put("runs", { ...r, interimReply: preview });
  writeFileSync(base(r) + ".interim", JSON.stringify(preview));
  syncTimeline(db, db.run(r.id), false);
  const key = db.run(r.id).interimReply!.readId;
  assert(key);
  const read = () => d.action("/v1/inbox/" + key + "/read", {});
  const before = db.seq();
  assert.throws(
    () =>
      db.tx(() => {
        read();
        assert(db.run(r.id).interimReply?.read);
        throw Error("rollback");
      }),
    /rollback/,
  );
  assert.equal(db.seq(), before);
  assert(!db.run(r.id).interimReply?.read);
  const current = db.run(r.id);
  db.put("runs", { ...current, cancel: true });
  assert.throws(read);
  db.put("runs", current);
  db.put("subjects", { ...s, detached: true });
  assert.throws(read, /detached/);
  db.put("subjects", s);
  read();
  writeFileSync(
    base(r) + ".inputs",
    JSON.stringify({ [r.attempt!]: "completed" }),
  );
  writeFileSync(base(r) + ".done", JSON.stringify({ question: preview.text }));
  d.observe(r);
  const item = db.pendingNotices().find((i) => i.subject === s.id)!;
  assert.equal(item.kind, "question");
  assert.notEqual(item.id, key);
  assert.throws(read);
  assert.throws(
    () => d.action("/v1/inbox/" + item.id + "/read", {}),
    /requires/,
  );
  assert.equal(db.run(r.id).status, "waiting");
});

test("settling many background returns preserves history without flooding the inbox", (t) => {
  const { db, s, r, d, close } = fixture();
  t.after(close);
  r.notify = true;
  db.put("runs", r);
  const replies = [
    { commandIds: [r.attempt!], text: "First reply" },
    ...Array.from({ length: 35 }, (_, i) => ({
      commandIds: [],
      text: "Step " + i,
    })),
  ];
  writeFileSync(
    base(r) + ".inputs",
    JSON.stringify({ [r.attempt!]: "completed" }),
  );
  writeFileSync(
    base(r) + ".done",
    JSON.stringify({ result: "Final", replies }),
  );
  d.observe(r);
  const state = db.snapshot();
  const notices = state.inbox.filter((item) => item.subject === s.id);
  assert.deepEqual(
    notices.map((item) => item.text),
    ["Final"],
  );
  assert.equal(notices[0].source, r.id);
  assert.deepEqual(
    workHistory(db, s.id)
      .filter((w) => w.kind === "report")
      .map((w) => w.text),
    [...replies.map((reply) => reply.text), "Final"],
  );
  const texts = (subject: string) =>
    state.entries
      .filter((e) => e.run === r.id && e.subject === subject)
      .map((e) => e.text);
  assert.deepEqual(texts(s.id), [
    ...replies.map((reply) => reply.text),
    "Final",
  ]);
  assert.deepEqual(texts("main"), ["First reply", "Final"]);
});

// An open turn whose worker files are written step by step. Each step takes
// a second. `view` is what the project, the console and the inbox then show.
function liveTurn(t: TestContext) {
  const f = fixture();
  let { db, d } = f;
  t.after(() => {
    if (!db.db.isOpen) return;
    db.db.exec("DELETE FROM owner");
    db.db.close();
  });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const started = Date.now();
  const { s } = f;
  const attempt = f.r.attempt!;
  const file = base(f.r);
  db.put("runs", { ...f.r, started, notify: true });
  db.put("attempts", {
    id: attempt,
    started,
    pid: process.pid,
    birth: identity(process.pid)!,
  } as { id: string });
  db.entry(s.id, "You", "User 1", f.r.id);
  writeFileSync(file + ".inputs", JSON.stringify({ [attempt]: "completed" }));
  const replies: { commandIds: string[]; text: string; at?: number }[] = [];
  const run = () => db.run(f.r.id);
  const later = () => t.mock.timers.tick(1000);
  return {
    s,
    attempt,
    file,
    replies,
    run,
    get db() {
      return db;
    },
    get d() {
      return d;
    },
    ask(text: string, mode?: "interrupt") {
      later();
      const input = {
        id: id(),
        subject: s.id,
        run: f.r.id,
        text,
        mode,
        attempt,
        at: Date.now(),
        status: "completed" as const,
      };
      db.put("inputs", input);
      db.entry(s.id, "You", text, f.r.id, input.id);
      return input.id;
    },
    // Write the latest reply as the worker does. A caller ticks the daemon.
    reply(text: string, commandIds: string[], fields: object = {}) {
      later();
      const at = Date.now();
      writeFileSync(
        file + ".interim",
        JSON.stringify({
          attempt,
          id: attempt + ":" + replies.length,
          at,
          commandIds,
          text: text.slice(0, 32768),
          truncated: text.length > 32768,
          ...fields,
        }),
      );
      replies.push({ commandIds, text, at });
    },
    tick() {
      d.observe(run());
    },
    settle(out: object) {
      later();
      writeFileSync(file + ".done", JSON.stringify(out));
      d.observe(run());
    },
    restart() {
      db.db.exec("DELETE FROM owner");
      db.db.close();
      db = new Store();
      d = testDispatcher(db, config());
    },
    notices: () => db.pendingNotices().filter((i) => i.subject === s.id),
    read: (key: string) => d.action("/v1/inbox/" + key + "/read", {}),
    view() {
      const state = snapshot(d);
      const project = state.entries.filter((e) => e.subject === s.id);
      const times = project.map((e) => e.at);
      assert.deepEqual(
        times,
        times.toSorted((a, b) => a - b),
      );
      const unread = state.inbox.filter((i) => i.subject === s.id);
      assert(unread.length < 2, unread.map((i) => i.text).join());
      const texts = project.map((e) => e.text);
      // The previous release draws the text of the live reply above the
      // card and every row that the console timeline names.
      const live = state.runs.find((r) => r.id === f.r.id)!.interimReply;
      const preview = live && "text" in live ? [live.text as string] : [];
      assert.equal(
        new Set([...texts, ...preview]).size,
        texts.length + preview.length,
      );
      const stage = state.timeline
        .flatMap((turn) => turn.entries.map((i) => state.entries[i]))
        .filter((e) => e.run === f.r.id && e.role !== "You");
      const mirrors = state.entries.filter(
        (e) => e.subject === "main" && e.run === f.r.id,
      );
      assert.deepEqual(
        stage.map((e) => e.id),
        mirrors.map((e) => e.id),
      );
      return {
        project: texts,
        console: mirrors.map((e) => e.text),
        results: mirrors.flatMap((e) => (e.routing ? [e.routing.status] : [])),
        unread: unread.map((i) => i.text),
        preview,
      };
    },
    id: (text: string) =>
      db.snapshot().entries.find((e) => e.text === text && e.subject === s.id)!
        .id!,
  };
}

test("every reply enters the conversation when it arrives and shares one notice", (t) => {
  const f = liveTurn(t);
  const { attempt } = f;
  const shown = (project: string[], console: string[], unread: string[]) =>
    assert.deepEqual(f.view(), {
      project,
      console,
      unread,
      results: f.run().status === "completed" ? ["completed"] : [],
      preview: [],
    });
  f.reply("A", [attempt]);
  f.tick();
  shown(["User 1", "A"], ["A"], ["A"]);
  f.tick();
  const second = f.ask("User 2");
  shown(["User 1", "A", "User 2"], ["A"], ["A"]);
  f.reply("B", []);
  f.tick();
  shown(["User 1", "A", "User 2", "B"], ["A"], ["A"]);
  assert.equal(workHistory(f.db, f.s.id).length, 0);
  f.reply("C", [second]);
  f.tick();
  shown(["User 1", "A", "User 2", "B", "C"], ["A", "C"], ["C"]);
  // Nothing has settled: the run keeps its attempt, its writer and receipts.
  assert.equal(f.run().status, "running");
  assert.equal(f.run().result, undefined);
  f.settle({ result: "D", replies: f.replies });
  const all = ["User 1", "A", "User 2", "B", "C", "D"];
  shown(all, ["A", "C", "D"], ["D"]);
  assert.deepEqual(
    workHistory(f.db, f.s.id)
      .filter((e) => e.kind === "report")
      .map((e) => e.text),
    ["A", "B", "C", "D"],
  );
  f.restart();
  shown(all, ["A", "C", "D"], ["D"]);
});

for (const addressed of [true, false])
  for (const read of [true, false])
    test(
      "a final report that was already posted appears once: " +
        (addressed ? "answer" : "background return") +
        (read ? ", read live" : ", unread"),
      (t) => {
        const f = liveTurn(t);
        f.reply("First", [f.attempt]);
        f.tick();
        f.read(f.id("First"));
        const next = f.ask("User 2");
        f.reply("Report", addressed ? [next] : []);
        f.tick();
        const key = f.id("Report");
        assert.deepEqual(f.view().unread, addressed ? ["Report"] : []);
        if (read) {
          f.read(key);
          f.read(key);
          assert.deepEqual(f.view().unread, []);
          assert.equal(f.run().interimReply?.read, true);
        }
        f.settle({
          result: "Report",
          summary: "Conclusion",
          commandIds: addressed ? [next] : undefined,
          replies: f.replies.slice(0, 1),
        });
        assert.deepEqual(f.view(), {
          project: ["User 1", "First", "User 2", "Report"],
          console: ["First", "Report"],
          results: ["completed"],
          unread: read ? [] : ["Report"],
          preview: [],
        });
        const rows = f.db.snapshot().entries.filter((e) => e.id === key);
        assert.equal(rows.length, 2);
        assert.equal(rows[0].at, rows[1].at);
        assert.deepEqual(
          f.notices().map((i) => i.id),
          read ? [] : [key],
        );
      },
    );

test("settlement adds what a stopped daemon missed, in order and only once", (t) => {
  const f = liveTurn(t);
  f.reply("A", [f.attempt]);
  f.tick();
  f.restart();
  f.tick();
  assert.deepEqual(f.view().project, ["User 1", "A"]);
  // Two replies arrive between two ticks, so the file keeps only the last.
  f.reply("B", []);
  const second = f.ask("User 2");
  f.reply("C", [second]);
  // A message can be stored before the reply that preceded it.
  const third = f.ask("User 3");
  f.tick();
  assert.deepEqual(f.view().project, ["User 1", "A", "User 2", "C", "User 3"]);
  f.reply("D", [third]);
  f.reply("E", []);
  f.restart();
  f.settle({ result: "E", replies: f.replies.slice(0, -1) });
  assert.deepEqual(f.view(), {
    project: ["User 1", "A", "B", "User 2", "C", "User 3", "D", "E"],
    console: ["A", "C", "D", "E"],
    results: ["completed"],
    unread: ["E"],
    preview: [],
  });
  // The console model reads the newest reply first, whatever was stored last.
  f.db.entry("main", "You", "What came of it?", "exchange");
  const earlier = (n: number) =>
    precedingReply(f.db, f.s.id, "exchange", n).text;
  assert.deepEqual([0, 1, 2, 3, 4].map(earlier), ["E", "D", "C", "B", "A"]);
});

test("a correction keeps the posted reply it follows", (t) => {
  const f = liveTurn(t);
  f.reply("Old scope", [f.attempt]);
  f.tick();
  const key = f.id("Old scope");
  const correction = f.ask("Smaller scope", "interrupt");
  // The worker offers nothing more until the client has taken the correction.
  f.tick();
  assert.deepEqual(f.view().project, ["User 1", "Old scope", "Smaller scope"]);
  assert.deepEqual(f.view().unread, ["Old scope"]);
  f.reply("New scope", [correction]);
  f.tick();
  const { project, console, unread } = f.view();
  assert.deepEqual(project, [
    "User 1",
    "Old scope",
    "Smaller scope",
    "New scope",
  ]);
  assert.deepEqual(console, ["Old scope", "New scope"]);
  assert.deepEqual(unread, ["New scope"]);
  // Reading the replaced reply does not touch the notice of the new one.
  f.read(key);
  assert.deepEqual(f.view().unread, ["New scope"]);
  f.settle({
    result: "New scope",
    commandIds: [correction],
    replies: f.replies.slice(0, 1),
  });
  assert.deepEqual(f.view(), {
    project,
    console,
    unread,
    results: ["completed"],
    preview: [],
  });
});

test("a reply that cannot be posted stays a preview until settlement", (t) => {
  const long = "x".repeat(32769);
  for (const kind of ["earlier worker", "too long", "discussion"]) {
    const f = liveTurn(t);
    const text = kind === "too long" ? long : "Answer";
    if (kind === "discussion")
      f.db.put("runs", {
        ...f.run(),
        discussion: "clarify",
        question: "Which?",
        form: { choices: ["A", "B"], custom: true },
      });
    f.reply(
      text,
      [f.attempt],
      kind === "earlier worker" ? { commandIds: undefined } : {},
    );
    f.tick();
    const live = f.view();
    assert.deepEqual(live.project, ["User 1"]);
    assert.deepEqual(live.unread, []);
    assert.equal(live.preview[0], text.slice(0, 32768));
    // An unchanged file is not a change for every client on each tick.
    const last = () =>
      f.db.db.prepare("SELECT max(seq) AS seq FROM events").get()!.seq;
    const before = last();
    assert(before);
    f.tick();
    assert.equal(last(), before);
    if (kind === "discussion") f.settle({ result: text });
    else
      f.settle({
        result: "Final",
        replies: [{ commandIds: [f.attempt], text }],
      });
    const { project, console, unread } = f.view();
    if (kind === "discussion") {
      const combined = "Answer\n\nDecision still pending\nWhich?";
      assert.deepEqual(project, ["User 1", combined]);
      assert.deepEqual(unread, [combined]);
    } else {
      assert.deepEqual(project, ["User 1", text, "Final"]);
      assert.deepEqual(console, [text, "Final"]);
      assert.deepEqual(unread, ["Final"]);
    }
    f.db.db.exec("DELETE FROM owner");
    f.db.db.close();
    t.mock.timers.reset();
  }
});

test("a turn without a report keeps the notice of its last unread reply", (t) => {
  for (const end of ["cancelled", "read, cancelled", "missed", "ended"]) {
    const f = liveTurn(t);
    f.reply("Answer", [f.attempt]);
    if (end !== "missed") f.tick();
    if (end === "ended") {
      // The user ends the turn. Its last background return is the report.
      f.reply("Checked", []);
      f.tick();
      const { inputId } = f.db.tx(() =>
        append(f.db, f.run(), "Next", false, undefined, "queue"),
      );
      f.db.put("runs", {
        ...f.run(),
        inputClosed: f.attempt,
        endForInput: { attempt: f.attempt, input: inputId },
      });
      f.db.put("attempts", {
        ...f.db.get<{ id: string }>("attempts", f.attempt),
        run: f.run().id,
        generation: "g",
      } as { id: string });
      f.db.put("subjects", { ...f.s, generation: "g", resume: true });
    } else if (end !== "missed") {
      if (end.startsWith("read")) f.read(f.id("Answer"));
      f.db.put("runs", { ...f.run(), cancel: true });
      f.tick();
      assert.equal(f.run().interimReply, undefined);
      // A late file of the cancelled attempt changes nothing.
      f.reply("Late", []);
      f.tick();
      f.replies.pop();
    } else f.db.put("runs", { ...f.run(), cancel: true });
    f.settle({
      result: f.replies.at(-1)!.text,
      error: "cancelled",
      replies: f.replies,
      nativeSession: f.s.session,
    });
    assert.equal(f.run().status, "cancelled");
    const { project, console, unread } = f.view();
    const status =
      end === "ended"
        ? "Ended with its background work to send the next message."
        : "Cancelled";
    const texts = f.replies.map((reply) => reply.text);
    assert.deepEqual(
      project.filter((text) => text !== "Next"),
      ["User 1", ...texts, status],
    );
    assert.deepEqual(console, [...texts, status]);
    assert.deepEqual(unread, end.startsWith("read") ? [] : [texts.at(-1)]);
    f.db.db.exec("DELETE FROM owner");
    f.db.db.close();
    t.mock.timers.reset();
  }
});

test("a failure replaces the notice of a posted reply and keeps the reply", (t) => {
  const f = liveTurn(t);
  f.reply("Partial", [f.attempt]);
  f.tick();
  const [before] = f.notices();
  f.settle({ result: "", error: "Client failed", replies: f.replies });
  const { project, console, unread } = f.view();
  assert.deepEqual(project, ["User 1", "Partial", "Client failed"]);
  assert.deepEqual(console, ["Partial", "Client failed"]);
  assert.deepEqual(unread, ["Client failed"]);
  const [after] = f.notices();
  assert.equal(before.source, after.source);
  assert.equal(after.kind, "review");
});

test("a live reply never replaces a decision that shares its run", (t) => {
  const f = liveTurn(t);
  const decision = {
    id: "decision",
    source: f.run().id,
    subject: f.s.id,
    kind: "question" as const,
    text: "Which?",
    questionId: "question",
  };
  publish(f.db, decision);
  f.reply("Answer", [f.attempt]);
  f.tick();
  assert.deepEqual(f.view().unread, ["Which?"]);
  f.read(f.id("Answer"));
  assert.throws(() => f.read("decision"), /requires a response/);
  assert.equal(f.run().interimReply?.read, true);
});

test("an earlier daemon can settle a turn whose live reply is still unread", (t) => {
  const f = liveTurn(t);
  f.reply("Answer", [f.attempt]);
  f.tick();
  const key = f.id("Answer");
  // A daemon from before live replies withdraws by its own source and then
  // inserts a second notice. The duplicate ID must not abort its settlement.
  const { db } = f.db;
  db.prepare("DELETE FROM inbox WHERE source=?").run(key);
  db.prepare("INSERT INTO inbox VALUES(?,?,?)").run(
    key,
    key,
    JSON.stringify({ id: key, source: key, subject: f.s.id, kind: "unread" }),
  );
  assert.deepEqual(
    f.notices().map((i) => [i.id, i.source]),
    [[key, key]],
  );
  // Any other duplicate is still a defect.
  const insert = () =>
    db.prepare("INSERT INTO inbox VALUES('other',?,'{}')").run(id());
  insert();
  assert.throws(insert, /UNIQUE/);
  db.exec("DELETE FROM inbox WHERE id='other'");
});

test("a pending transfer cannot replay the original attempt after disabling handoff", (t) => {
  const { d, r, s, db, close } = fixture();
  t.after(close);
  Reflect.deleteProperty(d, "handoffs");
  r.handoffPending = true;
  r.status = "queued";
  assert.throws(() => d.start(r, s), /handoff disabled/);
  assert.equal(db.run(r.id).attempt, r.attempt);
});

test("a message waits for a worker that starts slowly and is sent once", async (t) => {
  const { db, r, close } = fixture();
  const sent: string[] = [];
  let socket: EventEmitter | undefined;
  t.mock.method(net, "createConnection", (path: string) => {
    assert.equal(path, base(db.run(r.id)) + ".sock");
    return (socket = Object.assign(new EventEmitter(), {
      setTimeout: () => {},
      destroy: () => {},
      end: (payload: string) => sent.push(JSON.parse(payload).prompt),
    }));
  });
  syncBuiltinESMExports();
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const send = async (text: string) => {
    const key = append(db, r, text, false).inputId;
    await flush();
    await flush();
    return () => db.get<NativeInput>("inputs", key).status;
  };
  /** The socket of the worker is still missing for that long. */
  const missing = (time: number) => {
    for (const end = Date.now() + time; Date.now() < end;) {
      const tried = socket!;
      tried.emit("error", Object.assign(Error("none"), { code: "ENOENT" }));
      tried.emit("close");
      t.mock.timers.tick(30);
      if (socket === tried) return false;
    }
    return true;
  };
  try {
    const slow = await send("while it starts");
    assert(missing(20000), "it goes on");
    // From here on the client runs and its channel opens at any moment.
    writeFileSync(base(r) + ".pid", "{}");
    assert(missing(1200), "it goes on");
    assert.equal(slow(), "sending");
    assert.deepEqual(sent, []);
    socket!.emit("connect");
    socket!.emit("close");
    assert.deepEqual(sent, ["while it starts"]);

    const closed = await send("without a channel");
    assert(!missing(1600), "it gives up");
    assert.equal(closed(), "rejected");

    // A turn that is over before its worker starts takes nothing.
    rmSync(base(r) + ".pid");
    const late = await send("after a stop");
    assert(missing(5000), "it goes on");
    db.put("runs", { ...r, cancel: true });
    assert(!missing(60), "it gives up");
    assert.equal(late(), "rejected");
    assert.deepEqual(sent, ["while it starts"]);
  } finally {
    t.mock.timers.reset();
    t.mock.restoreAll();
    syncBuiltinESMExports();
    close();
  }
});
test("cancelling during socket connect prevents an interrupt frame", async (t) => {
  const { db, r, d, close } = fixture();
  r.interruptAttempt = r.attempt;
  db.put("runs", r);
  let destroyed = false;
  const socket = Object.assign(new EventEmitter(), {
    setTimeout: () => {},
    end: () => assert.fail("cancelled command was sent"),
    destroy: () => {
      destroyed = true;
      socket.emit("close");
    },
  });
  t.mock.method(net, "createConnection", () => socket);
  syncBuiltinESMExports();
  try {
    const receipt = d.action("/v1/subjects/" + r.subject + "/send", {
      mode: "interrupt",
      expectedRun: r.id,
      expectedAttempt: r.attempt,
      text: "stop this step",
    });
    await flush();
    d.action("/v1/runs/" + r.id + "/cancel", {});
    socket.emit("connect");
    assert(destroyed);
    assert.equal(
      db.get<NativeInput>("inputs", receipt.inputId!).status,
      "rejected",
    );
    assert(!db.snapshot().runs.find((item) => item.id === r.id)?.canInterrupt);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    close();
  }
});

test("an uncertain settlement keeps a question that other replies followed", (t) => {
  const { db, d, r, s, close } = fixture();
  t.after(close);
  const question = "Proceed?\n\n1. Yes\n2. No";
  writeFileSync(
    base(r) + ".inputs",
    JSON.stringify({ [r.attempt!]: "completed" }),
  );
  writeFileSync(
    base(r) + ".done",
    JSON.stringify({
      result: "Proceed?",
      question: "Proceed?",
      form: { choices: ["Yes", "No"] },
      unconfirmed: true,
      questionIndex: 1,
      replies: [
        { commandIds: [r.attempt], text: "Working" },
        { commandIds: [], text: question },
        { commandIds: [], text: "Check returned" },
      ],
    }),
  );
  d.observe(r);
  const run = db.run(r.id);
  assert.equal(run.status, "uncertain");
  assert.equal(run.questionId, undefined);
  const texts = db
    .snapshot()
    .entries.filter((e) => e.subject === s.id)
    .map((e) => e.text);
  assert.deepEqual(
    texts.filter((text) => text !== "test" && !text.includes("Check the run")),
    ["Working", question, "Check returned"],
  );
});
