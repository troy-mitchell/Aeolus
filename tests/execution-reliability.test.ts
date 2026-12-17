// Offline reproductions of a delegated job stopped by elapsed time.
// See docs/specs/15-execution-supervision.md for the target behavior.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { calls, setup } from "./fixture.ts";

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

function groupGone(pid: number) {
  try {
    process.kill(-pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

test("an explicit execution limit stops a busy executor and preserves its partial work", async (t) => {
  // The executor command needs the temporary directory, so configure it
  // after setup and restart once to load it.
  const f = await stalledJob({});
  t.after(f.close);
  writeFileSync(
    f.dir + "/config/config.json",
    JSON.stringify({ timeoutMs: 2500, executors: { slow: slow(f.dir) } }),
  );
  await f.restart();
  const a = await f.follow("stall");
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
  for (let n = 0; n < 40 && !groupGone(pid); n++) await wait(50);
  assert(groupGone(pid), "the stopped executor left a process behind");
});

test("an executor stopped by an explicit limit returns its partial work to one architect review", async (t) => {
  const f = await stalledJob({});
  t.after(f.close);
  writeFileSync(
    f.dir + "/config/config.json",
    JSON.stringify({ timeoutMs: 2500, executors: { slow: slow(f.dir) } }),
  );
  await f.restart();
  const a = await f.follow("stall");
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

const sandboxed =
  existsSync("/usr/bin/bwrap") &&
  spawnSync("/usr/bin/bwrap", [
    "--unshare-all",
    "--share-net",
    "--ro-bind",
    "/",
    "/",
    "--",
    "/bin/true",
  ]).status === 0;
test(
  "an approved stop interrupts the executor and returns its partial work to one review",
  { skip: sandboxed ? false : "bubblewrap and user namespaces required" },
  async (t) => {
    const f = await stalledJob({});
    t.after(f.close);
    mkdirSync(f.dir + "/.claude", { recursive: true });
    writeFileSync(
      f.dir + "/config/config.json",
      JSON.stringify({
        architect: { adapter: "claude" },
        executors: { slow: slow(f.dir) },
        modules: { mainstage: { enabled: false } },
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

test(
  "a delegated assignment and its report carry typed display provenance",
  { todo: "Phase 4 adds typed provenance for collapsed cards" },
  async (t) => {
    const f = await stalledJob({});
    t.after(f.close);
    writeFileSync(
      f.dir + "/config/config.json",
      JSON.stringify({ executors: { slow: slow(f.dir) } }),
    );
    await f.restart();
    const a = await f.follow("stall");
    await f.until(
      (s) =>
        s.runs.find((r: any) => r.parent === a.runId)?.status === "running",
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
    assert.equal(linked[0].text, "stall");
  },
);
