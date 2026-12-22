import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { calls, setup } from "./fixture.ts";
import type { Run } from "../src/core/db.ts";

const command = String.raw`
const fs = require("node:fs");
let task = "";
process.stdin.on("data", chunk => task+=chunk);
process.stdin.on("end", () => {
  const name = task.match(/fixture-approved (\w+)/)[1];
  const record = state => fs.appendFileSync(process.env.MARKS, JSON.stringify({name, state, pid: process.pid, cwd: process.cwd(), at: Date.now(), peers: process.env.AEOLUS_OTHER_SESSIONS})+"\n");
  record("start");
  const stop = Date.now()+60000;
  function report(){
    if (name.startsWith("shared") && !fs.existsSync(process.env.HOME+"/shared.go")) {
      if (Date.now()>stop) process.exit(2);
      setTimeout(report,100);
      return;
    }
    if (fs.existsSync(".git")) {
      if (!fs.existsSync(process.env.HOME+"/"+name+".go")) {
        if(Date.now()>stop) process.exit(2);
        setTimeout(report,100);
        return;
      }
      if(name==="join" && !["alpha","beta","gamma"].every(x=>fs.existsSync(x)))process.exit(3);
      if (name.startsWith("check")) {
        if (!task.includes("Verification only.") || !task.includes("reserved for this job: rig.") ||
            task.includes("Commit this outcome") || !fs.existsSync("alpha") || !fs.existsSync("beta")) process.exit(4);
      } else {
        if (!task.includes("Use private outputs.")) process.exit(5);
        fs.writeFileSync(name,name);
        const git = args=>require("node:child_process").execFileSync("git",args);
        git(["add",name]);
        git(["commit","-m",name]);
      }
    }
    record("end");
    console.log("fixture-approved "+name);
  }
  setTimeout(report,300);
});`;
async function project(t: TestContext, limits = "") {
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
    "assignments:\n  code: {scope: Focused changes, executor: worker}\n" +
      limits,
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
test("independent sessions can delegate in one directory while siblings serialize", async (t) => {
  const f = await project(t);
  const first = await f.start(["shared1", "shared2"]);
  try {
    await f.until(() => existsSync(f.dir + "/marks") && f.marks().length === 1);
    const second = await f.start(["shared3"]);
    const s = await f.until(() => f.marks().length >= 2);
    assert.deepEqual(f.marks().map((m) => [m.name, m.state, m.peers]), [
      ["shared1", "start", "0"], ["shared3", "start", "1"],
    ]);
    assert(s.subjects.every((subject: any) => subject.workspacePeers === 1));
    assert.deepEqual(
      s.runs.filter((r: Run) => r.status === "running").map((r: Run) => r.parent),
      [first.runId, second.runId],
    );
    const pending = s.runs.find((r: Run) => r.status === "queued");
    assert.equal(pending.blockedReason, "workspace");
    assert.equal(pending.blockedBy.length, 1);
  } finally {
    writeFileSync(f.dir + "/shared.go", "");
  }
  const done = await f.until((s) => s.runs.every((r: Run) => r.status === "completed"));
  assert(done.subjects.every((s: any) => !s.workspacePeers));
  assert.equal(f.marks().length, 6);
});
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

function repository(cwd: string) {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });
  git("init", "-q", "-b", "dev");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgSign", "false");
  writeFileSync(cwd + "/.gitignore", "calls\n");
  git("add", ".gitignore");
  git("commit", "-qm", "Initial");
  return git;
}

test("a declined resume can recover once into independent jobs without replay", async (t) => {
  const f = await project(t);
  const git = repository(f.cwd);
  const names = ["alpha", "beta"];
  const jobs = names.map((name) => ({
    name,
    category: "code",
    task: "Implement fixture-approved " + name,
  }));
  writeFileSync(f.dir + "/recovery-graph", JSON.stringify({ jobs }));
  await f.follow("retry-missing-session");
  const running = await f.until(
    () => existsSync(f.dir + "/marks") && f.marks().length === 2,
  );
  assert.equal(running.runs.length, 3);
  assert.equal(running.runs[0].parallel.running, 2);
  assert.equal(new Set(f.marks().map((m) => m.pid)).size, 2);
  assert.equal(new Set(f.marks().map((m) => m.cwd)).size, 2);
  assert(f.marks().every((m) => m.state === "start"));
  const recovery = calls(f.cwd)[1].input;
  assert.match(recovery, /delegate_batch for independent outcomes/);
  assert.match(recovery, /Omit resume.*Do not repeat/);
  assert.doesNotMatch(recovery, /stage one self-contained/);
  for (const name of names) writeFileSync(f.dir + "/" + name + ".go", "");
  const done = await f.until(
    (s) =>
      s.runs[0].status === "completed" &&
      s.runs.slice(1).every((r: any) => r.isolation?.state === "released"),
  );
  assert.equal(done.runs.length, 3);
  const turns = calls(f.cwd);
  assert.equal(
    turns.filter((c) =>
      c.input.includes("The requested executor session is unavailable"),
    ).length,
    1,
  );
  assert.equal(f.marks().length, 4);
  assert.equal(new Set(turns.map((c) => c.session_id)).size, 1);
  assert.equal(git("branch", "--list", "aeolus/*"), "");
  assert.equal(git("status", "--porcelain"), "");
  for (const name of names) assert(existsSync(f.cwd + "/" + name));
});

test("a serial handoff in another project respects an occupied batch slot through restart", async (t) => {
  const f = await project(t, "concurrency: { global: 1 }\n");
  repository(f.cwd);
  const other = f.dir + "/other";
  mkdirSync(other);
  const { runId } = await f.start(["alpha"]);
  await f.until(() => existsSync(f.dir + "/marks") && f.marks().length === 1);
  const serial = await f.follow(
    "fixture-graph " +
      JSON.stringify({
        category: "code",
        task: "Implement fixture-approved solo",
      }),
    "claude",
    other,
  );
  const observed = async () => {
    const s = await f.until((s) =>
      s.runs.some(
        (r: any) =>
          r.parent === serial.runId && (r.slotWait || r.attempt || r.ended),
      ),
    );
    return s.runs.find((r: Run) => r.parent === serial.runId);
  };
  let before, after;
  try {
    before = await observed();
    await f.restart();
    after = await observed();
  } finally {
    writeFileSync(f.dir + "/alpha.go", "");
  }
  const final = await f.until((s) =>
    [runId, serial.runId].every(
      (id) => s.runs.find((r: Run) => r.id === id)?.status === "completed",
    ),
  );
  for (const wait of [before, after]) {
    assert.equal(wait.status, "queued");
    assert.equal(wait.slotWait, "capacity");
    assert(!wait.member && !wait.attempt && !wait.quotaWait);
  }
  assert.equal(before.id, after.id);
  assert(final.runs.every((r: any) => !r.slotWait));
  assert.deepEqual(
    f.marks().map(({ name, state }) => name + " " + state),
    ["alpha start", "alpha end", "solo start", "solo end"],
  );
});

test("independent edits overlap while exclusive checks wait for integration and serialize across restart", async (t) => {
  const f = await project(t);
  const git = repository(f.cwd);
  const go = (name: string) => writeFileSync(f.dir + "/" + name + ".go", "");
  const edits = ["alpha", "beta"];
  const verifications = ["checkA", "checkB"];
  const jobs = [
    ...edits.map((name) => ({
      name,
      category: "code",
      task: "Implement fixture-approved " + name,
    })),
    ...verifications.map((name, i) => ({
      name,
      category: "code",
      task: "Verify fixture-approved " + name,
      after: edits,
      resources: [i ? "RIG" : "rig"],
      verificationOnly: true,
    })),
  ];
  await f.follow("fixture-graph " + JSON.stringify({ jobs }));
  await f.until(() => existsSync(f.dir + "/marks") && f.marks().length === 2);
  const starts = f.marks();
  assert.deepEqual(starts.map((m) => m.name).sort(), edits);
  assert.equal(new Set(starts.map((m) => m.cwd)).size, 2);
  assert(starts.every((m) => m.state === "start"));
  go("alpha");
  const partial = await f.until((s) => s.runs[1].member.review === "accepted");
  assert(
    partial.runs
      .slice(3)
      .every((r: Run) => r.member?.blocked === "dependencies" && !r.attempt),
  );
  assert.equal(f.marks().length, 3);
  go("beta");
  const busy = (s: { runs: Run[] }) =>
    s.runs.slice(3).some((r) => r.status === "running") &&
    s.runs
      .slice(3)
      .some((r) => r.member?.blocked === "resources" && !r.attempt) &&
    f.marks().length === 5;
  await f.until(busy);
  const first = f.marks()[4].name;
  assert(verifications.includes(first));
  await f.restart();
  const restored = await f.until(busy);
  const holder = restored.runs
    .slice(3)
    .find((r: Run) => r.status === "running");
  const blocked = restored.runs
    .slice(3)
    .find((r: Run) => r.status === "queued");
  assert.deepEqual(blocked.resourceHolders, [
    { resource: "rig", job: holder.id, name: first },
  ]);
  assert.equal(restored.runs[0].parallel.running, 1);
  assert.equal(restored.runs[0].parallel.queued, 1);
  assert.equal(restored.runs[0].parallel.peak, 2);
  go(first);
  await f.until(() => f.marks().length === 7);
  go(verifications.find((n) => n !== first)!);
  const final = await f.until(
    (s) =>
      s.runs[0].status === "completed" &&
      s.runs.slice(1).every((r: any) => r.isolation?.state === "released"),
  );
  assert(
    final.runs.slice(1).every((r: Run) => r.member?.review === "accepted"),
  );
  assert.deepEqual(
    f
      .marks()
      .slice(4)
      .map((m) => m.state),
    ["start", "end", "start", "end"],
  );
  assert.equal(git("branch", "--list", "aeolus/*"), "");
  assert.equal(git("status", "--porcelain"), "");
  for (const name of edits) assert(existsSync(f.cwd + "/" + name));
  for (const name of verifications) assert(!existsSync(f.cwd + "/" + name));
});

test("an enclosing project discovers a linked branch and integrates only there after concurrent edits", async (t) => {
  const f = await project(t);
  const base = f.cwd + "/base",
    view = f.cwd + "/views/topic";
  mkdirSync(base);
  const git = repository(base);
  git("branch", "-m", "main");
  const baseline = git("rev-parse", "HEAD");
  mkdirSync(f.cwd + "/views");
  git("worktree", "add", "-q", "-b", "topic", view);
  const names = ["alpha", "beta"];
  const receipt = await f.follow(
    "fixture-graph " +
      JSON.stringify({
        repository: "views/topic",
        shared: "Retain the development branch.",
        jobs: names.map((name) => ({
          name,
          category: "code",
          task: "Implement fixture-approved " + name,
        })),
      }),
  );
  const started = await f.until(
    (s) =>
      s.runs[0]?.parallel?.running === 2 &&
      existsSync(f.dir + "/marks") &&
      f.marks().length === 2,
  );
  assert.equal(started.runs[0].id, receipt.runId);
  assert.equal(new Set(f.marks().map((v) => v.cwd)).size, 2);
  assert(
    started.runs
      .slice(1)
      .every(
        (r: Run) =>
          r.member?.repository === "views/topic" &&
          r.text.includes("Retain the development"),
      ),
  );
  for (const name of names) writeFileSync(f.dir + "/" + name + ".go", "");
  const final = await f.until(
    (s) =>
      s.runs[0]?.status === "completed" &&
      s.runs.slice(1).every((r: any) => r.isolation?.state === "released"),
  );
  assert.equal(final.runs[0].parallel.peak, 2);
  assert.equal(git("rev-parse", "HEAD"), baseline);
  assert.equal(git("branch", "--list", "aeolus/*"), "");
  assert.equal(git("status", "--porcelain"), "");
  for (const name of names) {
    assert(existsSync(view + "/" + name));
    assert(!existsSync(f.cwd + "/" + name) && !existsSync(base + "/" + name));
  }
});

test("three real workers retain distinct writers through restart and integrate out of order before the join", async (t) => {
  const f = await project(t);
  const git = repository(f.cwd);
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
  assert.equal(s.runs[0].parallel.peak, 3);
  assert.equal(s.runs[0].parallel.running, 0);
  assert.equal(s.runs[0].parallel.total, 4);
  assert(s.runs.every((r: any) => !("workerPeak" in r)));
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
