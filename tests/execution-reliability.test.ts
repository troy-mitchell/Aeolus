// Offline reproductions of a delegated job stopped by elapsed time.
// See docs/specs/15-execution-supervision.md for the target behavior.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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

test(
  "an executor stopped by an explicit limit returns its partial work to one architect review",
  { todo: "Phase 3 replaces the synthetic parent question with a review" },
  async (t) => {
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
