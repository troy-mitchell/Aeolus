import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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
  const stop = Date.now()+60000;
  function report(){
    if (fs.existsSync(".git")) {
      if (!fs.existsSync(process.env.HOME+"/"+name+".go")) {
        if(Date.now()>stop) process.exit(2);
        setTimeout(report,100);
        return;
      }
      if(name==="join" && !["alpha","beta","gamma"].every(x=>fs.existsSync(x)))process.exit(3);
      fs.writeFileSync(name,name);
      const git = args=>require("node:child_process").execFileSync("git",args);
      git(["add",name]);
      git(["commit","-m",name]);
    }
    record("end");
    console.log("fixture-approved "+name);
  }
  setTimeout(report,300);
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

test("three real workers retain distinct writers through restart and integrate out of order before the join", async (t) => {
  const f = await project(t);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: f.cwd, encoding: "utf8" });
  git("init", "-q", "-b", "dev");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgSign", "false");
  writeFileSync(f.cwd + "/.gitignore", "calls\n");
  git("add", ".gitignore");
  git("commit", "-qm", "Initial");
  const names = ["alpha", "beta", "gamma"];
  const go = (name: string) => writeFileSync(f.dir + "/" + name + ".go", "");
  const { runId } = await f.start([...names, "join"], names);
  await f.until(
    (s) =>
      s.runs.filter((j: Run) => j.parent === runId && j.status === "running")
        .length === 3 &&
      existsSync(f.dir + "/marks") &&
      f.marks().length === 3,
  );
  const starts = f.marks();
  assert.equal(new Set(starts.map((m) => m.cwd)).size, 3);
  assert.equal(new Set(starts.map((m) => m.pid)).size, 3);
  assert(starts.every((m) => m.cwd !== f.cwd));
  await f.restart();
  go("gamma");
  const partial = await f.until((s) => s.runs[3].member.review === "accepted");
  assert.equal(partial.runs[1].status, "running");
  assert.equal(partial.runs[2].status, "running");
  assert.equal(partial.runs[4].member.blocked, "dependencies");
  assert(!JSON.stringify(partial.runs[1]).includes(starts[0].cwd));
  go("alpha");
  go("beta");
  go("join");
  const s = await f.until(
    (s) =>
      s.runs[0].status === "completed" &&
      s.runs.slice(1).every((j: any) => j.isolation?.state === "released"),
  );
  assert.equal(s.runs.length, 5);
  const data = f.marks();
  assert.equal(data.length, 8);
  assert.equal(data[3].name, "gamma");
  assert.equal(data[6].name, "join");
  assert.equal(data[6].state, "start");
  assert(starts.every((m) => !existsSync(m.cwd)));
  assert.equal(git("branch", "--list", "aeolus/*"), "");
  assert.equal(git("status", "--porcelain"), "");
  for (const name of [...names, "join"])
    assert.equal(readFileSync(f.cwd + "/" + name, "utf8"), name);
});
