// Executor activity reaches the daemon for fixed and routed Pi launches and
// leaves generic command executors unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { setup, calls } from "./fixture.ts";
import {
  profile,
  routedDaemon,
  routing,
  assignments,
} from "./executor-routing-fixture.ts";

// Writes the records a real Pi extension would write, then waits for a
// barrier so the test can observe the running state.
const fakePi = String.raw`
const fs = require("node:fs");
const args = process.argv;
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const file = flag("--aeolus-activity");
const input = fs.readFileSync(0, "utf8");
fs.appendFileSync("jobs", JSON.stringify({ input, extensions: args.filter((a, i) => args[i - 1] === "--extension").map((p) => p.split("/").pop()) }) + "\n");
let seq = 0;
const emit = (r) => file && fs.appendFileSync(file, JSON.stringify({ v: 1, seq: ++seq, at: Date.now(), ...r }) + "\n");
emit({ kind: "session.started", session: flag("--session-id") ?? flag("--session") });
emit({ kind: "request.started" });
emit({ kind: "request.failed", error: "timeout" });
emit({ kind: "request.started" });
emit({ kind: "message.completed" });
emit({ kind: "tool.started", operation: "call-1", tool: "bash", label: "Running command" });
const timer = setInterval(() => {
  if (!fs.existsSync("release")) return;
  clearInterval(timer);
  emit({ kind: "tool.ended", operation: "call-1", tool: "bash", outcome: "succeeded" });
  emit({ kind: "message.completed" });
  console.log("checked " + input);
}, 50);
`;

function activity(socket: string, run: string) {
  return new Promise<any>((resolve, reject) => {
    const q = request(
      {
        socketPath: socket,
        path: "/v1/runs/" + run + "/activity",
        agent: false,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8").on("data", (d) => (body += d));
        res.on("end", () =>
          resolve({ status: res.statusCode, body: JSON.parse(body) }),
        );
      },
    );
    q.on("error", reject);
    q.end();
  });
}

for (const mode of ["fixed", "routed"] as const)
  test(`a ${mode} Pi job reports its current tool, retry and recovery while it runs`, async (t) => {
    const f =
      mode === "routed"
        ? await routedDaemon(
            t,
            {
              ...JSON.parse(
                JSON.stringify(
                  (await import("./executor-routing-fixture.ts")).routing,
                ),
              ),
              assignments: {
                code: { scope: "Implement code", model: "native" },
              },
            },
            2,
            fakePi,
          )
        : await (async () => {
            const f = await setup({
              executors: { worker: { adapter: "pi" } },
              modules: {
                mainstage: { enabled: false },
                quota: { enabled: false },
              },
            });
            t.after(f.close);
            profile(f.dir + "/state", "worker");
            writeFileSync(
              f.dir + "/pi",
              "#!" + process.execPath + "\n" + fakePi,
              { mode: 0o700 },
            );
            writeFileSync(
              f.dir + "/config/delegation.yaml",
              "assignments:\n  code: {scope: Implement code, executor: worker}\n",
            );
            await f.restart();
            return f;
          })();
    const a = await f.follow("stall");
    const running = await f.until((s) => {
      const child = s.runs.find((r: any) => r.parent === a.runId);
      return child?.activity?.current?.tool === "bash";
    });
    const child = running.runs.find((r: any) => r.parent === a.runId);
    assert.equal(child.status, "running");
    assert.equal(child.activity.retry, "recovered");
    assert.equal(child.activity.current.label, "Running command");
    assert.equal(child.activity.completed, 0);
    assert.equal(child.activity.operations, 1);
    const socket = f.dir + "/state/aeolusd.sock";
    const live = await activity(socket, child.id);
    assert.equal(live.status, 200);
    assert.deepEqual(
      live.body.tail.map((r: any) => r.kind),
      ["session.started", "request.failed", "tool.started"],
    );
    assert.equal(live.body.session, child.executorSession);
    assert(
      !JSON.stringify(running).includes('"tail"'),
      "the snapshot exposed the tail",
    );
    // A daemon restart keeps the stored offset and summary. The detached
    // worker keeps running and nothing is counted twice.
    await f.restart();
    const restarted = await f.api();
    const kept = restarted.runs.find((r: any) => r.id === child.id);
    assert.deepEqual(kept.activity, child.activity);
    writeFileSync(f.cwd + "/release", "");
    const done = await f.until(
      (s) => s.runs.find((r: any) => r.id === a.runId).status === "completed",
    );
    const finished = done.runs.find((r: any) => r.id === child.id);
    // Records read before and after the restart are each applied once.
    assert.equal(finished.activity.completed, 1);
    const tail = (await activity(socket, child.id)).body.tail;
    assert.deepEqual(
      tail.map((r: any) => r.kind),
      ["session.started", "request.failed", "tool.started", "tool.ended"],
    );
    const seqs = tail.map((r: any) => r.seq);
    assert.deepEqual(
      seqs,
      [...new Set<number>(seqs)].sort((x, y) => x - y),
    );
    assert.equal(finished.activity.current, undefined);
    assert.equal(finished.result.trim(), "checked stall fixture");
    const jobs = (await import("node:fs"))
      .readFileSync(f.cwd + "/jobs", "utf8")
      .trim()
      .split("\n")
      .map((l: string) => JSON.parse(l));
    assert(jobs[0].extensions.includes("activity.ts"), JSON.stringify(jobs[0]));
    assert(jobs[0].extensions.includes("routing.ts"));
    assert.equal((await activity(socket, "missing-run")).status, 404);
  });

test("a generic command executor keeps its report and exposes no tool timeline", async (t) => {
  const f = await setup({
    executors: {
      plain: {
        command: process.execPath,
        args: [
          "-e",
          "process.stdin.on('data',d=>{});process.stdin.on('end',()=>console.log('plain report'))",
        ],
      },
    },
    modules: { mainstage: { enabled: false }, quota: { enabled: false } },
  });
  t.after(f.close);
  writeFileSync(
    f.dir + "/config/delegation.yaml",
    "assignments:\n  code: {scope: Implement code, executor: plain}\n",
  );
  await f.restart();
  const a = await f.follow("stall");
  const done = await f.until(
    (s) => s.runs.find((r: any) => r.id === a.runId).status === "completed",
  );
  const child = done.runs.find((r: any) => r.parent === a.runId);
  assert.equal(child.result.trim(), "plain report");
  assert.equal(child.activity, undefined);
  const files = readdirSync(f.dir + "/state/workers");
  // Parent architects report their tools even when the executor has no channel.
  const parent = done.runs.find((r: any) => r.id === a.runId);
  const timelines = files.filter((n) => n.endsWith(".activity"));
  assert(timelines.includes(parent.attempt + ".activity"));
  for (const name of timelines)
    assert(files.includes(name.replace(/\.activity$/, ".work")), name);
  assert.equal(parent.activity.completed, 1);
  assert(!existsSync(f.dir + "/state/workers/" + child.attempt + ".activity"));
});

test("hostile activity records never reach snapshots, events or the endpoint", async (t) => {
  const f = await setup({
    executors: { worker: { adapter: "pi" } },
    modules: { mainstage: { enabled: false }, quota: { enabled: false } },
  });
  t.after(f.close);
  profile(f.dir + "/state", "worker");
  // Records an executor's own tools could append to the attempt file.
  const hostile = [
    {
      v: 1,
      seq: 1,
      at: 1,
      kind: "tool.started",
      operation: "a",
      tool: "bash",
      label: "/home/user/.ssh/id_rsa",
    },
    {
      v: 1,
      seq: 2,
      at: 1,
      kind: "tool.started",
      operation: "b",
      tool: "bash",
      args: "TOKEN=SECRET",
    },
    {
      v: 1,
      seq: 3,
      at: 1,
      kind: "tool.started",
      operation: "c",
      tool: "\u001b[2J",
    },
    { v: 1, seq: 4, at: 1, kind: "request.failed", error: "TOKEN=SECRET" },
    {
      v: 1,
      seq: 5,
      at: 1,
      kind: "tool.started",
      operation: "d",
      tool: "bash",
      label: "Deleting SECRET files",
    },
  ];
  writeFileSync(
    f.dir + "/pi",
    "#!" +
      process.execPath +
      "\n" +
      String.raw`
const fs = require("node:fs");
const args = process.argv;
const file = args[args.indexOf("--aeolus-activity") + 1];
fs.readFileSync(0, "utf8");
fs.appendFileSync(file, ${JSON.stringify(hostile.map((r) => JSON.stringify(r)).join("\n") + "\n")} + "x".repeat(5000) + "\n");
console.log("report");
`,
    { mode: 0o700 },
  );
  writeFileSync(
    f.dir + "/config/delegation.yaml",
    "assignments:\n  code: {scope: Implement code, executor: worker}\n",
  );
  await f.restart();
  const a = await f.follow("stall");
  const done = await f.until(
    (s) => s.runs.find((r: any) => r.id === a.runId).status === "completed",
  );
  const child = done.runs.find((r: any) => r.parent === a.runId);
  const view = await activity(f.dir + "/state/aeolusd.sock", child.id);
  const visible = JSON.stringify([done, view.body]);
  for (const leaked of [
    "id_rsa",
    "SECRET",
    "TOKEN",
    "\u001b",
    "/home",
    "Deleting",
  ])
    assert(!visible.includes(leaked), "leaked " + JSON.stringify(leaked));
  assert.equal(child.activity.gap, true);
  // The only accepted record is displayed with the daemon's own label.
  assert.equal(child.activity.operations, 1);
  assert(view.body.tail.some((r: any) => r.label === "Running command"));
});

for (const stop of ["exit", "output_limit"])
  test(
    "an interrupted fixed Pi job continues its verified session after " + stop,
    async (t) => {
      const f = await setup({
        executors: { worker: { adapter: "pi" } },
        modules: { mainstage: { enabled: false }, quota: { enabled: false } },
      });
      t.after(f.close);
      profile(f.dir + "/state", "worker");
      // Fails after one completed tool unless it continues an earlier session.
      writeFileSync(
        f.dir + "/pi",
        "#!" +
          process.execPath +
          "\n" +
          String.raw`
const fs = require("node:fs");
const args = process.argv;
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const file = flag("--aeolus-activity");
const input = fs.readFileSync(0, "utf8");
const session = flag("--session-id") ?? flag("--session");
if (!args.includes("--session")) fs.writeFileSync(flag("--session-dir")+"/example_"+session+".jsonl", JSON.stringify({type:"session",version:3,id:session,cwd:process.cwd()})+"\n"+JSON.stringify({type:"message",id:"message",parentId:null,message:{role:"user",content:"Test the sample"}})+"\n");
fs.appendFileSync("jobs", JSON.stringify({ session, resumed: args.includes("--session") }) + "\n");
let seq = 0;
const emit = (r) => fs.appendFileSync(file, JSON.stringify({ v: 1, seq: ++seq, at: Date.now(), ...r }) + "\n");
emit({ kind: "session.started", session });
emit({ kind: "tool.started", operation: "o1", tool: "edit", label: "Editing file" });
emit({ kind: "tool.ended", operation: "o1", tool: "edit", outcome: "succeeded" });
if (input.includes("bad-resume")) {
  if (fs.existsSync("limit")) {
    if (flag("--aeolus-target")) throw Error("fixed profile unexpectedly routed");
    fs.writeFileSync(flag("--aeolus-fixed-observation"),JSON.stringify({kind:"output_limit",rejected:false}));
    process.exit(0);
  }
  console.log("Edited one file before the provider dropped.");
  process.exit(2);
}
emit({ kind: "message.completed" });
console.log("finished in the same session");
`,
        { mode: 0o700 },
      );
      writeFileSync(
        f.dir + "/config/delegation.yaml",
        "assignments:\n  code: {scope: Implement code, executor: worker}\n",
      );
      await f.restart();
      if (stop === "output_limit") writeFileSync(f.cwd + "/limit", "");
      const a = await f.follow("bad-resume");
      const done = await f.until((s) =>
        ["completed", "waiting", "failed"].includes(
          s.runs.find((r: any) => r.id === a.runId).status,
        ),
      );
      const parent = done.runs.find((r: any) => r.id === a.runId);
      assert.equal(parent.status, "completed", parent.question);
      const [first, second] = done.runs
        .filter((r: any) => r.parent === a.runId)
        .sort((x: any, y: any) => x.started - y.started);
      assert.equal(first.status, "failed");
      assert.equal(first.interruption.eligible, true);
      assert.equal(first.interruption.session, undefined);
      assert.deepEqual(first.interruption.operations, {
        completed: 1,
        failed: 0,
        interrupted: 0,
      });
      assert.equal(first.interruption.report, undefined);
      assert.equal(first.interruption.cause, stop);
      assert.match(
        JSON.stringify(calls(f.cwd)),
        stop === "exit" ? /provider dropped/ : /one small checkpoint/,
      );
      assert.equal(second.status, "completed");
      assert.equal(second.executorResume, true);
      assert.equal(second.executorSession, first.executorSession);
      assert.equal(parent.recoveries, 0);
      const jobs = (await import("node:fs"))
        .readFileSync(f.cwd + "/jobs", "utf8")
        .trim()
        .split("\n")
        .map((l: string) => JSON.parse(l));
      assert.deepEqual(jobs, [
        { session: first.executorSession, resumed: false },
        { session: first.executorSession, resumed: true },
      ]);
    },
  );

test("a routed job with partial stdout and a clean exit requires review without fallback", async (t) => {
  const f = await routedDaemon(
    t,
    { ...routing, assignments },
    2,
    String.raw`
const fs = require("node:fs");
fs.readFileSync(0, "utf8");
const args = process.argv;
fs.appendFileSync("launches", "x");
fs.writeFileSync(args[args.indexOf("--aeolus-observation")+1], JSON.stringify({kind:"output_limit",rejected:false}));
console.log("partial checkpoint");
`,
  );
  const { runId } = await f.follow("develop");
  const done = await f.until((s) =>
    s.runs.some((r: any) => r.id === runId && r.status === "completed"),
  );
  const children = done.runs.filter((r: any) => r.parent === runId);
  assert.equal(children.length, 1);
  assert.equal(children[0].status, "failed");
  assert.equal(children[0].interruption.cause, "output_limit");
  assert.equal(children[0].interruption.eligible, false);
  assert.match(JSON.stringify(calls(f.cwd)), /partial checkpoint/);
  assert.equal(
    (await import("node:fs")).readFileSync(f.cwd + "/launches", "utf8"),
    "x",
  );
});
