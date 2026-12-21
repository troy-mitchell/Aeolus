// Recovery of delegated children that stopped without a report.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import type { Config } from "../src/core/config.ts";
import type { Run } from "../src/core/db.ts";

const root = mkdtempSync("/tmp/aeolus-recovery-");
after(() => rmSync(root, { recursive: true, force: true }));
process.env.AEOLUS_HOME = join(root, "state");
mkdirSync(process.env.AEOLUS_HOME);
const { Store } = await import("../src/core/db.ts");
const { collaboration } = await import("../src/modules/delegation/index.ts");
const cfg: Config = {
  dir: root,
  architect: { adapter: "claude" },
  executors: { worker: { adapter: "pi" } },
};
const { pi } = await import("../src/modules/executors/pi/index.ts");
const { fingerprint } = await import("../src/modules/recovery/workspace.ts");
const { interruption, collect } =
  await import("../src/modules/recovery/index.ts");
const { testDispatcher } = await import("./runtime.ts");
const project = join(root, "workspace");
mkdirSync(project);
const state = process.env.AEOLUS_HOME;
const sessions = join(state, "executors/pi/worker/sessions");
mkdirSync(sessions, { recursive: true });
writeFileSync(
  join(sessions, "../settings.json"),
  JSON.stringify({ defaultProvider: "local", defaultModel: "test" }),
);
const sessionLog = (key: string, cwd = project) =>
  JSON.stringify({ type: "session", version: 3, id: key, cwd }) +
  "\n" +
  JSON.stringify({
    type: "message",
    id: "msg",
    parentId: null,
    message: { role: "user", content: "Check the sample" },
  }) +
  "\n";
let db = new Store();
after(() => db.db.close());

test("an interrupted child can be continued only when every binding still matches", () => {
  const subject = {
    id: "interrupted-subject",
    adapter: "claude",
    title: "Measure",
    session: "s",
    turns: 0,
    resume: false,
    cwd: project,
    key: project,
    generation: "original",
  };
  db.create(subject);
  const other = { ...subject, id: "other-subject", key: root + "/other" };
  db.create(other);
  const parent = db.run(db.enqueue(subject, "measure").runId);
  parent.policy = {
    required: false,
    targets: { code: "worker", test: "worker" },
    instructions: "rules",
  };
  const send = (category: string, task: string, resume = false) =>
    collaboration.delegate(
      db,
      parent,
      {
        category,
        task,
        resume,
        reviewedWorkspace: resume ? fingerprint(subject) : undefined,
      },
      cfg,
    );
  send("code", "sample");
  const child = db.run(parent.child!);
  const session = child.executorSession!;
  const log = join(sessions, "time_" + session + ".jsonl");
  writeFileSync(log, sessionLog(session));
  const native = pi.sessionRevision!("worker", state, session, project);
  assert(native);
  db.put("attempts", {
    id: "attempt",
    run: child.id,
    finished: 1000,
    started: 100,
    executor: "worker",
  });
  const stopped = (change: Partial<Run> = {}, stop: object = {}) => {
    parent.status = "queued";
    parent.child = child.id;
    parent.history = [];
    db.put("runs", {
      ...child,
      status: "failed",
      issue: "timeout",
      attempt: "attempt",
      interruption: {
        cause: "timeout",
        established: "receipt",
        error: "timeout",
        unknownEffects: false,
        session: child.executorSession,
        workspace: project,
        attempt: "attempt",
        generation: "original",
        native,
        eligible: true,
        ...stop,
      },
      ...change,
    } as Run);
  };
  const candidate = () =>
    collaboration.resumeCategory(db, { ...parent, review: "review" }, cfg);
  stopped();
  assert.equal(candidate(), "code");
  assert.equal(collaboration.resumeCategory(db, parent, cfg), null);
  const rejected = (why: string) => {
    assert.equal(candidate(), null, why);
    send("code", "remaining " + why, true);
    assert.equal(parent.status, "waiting", why);
    assert.match(parent.question!, /completed or interrupted/, why);
    assert.equal(parent.child, child.id, why);
  };
  // Each missing precondition is rejected on its own.
  stopped({ attempt: "replacement" });
  rejected("attempt changed");
  stopped({}, { cause: "launch_failed" });
  rejected("invalid stop cause");
  stopped({}, { cause: "exit" });
  rejected("different stop cause");
  stopped({ cancel: true });
  rejected("late cancellation");
  stopped({}, { generation: "outdated" });
  rejected("old architect generation");
  stopped({}, { native: "other" });
  rejected("session changed");
  stopped({ executor: "other" });
  rejected("other alias");
  stopped({}, { eligible: false });
  rejected("not eligible");
  stopped({}, { unknownEffects: true });
  rejected("unknown effects");
  stopped({}, { established: "user" });
  rejected("stop confirmed only by the user");
  stopped({}, { session: "another-session" });
  rejected("different reported session");
  stopped({}, { workspace: root + "/moved" });
  rejected("changed workspace");
  stopped({ executorBinding: "other-binding" });
  rejected("changed executor binding");
  stopped({ subject: other.id });
  rejected("other subject");
  stopped({ parent: "other-parent" });
  rejected("other parent");
  stopped({ status: "cancelled" });
  rejected("cancelled child");
  stopped();
  send("test", "wrong category", true);
  assert.equal(parent.status, "waiting");
  for (const receipt of [undefined, fingerprint(subject)]) {
    stopped();
    const changed = join(project, "edited-during-restart");
    writeFileSync(changed, "not reviewed");
    collaboration.delegate(
      db,
      parent,
      {
        category: "code",
        task: "finish after restart",
        resume: true,
        reviewedWorkspace: receipt,
      },
      cfg,
    );
    assert.equal(parent.status, "waiting");
    assert.equal(parent.child, child.id);
    rmSync(changed);
  }
  stopped();
  const reviewAttempt = "review-before-restart";
  mkdirSync(join(state, "workers"), { recursive: true });
  db.put("runs", { ...parent, status: "running", attempt: reviewAttempt });
  db.put("attempts", {
    id: reviewAttempt,
    run: parent.id,
    started: Date.now(),
    generation: subject.generation,
  });
  const checkpoint = join(project, "checkpoint");
  writeFileSync(checkpoint, "existing uncommitted work");
  const reviewedWorkspace = fingerprint(subject);
  assert(reviewedWorkspace);
  db.db.exec("DELETE FROM owner");
  db.db.close();
  // Worker exits while the daemon is away. The next writer changes a
  // checkpoint before the daemon collects the already-published receipt.
  writeFileSync(
    join(state, "workers", reviewAttempt + ".done"),
    JSON.stringify({
      result: "staged",
      delegate: {
        category: "code",
        task: "finish the last step",
        resume: true,
        reviewedWorkspace,
      },
    }),
  );
  writeFileSync(checkpoint, "changed by the user");
  db = new Store();
  const restarted = testDispatcher(db, cfg);
  restarted.collaboration = collaboration;
  restarted.observe(db.run(parent.id));
  const paused = db.run(parent.id);
  assert.equal(paused.status, "waiting");
  assert.match(paused.question!, /completed or interrupted/);
  assert.equal(paused.child, child.id);
  assert.equal(
    db.all<Run>("runs").filter((r) => r.parent === parent.id).length,
    1,
  );
  assert.equal(readFileSync(checkpoint, "utf8"), "changed by the user");
  // A matching interrupted child continues its native session as a new job.
  stopped();
  send("code", "finish the remaining measurement", true);
  const continued = db.run(parent.child!);
  assert.notEqual(continued.id, child.id);
  assert.equal(continued.executorSession, child.executorSession);
  assert.equal(continued.executorResume, true);
  assert.equal(continued.status, "queued");
  assert.equal(continued.resumeFrom?.job, child.id);
  const snapshot = JSON.stringify(db.snapshot().runs);
  for (const proof of [native, continued.resumeFrom!.workspace])
    assert(!snapshot.includes(proof), "private continuation evidence leaked");
  assert.notEqual(
    continued.executorBinding,
    child.executorBinding,
    "a legacy launcher could admit this continuation",
  );
  const d = testDispatcher(db, cfg);
  d.collaboration = collaboration;
  writeFileSync(join(project, "unreviewed.txt"), "Changed after review");
  assert.throws(() => d.start(continued, subject), /changed/i);
  assert.equal(
    db.run(child.id).status,
    "failed",
    "the original outcome changed",
  );
});

test("Pi continuation requires one local log with the expected header and complete records", () => {
  const session = "example-session";
  const log = join(sessions, "first_" + session + ".jsonl");
  const lookup = () => pi.sessionRevision!("worker", state, session, project);
  assert.equal(lookup(), undefined);
  writeFileSync(log, sessionLog("different"));
  assert.equal(lookup(), undefined);
  writeFileSync(log, sessionLog(session, root));
  assert.equal(lookup(), undefined);
  for (const data of [
    sessionLog(session).replace('"version":3', '"version":999'),
    sessionLog(session) + "bad-record\n",
    sessionLog(session).split("\n")[0] + "\n{}\n",
    sessionLog(session).replace('"parentId":null', '"parentId":"missing"'),
    sessionLog(session) + '{"type":"session","version":3}\n',
  ]) {
    writeFileSync(log, data);
    assert.equal(lookup(), undefined);
  }
  writeFileSync(log, sessionLog(session) + '{"type":');
  assert.equal(lookup(), undefined);
  writeFileSync(log, sessionLog(session));
  const first = lookup();
  assert(first);
  writeFileSync(
    log,
    sessionLog(session) +
      JSON.stringify({
        type: "message",
        id: "m2",
        parentId: "msg",
        message: { role: "assistant", content: [] },
      }) +
      "\n",
  );
  assert.notEqual(lookup(), first);
  const duplicate = join(sessions, "duplicate_" + session + ".jsonl");
  writeFileSync(duplicate, sessionLog(session));
  assert.equal(lookup(), undefined);
  rmSync(duplicate);
  rmSync(log);
  const outside = join(root, "unowned.jsonl");
  writeFileSync(outside, sessionLog(session));
  symlinkSync(outside, log);
  assert.equal(lookup(), undefined);
});

test("open operations, gaps and unbound activity cannot qualify a stop for continuation", () => {
  const child: Run = {
    id: "work",
    parent: "p",
    subject: "s",
    text: "example",
    attempt: "active",
    status: "running",
    executorSession: "expected",
  };
  const evidence = {
    error: "Stopped",
    workspace: project,
    resumable: true,
    native: "revision",
    generation: "g",
  };
  assert(interruption(child, evidence).unknownEffects);
  const activity = {
    v: 1,
    seq: 1,
    offset: 1,
    open: [],
    completed: 1,
    failed: 0,
    retries: 0,
    tail: [],
    session: "expected",
  } as const;
  for (const extra of [
    { gap: true },
    { overflow: true },
    { open: [{ operation: "o", at: 1, tool: "edit", label: "Editing file" }] },
    { session: "another" },
  ]) {
    const stop = interruption(child, {
      ...evidence,
      activity: { ...activity, open: [], tail: [], ...extra },
    });
    assert(!stop.eligible);
    assert(stop.unknownEffects);
    assert.notEqual(stop.session, "another");
  }
});

test("a long job adds only advisory context metadata to its normal review", () => {
  for (const requests of [127, 128]) {
    const parent = {
      id: "review-" + requests,
      status: "delegated",
      child: "worker-" + requests,
    } as Run;
    db.put("runs", parent);
    const child = {
      id: parent.child,
      parent: parent.id,
      status: "completed",
      text: "task",
      result: "done",
      executorSession: "bound",
      activity: {
        completed: 0,
        failed: 0,
        operations: 0,
        repeatedFailures: requests === 127 ? 2 : undefined,
        timing: { requests, modelMs: 4567, toolMs: 0, betweenMs: 0 },
      },
    } as Run;
    collect(db, child);
    const review = JSON.parse(db.run(parent.id).review!);
    assert.equal(review.toolReview, requests === 127 ? true : undefined);
    assert.equal(review.contextReview, requests === 128 ? true : undefined);
    assert.equal(review.resumable, true);
    assert(!JSON.stringify(review).includes("4567"));
  }
});

test("recovery follows actual settled work, never a global failure counter", () => {
  const parent: Run = {
    id: "sequence",
    subject: "s",
    text: "Verify the remaining changes",
    status: "delegated",
    recoveries: 8,
  };
  const step = (
    id: string,
    previous: string | undefined,
    changed?: boolean,
    category = "cases",
    modelId = "local",
    issue: Run["issue"] = "output_limit",
    gap = false,
  ) => {
    const child: Run = {
      id,
      subject: parent.subject,
      parent: parent.id,
      category,
      executor: "worker",
      executorTarget: { platform: "p", model: "m", modelId, effort: "high" },
      status: "failed",
      attempt: id + "-attempt",
      text: "Check remaining work",
      issue,
      recoveryOf: previous,
      executorSession: "native",
    };
    child.interruption = interruption(child, {
      error: "Interrupted",
      report: "partial",
      workspace: project,
      resumable: true,
      native: "session",
      workspaceChanged: changed,
      activity: {
        v: 1,
        seq: 5,
        offset: 1,
        open: [],
        completed: id === "idle" ? 0 : 4,
        failed: 0,
        retries: 0,
        tail: [],
        session: "native",
        gap: gap || undefined,
      },
    });
    db.put("runs", child);
    db.put("runs", { ...parent, child: id });
    collect(db, child);
    const result = db.run(parent.id);
    assert.equal(result.status, "queued");
    assert(!result.questionId);
    assert.equal(JSON.parse(result.review!).report, "partial");
    assert.equal(result.recoveries, (parent.recoveries ?? 0) + 1);
    collect(db, child);
    assert.equal(db.run(parent.id).recoveries, result.recoveries);
    parent.recoveries = result.recoveries;
    return result;
  };
  const first = step("start", undefined);
  assert.equal(
    JSON.parse(first.review!).interruption.recovery.action,
    "narrow",
  );
  for (let n = 0; n < 12; n++) {
    const next = step("progress" + n, n ? "progress" + (n - 1) : "start", true);
    assert(!next.reviewPlan);
    assert.equal(
      JSON.parse(next.review!).interruption.recovery.change,
      "changed",
    );
  }
  for (const [job, changed] of [
    ["nochange", false],
    ["missing", undefined],
  ] as const) {
    const after = step(job, "progress11", changed);
    assert.equal(after.reviewPlan, "take_over");
    assert.equal(JSON.parse(after.review!).resumable, false);
    assert.equal(db.run(job).interruption?.eligible, false);
  }
  assert.equal(
    step("gap", "start", true, "cases", "local", "output_limit", true)
      .reviewPlan,
    "take_over",
  );
  assert.equal(step("idle", "start", true).reviewPlan, "take_over");
  assert(
    !step("different-category", "start", false, "implementation").reviewPlan,
  );
  assert(
    !step("other-target", "start", false, "cases", "different").reviewPlan,
  );
  assert(
    !step("other-cause", "start", false, "cases", "local", "timeout")
      .reviewPlan,
  );
  const last = {
    ...db.run("other-cause"),
    status: "completed" as const,
    result: "Verified",
  };
  db.put("runs", { ...parent, child: last.id });
  collect(db, last);
  assert.equal(db.run(parent.id).recoveries, 0);
});

test("the worker compares only recovery workspaces, outside the daemon, without returning paths", async () => {
  const { runWorker } = await import("../src/control/worker.ts");
  const cwd = process.cwd();
  const dir = mkdtempSync(join(root, "change-"));
  try {
    process.chdir(dir);
    for (const [track, write] of [
      [false, true],
      [true, false],
      [true, true],
    ]) {
      const path = join(root, crypto.randomUUID());
      await runWorker(path, {
        commandId: "job",
        session: "s",
        adapter: "claude",
        resume: false,
        prompt: "Check work",
        compareWorkspace: track ? true : undefined,
        executor: {
          command: process.execPath,
          args: [
            "-e",
            write
              ? 'require("node:fs").writeFileSync("private-path","updated");process.exit(4)'
              : "process.exit(4)",
          ],
        },
      });
      const raw = readFileSync(path + ".done", "utf8");
      assert(!raw.includes("private-path"));
      assert.equal(JSON.parse(raw).workspaceChanged, track ? write : undefined);
    }
  } finally {
    process.chdir(cwd);
  }
});
