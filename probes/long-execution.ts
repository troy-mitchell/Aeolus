// Run one real delegated command through a disposable daemon for longer than
// the former 15-minute default. Fixture architect, no model calls.
// Usage: node probes/long-execution.ts [seconds]   (default 960)
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { calls, fixtureModels, setup } from "../tests/fixture.ts";

const seconds = Number(process.argv[2] ?? 960);
assert(Number.isSafeInteger(seconds) && seconds > 0, "Expected seconds");
// Report output shortly before the former limit, stay busy across it,
// then return a nonempty report.
const job = String.raw`
const fs = require("node:fs");
const [root, total] = [process.argv[2], Number(process.argv[3])];
fs.appendFileSync(root + "/events", "start " + Date.now() + " " + process.pid + "\n");
process.stdin.resume();
process.stdin.on("end", () => {
  fs.appendFileSync(root + "/project/sentinel", "validated once\n");
  const mark = Math.min(890, Math.max(0, total - 70)) * 1000;
  setTimeout(() => {
    fs.appendFileSync(root + "/events", "milestone " + Date.now() + "\n");
    console.log("milestone before the former limit");
  }, mark);
  setTimeout(() => {
    fs.appendFileSync(root + "/events", "finish " + Date.now() + "\n");
    console.log("Completed the long operation. Report follows.");
  }, total * 1000);
});
`;
const f = await setup({});
try {
  writeFileSync(f.cwd + "/sentinel", "existing work\n");
  writeFileSync(f.dir + "/job.cjs", job);
  writeFileSync(
    f.dir + "/config/config.json",
    JSON.stringify({
      models: fixtureModels,
      executors: {
        long: {
          command: process.execPath,
          args: [f.dir + "/job.cjs", f.dir, String(seconds)],
        },
      },
    }),
  );
  writeFileSync(
    f.dir + "/config/delegation.yaml",
    "assignments:\n  code: {scope: Modify source files, executor: long}\n",
  );
  await f.restart();
  const started = Date.now();
  const a = await f.follow("stall");
  let last: any;
  for (;;) {
    last = await f.api();
    const parent = last.runs.find((r: any) => r.id === a.runId);
    if (["completed", "waiting", "failed", "cancelled"].includes(parent.status))
      break;
    assert.deepEqual(last.inbox, [], "Premature notice during healthy work");
    assert(Date.now() - started < (seconds + 120) * 1000, "Review overdue");
    await wait(1000);
  }
  const child = last.runs.find((r: any) => r.parent === a.runId);
  const parent = last.runs.find((r: any) => r.id === a.runId);
  const events = existsSync(f.dir + "/events")
    ? readFileSync(f.dir + "/events", "utf8")
    : "";
  const lines = events.trim().split("\n");
  const [, start, pid] = lines[0].split(" ").map(Number);
  const recorded = (name: string) =>
    Number(lines.find((line) => line.startsWith(name + " "))?.split(" ")[1]);
  const result = {
    pid,
    startedAt: start,
    milestoneAt: recorded("milestone"),
    finishedAt: recorded("finish"),
    elapsedSeconds: Math.round((Date.now() - started) / 1000),
    child: {
      status: child?.status,
      issue: child?.issue,
      result: child?.result,
    },
    parent: { status: parent.status, question: parent.question },
    architectCalls: calls(f.cwd).length,
    executorStarts: lines.filter((line) => line.startsWith("start ")).length,
    unread: last.inbox.filter((item: any) => item.kind === "unread").length,
  };
  console.log(JSON.stringify(result, null, 2));
  assert.equal(result.child.status, "completed", "The job did not complete");
  assert.equal(result.parent.status, "completed");
  assert.equal(
    result.architectCalls,
    2,
    "Expected one delegation and one review",
  );
  assert.equal(result.executorStarts, 1);
  assert.deepEqual(
    lines.map((line) => line.split(" ")[0]),
    ["start", "milestone", "finish"],
  );
  assert(
    start >= started &&
      start <= result.milestoneAt &&
      result.milestoneAt <= result.finishedAt,
  );
  assert(result.finishedAt - start >= seconds * 1000 - 100);
  assert.match(result.child.result, /Completed the long operation/);
  assert.equal(
    readFileSync(f.cwd + "/sentinel", "utf8"),
    "existing work\nvalidated once\n",
  );
  assert.equal(last.inbox.length, 1);
  assert.equal(result.unread, 1);
  assert.equal(last.inbox[0].source, parent.id);
  assert(
    last.entries.some(
      (entry: any) => entry.id === last.inbox[0].id && entry.run === parent.id,
    ),
  );
  assert(Number.isSafeInteger(pid) && pid > 1);
  for (const target of [pid, -pid])
    assert.throws(() => process.kill(target, 0), { code: "ESRCH" });
  await f.restart();
  const reopened = await f.api();
  assert.deepEqual(reopened.inbox, last.inbox);
  assert.equal(calls(f.cwd).length, 2);
  console.log(
    "PASS: a healthy job ran " + seconds + " s and reached one review",
  );
} finally {
  await f.close();
}
