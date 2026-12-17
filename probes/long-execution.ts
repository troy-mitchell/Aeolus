// Run one real delegated command through a disposable daemon for longer than
// the former 15-minute default. Fixture architect, no model calls.
// Usage: node probes/long-execution.ts [seconds]   (default 960)
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { calls, setup } from "../tests/fixture.ts";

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
  const mark = Math.max(0, total - 70) * 1000;
  setTimeout(() => console.log("milestone before the former limit"), mark);
  setTimeout(() => {
    fs.appendFileSync(root + "/events", "finish " + Date.now() + "\n");
    console.log("Completed the long operation. Report follows.");
  }, total * 1000);
});
`;
const f = await setup({});
try {
  writeFileSync(f.dir + "/job.cjs", job);
  writeFileSync(
    f.dir + "/config/config.json",
    JSON.stringify({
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
    await wait(1000);
  }
  const child = last.runs.find((r: any) => r.parent === a.runId);
  const parent = last.runs.find((r: any) => r.id === a.runId);
  const events = existsSync(f.dir + "/events")
    ? readFileSync(f.dir + "/events", "utf8")
    : "";
  const result = {
    elapsedSeconds: Math.round((Date.now() - started) / 1000),
    child: {
      status: child?.status,
      issue: child?.issue,
      result: child?.result,
    },
    parent: { status: parent.status, question: parent.question },
    architectCalls: calls(f.cwd).length,
    executorStarts: events.split("\n").filter((l) => l.startsWith("start"))
      .length,
    executorFinished: events.includes("finish"),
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
  console.log(
    "PASS: a healthy job ran " + seconds + " s and reached one review",
  );
} finally {
  await f.close();
}
