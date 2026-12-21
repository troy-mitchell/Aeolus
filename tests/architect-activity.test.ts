import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { commandSummary } from "../src/contracts/command-summary.ts";
import {
  activityLabel,
  emptyActivity,
  summary,
  parseActivity,
} from "../src/contracts/activity.ts";
import { architect, type Update } from "../src/modules/architects/index.ts";
import { activityView, apply } from "../src/modules/supervision/activity.ts";
import { setup } from "./fixture.ts";

test("shell summaries retain only known words on the first line", () => {
  const cases: [unknown, string | undefined][] = [
    ["git status", "git status"],
    ["git fetch https://user:pass@private.example/secret.git", "git fetch …"],
    ["/usr/bin/zsh -lc 'git fetch --all'", "git fetch …"],
    ['bash -c "cargo test --lib"', "cargo test …"],
    ["ssh hidden.example -p 22 git fetch", "ssh …"],
    ["npm run secret-task", "npm run …"],
    ["git fetch\ncat private", "git fetch …"],
    ["git fetch " + "X".repeat(10000), "git fetch …"],
    ["curl -H 'Authorization: Bearer XX' https://private", "curl …"],
    ["git --config token=abc fetch", "git …"],
    ["git fetch; echo other", "git …"],
    ["git \u001b[32mfetch", undefined],
    ["/private/bin/custom --key=example", undefined],
    ["echo 'secret message'", undefined],
    [{ command: "git fetch" }, undefined],
    ["__proto__ constructor", undefined],
  ];
  for (const [command, expected] of cases) {
    const label = commandSummary(command);
    assert.equal(label, expected);
    if (label) {
      assert(label.length <= 120);
      assert.equal(activityLabel("bash", label), label);
    }
  }
  for (const invalid of [
    "git fetch private",
    "git fetch \u001b",
    "secret",
    "git fetch …\nnext",
    "__proto__",
  ])
    assert.equal(activityLabel("bash", invalid), "Running command");
  assert.equal(activityLabel("edit", "git fetch …"), "Editing file");
});

test("Codex activity follows the correct turn and pairs concurrent commands by operation", () => {
  const session = crypto.randomUUID();
  const cli = architect({
    adapter: "codex",
    session,
    resume: false,
    commandId: "first",
    prompt: "probe",
  });
  const events: Update[] = [];
  cli.bind!(
    () => {},
    (event) => events.push(event),
  );
  const feed = (e: object) => cli.read(JSON.stringify(e));
  feed({ id: "init", result: {} });
  feed({ id: "thread", result: { thread: { id: session } } });
  feed({ id: "turn", result: { turn: { id: "work" } } });
  function item(
    id: string,
    details: object,
    started = true,
    threadId: string = session,
    turnId = "work",
  ) {
    return feed({
      method: started ? "item/started" : "item/completed",
      params: {
        threadId,
        turnId,
        item: { id, type: "commandExecution", ...details },
      },
    });
  }
  item("foreign", { command: "ssh hidden" }, true, "unrelated");
  item("late", { command: "ssh hidden" }, true, session, "prior");
  item("private-id", {
    command: "/usr/bin/bash -lc 'git fetch https://example.org/token'",
  });
  item("private-id", { command: "git pull" });
  item("second", { command: "curl -u user:private" });
  item(
    "private-id",
    { exitCode: 1, aggregatedOutput: "private result" },
    false,
  );
  item("second", { status: "completed", exitCode: 0 }, false);
  item("missing", { type: "fileChange" });
  item("missing", { type: "fileChange" }, false);
  assert.deepEqual(item("extension", { type: "private-extension" }), {
    type: "progress",
    text: "Tool",
  });
  const steps = events.filter((e) => e.type === "activity").map((e) => e.event);
  assert.deepEqual(
    steps.map((s) => s.kind),
    [
      "tool.started",
      "tool.started",
      "tool.ended",
      "tool.ended",
      "tool.started",
      "tool.unconfirmed",
    ],
  );
  assert.doesNotMatch(
    JSON.stringify(steps),
    /private|token|hidden|example|git pull/,
  );
  const state = emptyActivity();
  for (const [index, step] of steps.entries()) {
    const record = parseActivity(
      JSON.stringify({ v: 1, seq: index + 1, at: 100 + index, ...step }),
    );
    assert(record);
    apply(state, record, 100, 200);
    if (index === 2)
      assert.deepEqual(summary(state).current, {
        at: 101,
        tool: "bash",
        label: "curl …",
      });
  }
  assert.equal(state.failed, 1);
  assert.equal(state.completed, 1);
  assert(state.gap);
  assert.equal(summary(state).current, undefined);
  assert.equal(state.tail[2].label, "git fetch …");
  assert.equal(state.tail[2].startedSeq, 1);
  assert.equal(state.tail[3].startedSeq, 2);
  assert.doesNotMatch(JSON.stringify(state.tail), /private-id|second/);
  cli.dispose?.();
});

test("Claude ignores foreign and nested calls and hides custom tool names", () => {
  const session = crypto.randomUUID();
  const cli = architect({
    adapter: "claude",
    session,
    resume: false,
    commandId: "first",
    prompt: "probe",
  });
  try {
    const events: Update[] = [];
    cli.bind!(
      () => {},
      (e) => events.push(e),
    );
    const step = (scope: object) =>
      cli.read(
        JSON.stringify({
          type: "assistant",
          ...scope,
          message: {
            content: [
              {
                type: "tool_use",
                id: "op",
                name: "mcp__private__secret",
                input: { command: "git status" },
              },
            ],
          },
        }),
      );
    step({ parent_tool_use_id: "other" });
    step({ session_id: "other" });
    assert.equal(events.length, 0);
    assert.deepEqual(step({ session_id: session }), {
      type: "progress",
      text: "Tool",
    });
    const activity = events.find((e) => e.type === "activity");
    assert(activity && activity.event.tool === "tool" && !activity.event.label);
    assert.doesNotMatch(JSON.stringify(events), /private|secret|git status/);
  } finally {
    cli.dispose?.();
  }
});

const fixture = String.raw`#!/usr/bin/env node
const fs=require("node:fs");
const send=e=>console.log(JSON.stringify(e));
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {uuid,message}=JSON.parse(line);
 const state=state=>send({type:"command_lifecycle",command_uuid:uuid,state});
 state("started");
 send({type:"assistant",message:{content:[{type:"tool_use",name:"Bash",id:"op",input:{command:"git fetch https://private.example/repo?token=hidden"}}]}});
 const limit=setTimeout(()=>process.exit(2),20000);
 const barrier=setInterval(()=>{
   if(!fs.existsSync("release"))return;
   clearInterval(barrier);
   clearTimeout(limit);
   if(message.content!=="missing")send({type:"user",message:{content:[{type:"tool_result",tool_use_id:"op",content:"secret output"}]}});
   send({type:"result",uuid,result:"Done",user_message_uuids:[uuid]});
   state("completed");
 },20);
});
`;

for (const missing of [false, true])
  test(
    "architect activity survives a restart " +
      (missing ? "without an end" : "and settles once"),
    async (t) => {
      const f = await setup({
        modules: { mainstage: { enabled: false }, quota: { enabled: false } },
      });
      t.after(f.close);
      writeFileSync(f.dir + "/claude", fixture);
      const { runId } = await f.follow(missing ? "missing" : "finish");
      const snapshot = await f.until((s) => s.runs[0]?.activity?.current);
      const run = snapshot.runs[0];
      const path = "runs/" + runId + "/activity";
      const initial = await f.api(path);
      assert.equal(initial.tail.length, 1);
      assert.equal(initial.tail[0].label, "git fetch …");
      assert.equal(initial.tail[0].at, run.activity.current.at);
      assert.equal(run.architect, "claude");
      assert(!("tail" in run.activity));
      const file = f.dir + "/state/workers/" + run.attempt;
      assert.equal(statSync(file + ".activity").mode & 0o777, 0o600);
      assert.doesNotMatch(
        JSON.stringify([snapshot, initial]) +
          readFileSync(file + ".activity", "utf8"),
        /private.example|token=hidden|secret output/,
      );
      assert.doesNotMatch(
        readFileSync(file + ".work", "utf8"),
        /git fetch|private.example/,
      );
      await f.restart();
      assert.deepEqual(await f.api(path), initial);
      writeFileSync(f.cwd + "/release", "");
      const complete = await f.until((s) => s.runs[0].status === "completed");
      const view = await f.api(path);
      assert.equal(
        complete.entries.find((e: any) => e.text === "Done").architect,
        "claude",
      );
      assert.equal(view.summary.current, undefined);
      assert.equal(view.summary.completed, missing ? 0 : 1);
      assert.equal(!!view.summary.gap, missing);
      assert.equal(view.tail.length, missing ? 1 : 2);
      assert.doesNotMatch(
        JSON.stringify([view, complete]),
        /private.example|token=hidden|secret output/,
      );
      await f.restart();
      assert.deepEqual(await f.api(path), view);
    },
  );

test("architect details never reveal another attempt or a native session ID", () => {
  let owner: string | undefined = "another";
  let detached = false;
  const db = {
    run: () => ({ id: "run", attempt: "current", subject: "s" }),
    subject: () => ({ detached }),
    get: () => ({
      run: owner,
      activity: { ...emptyActivity(), session: "private" },
    }),
  } as unknown as Parameters<typeof activityView>[0];
  assert.equal(activityView(db, "run"), undefined);
  owner = undefined;
  assert.equal(activityView(db, "run"), undefined);
  owner = "run";
  const view = activityView(db, "run")!;
  assert.equal(view.session, undefined);
  assert.deepEqual(view.tail, []);
  detached = true;
  assert.equal(activityView(db, "run"), undefined);
});
