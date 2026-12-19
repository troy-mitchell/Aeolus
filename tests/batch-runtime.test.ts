import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { calls, setup } from "./fixture.ts";
import type { Run } from "../src/core/db.ts";

const command = String.raw`
const fs = require("node:fs");
let task = "";
process.stdin.on("data", chunk => task+=chunk);
process.stdin.on("end", () => {
  const name = task.match(/fixture-approved (\w+)/)[1];
  const record = state => fs.appendFileSync(process.env.MARKS, JSON.stringify({name, state, pid: process.pid, cwd: process.cwd(), at: Date.now()})+"\n");
  record("start");
  setTimeout(() => {
    record("end");
    console.log("fixture-approved "+name);
  }, 300);
});`;
async function project(t: TestContext) {
  const f = await setup({
    executors: {
      worker: {
        command: process.execPath,
        args: [
          "-e",
          command.replace(
            "process.env.MARKS",
            'require("node:path").join(process.env.HOME,"marks")',
          ),
        ],
      },
    },
  });
  t.after(f.close);
  writeFileSync(
    f.dir + "/config/delegation.yaml",
    "assignments:\n  code: {scope: Focused changes, executor: worker}\n",
  );
  const start = (names: string[], after?: string[]) =>
    f.follow(
      "fixture-graph " +
        JSON.stringify({
          jobs: names.map((name, i) => ({
            name,
            category: "code",
            task: "Implement fixture-approved " + name,
            after: i === names.length - 1 ? after : undefined,
          })),
        }),
    );
  const marks = () =>
    readFileSync(f.dir + "/marks", "utf8")
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s));
  return { ...f, start, marks };
}
test("non-Git batch serializes writers and holds the next message until all reviews finish", async (t) => {
  const f = await project(t);
  const { subjectId } = await f.start(
    ["alpha", "beta", "join"],
    ["alpha", "beta"],
  );
  await f.until((s) => s.runs[0]?.status === "delegated");
  const held = await f.api("subjects/" + subjectId + "/send", {
    text: "later",
  });
  assert.equal(held.delivery, "held");
  await f.restart();
  const s = await f.until(
    (s) => s.runs.length === 5 && s.runs[4]?.status === "completed",
  );
  assert(
    s.runs
      .slice(1, 4)
      .every(
        (job: Run) =>
          job.status === "completed" && job.member?.review === "accepted",
      ),
  );
  assert.equal(s.runs[0].status, "completed");
  assert.deepEqual(
    f.marks().map((m) => m.name + " " + m.state),
    [
      "alpha start",
      "alpha end",
      "beta start",
      "beta end",
      "join start",
      "join end",
    ],
  );
  const requests = calls(f.cwd);
  assert.equal(
    requests.filter((c) => c.input.includes("Review only job ")).length,
    3,
  );
  assert.equal(requests.at(-1)?.input, "later");
});
