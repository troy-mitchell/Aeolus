// Offline reproductions of a delegated job stopped by elapsed time.
// See docs/specs/15-execution-supervision.md for the target behavior.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { nativeSandboxSkip } from "./native-sandbox.ts";
import { calls, fixtureModels, setup } from "./fixture.ts";

// One write, then a validation step that waits at a test-controlled barrier.
// Counters live outside the project so a reviewer can count side effects.
const executor = String.raw`
const fs = require("node:fs");
const root = process.argv[2];
const count = (name) => fs.appendFileSync(root + "/counters", name + "\n");
let task = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => (task += d));
process.stdin.on("end", () => {
  count("start");
  if (!fs.existsSync("new-file.txt")) {
    fs.writeFileSync("new-file.txt", "created by the executor\n");
    fs.appendFileSync("tracked.txt", "changed by the executor\n");
    count("write");
  }
  fs.writeFileSync(root + "/validation-pid", String(process.pid));
  count("validation");
  console.log("Wrote new-file.txt. Running validation.");
  const timer = setInterval(() => {
    if (!fs.existsSync(root + "/release")) return;
    clearInterval(timer);
    count("validation-done");
    console.log("Created new-file.txt, changed tracked.txt. Validation passed.");
  }, 50);
});
`;

async function stalledJob(config: object) {
  const f = await setup(config);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: f.cwd, stdio: "ignore" });
  git("init", "-q");
  writeFileSync(f.cwd + "/tracked.txt", "sentinel\n");
  writeFileSync(f.cwd + "/dirty.txt", "original\n");
  git("add", ".");
  git(
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.invalid",
    "commit",
    "-qm",
    "base",
  );
  writeFileSync(f.cwd + "/dirty.txt", "edited before delegation\n");
  writeFileSync(f.cwd + "/unrelated.txt", "untracked\n");
  writeFileSync(f.dir + "/executor.cjs", executor);
  writeFileSync(
    f.dir + "/config/delegation.yaml",
    "assignments:\n  code: {scope: Modify source files, executor: slow}\n",
  );
  const counters = () =>
    existsSync(f.dir + "/counters")
      ? readFileSync(f.dir + "/counters", "utf8")
          .trim()
          .split("\n")
      : [];
  return { ...f, counters };
}
const slow = (dir: string) => ({
  command: process.execPath,
  args: [dir + "/executor.cjs", dir],
});

/**
 * An executor that is stopped by an explicit limit. The limit holds for every
 * turn, and on a busy machine the architect needs longer to assign the job
 * than its executor to reach the barrier. So the architect begins without one.
 */
async function limitedJob(t: TestContext) {
  const f = await stalledJob({});
  t.after(f.close);
  // The executor command needs the temporary directory, so configure it
  // after setup. The daemon reads the configuration when it starts.
  const load = async (timeoutMs?: number) => {
    writeFileSync(
      f.dir + "/config/config.json",
      JSON.stringify({
        models: fixtureModels,
        timeoutMs,
        executors: { slow: slow(f.dir) },
      }),
    );
    await f.restart();
  };
  await load();
  const a = await f.follow("held-stall");
  await f.until((s) => s.runs[0].progress === "read");
  await load(2500);
  writeFileSync(f.dir + "/release-hold", "");
  return { ...f, a };
}

function groupGone(pid: number) {
  try {
    process.kill(-pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

test("an explicit execution limit stops a busy executor and preserves its partial work", async (t) => {
  const { a, ...f } = await limitedJob(t);
  const stopped = await f.until(
    (s) => s.runs.find((r: any) => r.parent === a.runId)?.status === "failed",
  );
  const child = stopped.runs.find((r: any) => r.parent === a.runId);
  assert.equal(child.issue, "timeout");
  assert.deepEqual(f.counters(), ["start", "write", "validation"]);
  assert.equal(
    readFileSync(f.cwd + "/new-file.txt", "utf8"),
    "created by the executor\n",
  );
  assert.equal(
    readFileSync(f.cwd + "/tracked.txt", "utf8"),
    "sentinel\nchanged by the executor\n",
  );
  assert.equal(
    readFileSync(f.cwd + "/dirty.txt", "utf8"),
    "edited before delegation\n",
  );
  assert.equal(readFileSync(f.cwd + "/unrelated.txt", "utf8"), "untracked\n");
  const pid = Number(readFileSync(f.dir + "/validation-pid", "utf8"));
  for (let n = 0; n < 400 && !groupGone(pid); n++) await wait(50);
  assert(groupGone(pid), "the stopped executor left a process behind");
});

test("an executor stopped by an explicit limit returns its partial work to one architect review", async (t) => {
  const { a, ...f } = await limitedJob(t);
  const done = await f.until((s) => {
    const parent = s.runs.find((r: any) => r.id === a.runId);
    return ["completed", "waiting", "failed"].includes(parent.status);
  });
  const parent = done.runs.find((r: any) => r.id === a.runId);
  assert.equal(parent.status, "completed", parent.question ?? parent.result);
  assert.equal(parent.question, undefined);
  assert(!done.inbox.some((i: any) => i.kind === "question"));
  const reviews = calls(f.cwd).slice(1);
  assert.equal(reviews.length, 1);
  assert.match(reviews[0].input, /interrupted/i);
  assert.match(reviews[0].input, /validation/i);
  assert(
    !done.entries.some(
      (e: any) =>
        e.role === "Architect" && /Provide more information/.test(e.text),
    ),
  );
  assert.deepEqual(f.counters(), ["start", "write", "validation"]);
});

const skip = nativeSandboxSkip();
test(
  "an approved stop interrupts the executor and returns its partial work to one review",
  { skip },
  async (t) => {
    const f = await stalledJob({});
    t.after(f.close);
    mkdirSync(f.dir + "/.claude", { recursive: true });
    writeFileSync(
      f.dir + "/config/config.json",
      JSON.stringify({
        architect: { adapter: "claude" },
        executors: { slow: slow(f.dir) },
        models: fixtureModels,
      }),
    );
    writeFileSync(
      f.dir + "/config/delegation.yaml",
      "supervision: {idleTimeout: 10s}\nassignments:\n  code: {scope: Modify source files, executor: slow}\n",
    );
    await f.restart();
    const a = await f.follow("stall");
    let asked: any;
    for (const end = Date.now() + 40000; !asked && Date.now() < end;) {
      const s = await f.api();
      asked = s.inbox.find((i: any) => i.source.startsWith("inspection:"));
      if (!asked) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert(asked, "the quiet job was never inspected");
    assert.equal(asked.kind, "confirmation");
    const running = (await f.api()).runs.find((r: any) => r.parent === a.runId);
    assert.equal(running.status, "running", "a proposal stopped the job");
    await f.api("inbox/" + asked.id + "/answer", {
      questionId: asked.questionId,
      decision: "approve",
      requestId: "approve-stop",
    });
    const done = await f.until((s) =>
      ["completed", "waiting", "failed"].includes(
        s.runs.find((r: any) => r.id === a.runId).status,
      ),
    );
    const parent = done.runs.find((r: any) => r.id === a.runId);
    const child = done.runs.find((r: any) => r.parent === a.runId);
    assert.equal(parent.status, "completed", parent.question);
    assert.equal(child.status, "failed");
    assert.equal(child.issue, "interrupted");
    assert.equal(child.interruption.cause, "interrupted");
    assert.equal(child.interrupt.attempt, child.attempt);
    assert(!done.inbox.some((i: any) => i.kind === "question"));
    const reviews = calls(f.cwd).slice(1);
    assert.equal(reviews.length, 1);
    assert.match(reviews[0].input, /interrupted before it reported/);
    assert.match(reviews[0].input, /Running validation/);
    assert.deepEqual(f.counters(), ["start", "write", "validation"]);
    assert(groupGone(Number(readFileSync(f.dir + "/validation-pid", "utf8"))));
    // The executor's partial change and the earlier user edit both remain.
    assert(existsSync(f.cwd + "/new-file.txt"));
    assert.equal(
      readFileSync(f.cwd + "/dirty.txt", "utf8"),
      "edited before delegation\n",
    );
  },
);

test("a delegated assignment and its report carry typed display provenance", async (t) => {
  const f = await stalledJob({});
  t.after(f.close);
  writeFileSync(
    f.dir + "/config/config.json",
    JSON.stringify({ models: fixtureModels, executors: { slow: slow(f.dir) } }),
  );
  await f.restart();
  const a = await f.follow("stall");
  await f.until(
    (s) => s.runs.find((r: any) => r.parent === a.runId)?.status === "running",
  );
  writeFileSync(f.dir + "/release", "");
  const done = await f.until(
    (s) => s.runs.find((r: any) => r.id === a.runId).status === "completed",
  );
  const child = done.runs.find((r: any) => r.parent === a.runId);
  const linked = done.entries.filter((e: any) => e.run === child.id);
  assert.deepEqual(
    linked.map((e: any) => e.kind),
    ["assignment", "job_result"],
  );
  // The complete text stays available for details.
  assert.equal(linked[0].text, "stall fixture");
});

const restricted = {
  skip,
};
async function directed(t: import("node:test").TestContext) {
  const f = await stalledJob({});
  const release = () => writeFileSync(f.dir + "/release", "");
  t.after(async () => {
    release();
    await f.close();
  });
  mkdirSync(f.dir + "/.claude", { recursive: true });
  writeFileSync(
    f.dir + "/config/config.json",
    JSON.stringify({
      architect: { adapter: "claude" },
      executors: { slow: slow(f.dir) },
      models: fixtureModels,
    }),
  );
  await f.restart();
  const a = await f.follow("stall");
  const state = await f.until(
    (v) => v.runs[0]?.directionTarget && existsSync(f.dir + "/validation-pid"),
  );
  const [p, c] = state.runs;
  const send = (text: string, requestId = text, overrides = {}) =>
    f.api("subjects/" + a.subjectId + "/send", {
      requestId,
      text,
      mode: "redirect",
      expectedRun: p.id,
      expectedAttempt: p.attempt,
      expectedJob: c.id,
      expectedJobAttempt: c.attempt,
      ...overrides,
    });
  const pid = Number(readFileSync(f.dir + "/validation-pid", "utf8"));
  return { ...f, p, c, pid, send, release };
}
test(
  "immediate decisions are pinned, idempotent and leave the live job alone until a clarified stop",
  restricted,
  async (t) => {
    const f = await directed(t);
    await assert.rejects(
      f.send("take_over", "stale", { expectedJobAttempt: "old" }),
    );
    for (const text of ["continue", "answer", "invalid"]) {
      const receipt = await f.send(text);
      assert.deepEqual(await f.send(text), receipt);
      await f.until((v) => v.runs[0].directionTarget);
      assert.equal(groupGone(f.pid), false);
    }
    await f.send("clarify");
    const state = await f.until((v) => v.runs[1].directing === "question");
    const notice = state.inbox.find(
      (i: any) => i.source === "direction:" + f.c.id,
    );
    assert.match(notice.text, /Decision on stall/);
    assert.equal(state.runs[1].direction, undefined);
    await assert.rejects(f.send("take_over"));
    await f.restart();
    const url = "inbox/" + notice.id + "/answer";
    await assert.rejects(f.api(url, { questionId: "old", text: "take_over" }));
    await f.api(url, {
      questionId: notice.questionId,
      text: "please take_over",
      requestId: "clarified",
    });
    const end = await f.until((v) => v.runs[0].status === "completed");
    assert.equal(end.runs[1].interrupt.plan, "take_over");
    assert.equal(end.runs[1].issue, "interrupted");
    assert.ok(groupGone(f.pid));
    assert.equal(calls(f.cwd).length, 2);
    assert.match(calls(f.cwd)[1].input, /please take_over/);
    assert.match(calls(f.cwd)[1].input, /Do not delegate it again/);
    assert.equal(calls(f.cwd)[1].session_id, calls(f.cwd)[0].session_id);
    assert.deepEqual(f.counters(), ["start", "write", "validation"]);
  },
);
test(
  "architect reassignment drains the old process and retains the first write",
  restricted,
  async (t) => {
    const f = await directed(t);
    await f.send("revised scope reassign");
    await f.until(
      () => f.counters().filter((x) => x === "validation").length === 2,
    );
    assert.ok(groupGone(f.pid));
    await assert.rejects(f.send("take_over", "late"));
    f.release();
    const end = await f.until((v) => v.runs[0].status === "completed");
    assert.equal(end.runs[1].interrupt.plan, "reassign");
    assert.match(calls(f.cwd)[1].input, /remaining revised scope/);
    assert.equal(end.runs[2].status, "completed");
    assert.equal(f.counters().filter((x) => x === "write").length, 1);
    assert.equal(
      readFileSync(f.cwd + "/dirty.txt", "utf8"),
      "edited before delegation\n",
    );
  },
);
test(
  "a returned job withdraws the question and retains the correction",
  restricted,
  async (t) => {
    const f = await directed(t);
    await f.send("scope clarify");
    const state = await f.until((v) => v.runs[1].directing === "question");
    const notice = state.inbox.find(
      (i: any) => i.source === "direction:" + f.c.id,
    );
    f.release();
    const end = await f.until((v) => v.runs[0].status === "completed");
    assert.ok(!end.inbox.some((i: any) => i.id === notice.id));
    assert.equal(end.runs[1].interrupt, undefined);
    await assert.rejects(
      f.api("inbox/" + notice.id + "/answer", {
        questionId: notice.questionId,
        text: "take_over",
      }),
    );
    assert.match(calls(f.cwd)[1].input, /scope clarify/);
  },
);

test(
  "dismissing a clarification leaves the writer running and a later takeover blocks automatic redelegation",
  restricted,
  async (t) => {
    const f = await directed(t);
    await f.send("confirm clarify");
    const snapshot = await f.until((v) => v.runs[1].directing === "question");
    const notice = snapshot.inbox.find(
      (i: any) => i.source === "direction:" + f.c.id,
    );
    await f.api("inbox/" + notice.id + "/answer", {
      questionId: notice.questionId,
      decision: "decline",
    });
    const running = await f.api();
    assert.equal(running.runs[0].directionTarget.job, f.c.id);
    assert.ok(!groupGone(f.pid));
    // The fixture tries to delegate again during review.
    await f.send("revised scope reassign take_over");
    const end = await f.until((v) => v.runs[0].status === "waiting");
    assert.match(end.runs[0].question, /taking over/);
    assert.equal(end.runs.length, 2);
    assert.ok(groupGone(f.pid));
    assert.equal(f.counters().filter((x) => x === "start").length, 1);
  },
);
