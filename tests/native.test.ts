import assert from "node:assert/strict";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createConnection } from "node:net";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  architect,
  Architects,
  type ArchitectAdapter,
  type Spec,
} from "../src/modules/architects/index.ts";
import { runWorker } from "../src/control/worker.ts";
import { claude } from "../src/modules/architects/claude/adapter.ts";

function registry(...adapters: ArchitectAdapter[]) {
  const catalog = new Architects(
    adapters.map((adapter) => [
      adapter.id,
      () => ({
        ...adapter,
        readQuota: async () => ({
          state: "unknown",
          windows: [],
          checkedAt: 0,
        }),
      }),
    ]),
  );
  return (spec: Spec) => catalog.open(spec);
}

function spec(prompt = "  request\nverbatim  "): Spec {
  return {
    adapter: "claude",
    prompt,
    session: crypto.randomUUID(),
    commandId: crypto.randomUUID(),
    timeoutMs: 5000,
    resume: false,
  };
}
function temp(t: TestContext) {
  const dir = mkdtempSync("/tmp/aeolus-worker-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir + "/run";
}
function read(path: string) {
  return JSON.parse(readFileSync(path, "utf8"));
}
async function until(check: () => boolean) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await delay(10);
  }
  assert.fail("timeout waiting for " + check);
}
async function append(base: string, commandId: string, prompt: string) {
  const socket = createConnection(base + ".sock");
  const closed = once(socket, "close");
  socket.end(JSON.stringify({ commandId, prompt }) + "\n");
  await closed;
}

test("registry injects a replacement without changing worker or dispatcher", async (t) => {
  const base = temp(t);
  const input = { ...spec(), adapter: "echo" };
  const lookup = registry({
    id: "echo",
    capabilities: { liveAppend: false, resume: false },
    open: () => ({
      bin: process.execPath,
      args: ["-e", "process.stdin.pipe(process.stdout)"],
      cancel: "SIGTERM",
      input: (_, prompt) => JSON.stringify({ result: prompt }),
      read: (line) => ({ type: "reply", outcome: JSON.parse(line) }),
    }),
  });
  assert.throws(() => registry(claude, claude), /Duplicate/);
  assert.throws(() => lookup({ ...input, resume: true }), /resume/);
  await runWorker(base, input, lookup);
  assert.deepEqual(read(base + ".done"), { result: input.prompt });
  assert(!existsSync(base + ".sock"));
  await runWorker(base + "2", input);
  assert.match(read(base + "2.done").error, /Unknown architect adapter/);
  assert.equal(read(base + "2.inputs")[input.commandId], "rejected");
  assert(!existsSync(base + "2.pid"));
});

test("Claude injects current instructions once, preserves native tools, input and session", () => {
  const input = spec();
  for (const resume of [true, false]) {
    const instructions = resume ? "review rules" : "initial assignments";
    const cli = architect({ ...input, instructions, resume, model: "fixture" });
    assert.equal(cli.bin, "claude");
    const option = (name: string) => cli.args[cli.args.indexOf(name) + 1];
    assert.equal(option("--permission-mode"), "bypassPermissions");
    assert.equal(option(resume ? "--resume" : "--session-id"), input.session);
    assert.equal(option("--model"), "fixture");
    assert.equal(option("--input-format"), "stream-json");
    assert.equal(option("--output-format"), "stream-json");
    assert(cli.args.includes("--replay-user-messages"));
    for (const arg of [
      "--tools",
      "--disallowedTools",
      "--bare",
      "--disable-slash-commands",
    ])
      assert(!cli.args.includes(arg));
    assert.equal(option("--setting-sources"), "project,local");
    assert.equal(option("--system-prompt-snapshot"), "off");
    assert(cli.args.includes("--strict-mcp-config"));
    assert.equal(option("--append-system-prompt-file"), "/proc/self/fd/3");
    assert.equal(cli.files?.length, 1);
    const injected = cli.files![0];
    assert(!cli.args.join(" ").includes(instructions));
    assert.equal(injected.split(instructions).length, 2);
    assert.match(injected, /"question"/);
    assert.match(injected, /"delegate"/);
    if (resume) assert(!injected.includes("initial assignments"));
    assert.deepEqual(JSON.parse(cli.input(input.commandId, input.prompt)), {
      type: "user",
      uuid: input.commandId,
      session_id: input.session,
      message: { role: "user", content: input.prompt },
    });
  }
});

test("Claude rejects malformed controls, ignores foreign sessions and deduplicates usage", () => {
  const cli = architect(spec());
  assert.equal(cli.read("malformed event"), undefined);
  function reply(data: object) {
    const event = cli.read(JSON.stringify({ type: "result", ...data }));
    return event?.type === "reply" ? event.outcome : undefined;
  }
  assert.equal(reply({ session_id: "foreign", result: "bad" }), undefined);
  assert.equal(reply({ result: "plain" })?.usage, undefined);
  assert(reply({ result: '{"delegate":"do it"}' })?.error);
  assert(
    reply({
      result:
        '{"question":"pick","delegate":{"category":"code","task":"task"}}',
    })?.error,
  );
  assert.equal(reply({ result: '{"question":"pick"}' })?.question, "pick");
  assert.equal(
    reply({ result: "quota exceeded", is_error: true })?.error,
    "quota exceeded",
  );
  const answer = {
    result: '{"delegate":{"category":"code","task":"task"}}',
    uuid: "a",
    usage: { input_tokens: 6, output_tokens: 7 },
  };
  assert.match(reply(answer)?.error!, /Invalid architect/);
  assert.equal(reply(answer), undefined);
  assert.equal(reply({ result: "null" })?.result, "null");
  assert.equal(reply({ is_error: true, subtype: "failed" })?.error, "failed");
  assert.deepEqual(reply({ result: "ok", usage: { input_tokens: 2 } })?.usage, {
    input_tokens: 8,
    output_tokens: 7,
  });
});

// Synchronize by receipt, never by a race between a sleep and a native result.
const script = String.raw`
const fs=require("node:fs");
const lines=require("node:readline").createInterface({input:process.stdin});
const base=process.argv[1], ids=[];
const emit=data=>console.log(JSON.stringify(data));
const receipt=(index,state)=>emit({type:"command_lifecycle",command_uuid:ids[index],state});
const result=(text,indices)=>emit({type:"result",result:text,user_message_uuids:indices.map(i=>ids[i]),usage:{output_tokens:3}});
const control=JSON.stringify({question:"Which target?"});
let mode;
lines.on("line",line=>{
 const {uuid,message}=JSON.parse(line);
 fs.appendFileSync(base+".log",line+"\n");
 const index=ids.push(uuid)-1;
 if(!index)mode=message.content;
 if(mode==="no-ack"){result(control,[0]);process.exit(0)}
 if(mode==="rejected"){receipt(0,"rejected");return}
 receipt(index,"queued");
 if(!index){
  receipt(index,"started");
  if(mode==="legacy"){
    emit({type:"ignored"});
    emit({type:"command_lifecycle",command_uuid:"other",state:"started"});
    receipt(0,"queued");
    emit({type:"result",result:"ok"});
    receipt(0,"completed");
    return;
  }
  emit({type:"assistant",message:{content:[{type:"tool_use",name:"Read"}],usage:{input_tokens:10,cache_read_input_tokens:12,cache_creation_input_tokens:4}}});
  return;
 }
 if(index===1){
   if(mode==="refuse-B"){
    receipt(1,"rejected");setTimeout(()=>{result("A done",[0]);receipt(0,"completed")},80);return
   }
   if(mode==="merge")return;
   result(mode==="split"?"first":control,[0]);
   receipt(0,"completed");
   if(mode==="lost")process.exit(0);
   return;
 }
 receipt(1,"started");
 receipt(2,"started");
 if(mode==="merge"){
   receipt(1,"completed");
   receipt(2,"completed");
   result("shared",[0,1,2]);
   receipt(0,"completed");
 }else{
   result("second",[1,2]);
   receipt(1,"completed");
   receipt(2,"completed");
 }
});
`;
function start(base: string, input: Spec) {
  return runWorker(
    base,
    input,
    registry({
      ...claude,
      open: (s) => ({
        ...claude.open(s),
        bin: process.execPath,
        args: ["-e", script, base],
      }),
    }),
  );
}

for (const mode of ["merge", "split", "conflict", "lost"]) {
  test(
    "one stream, independent command receipts and " + mode + " results",
    async (t) => {
      const base = temp(t),
        input = spec(mode);
      const worker = start(base, input);
      t.after(() => worker);
      await until(() => existsSync(base + ".progress"));
      assert.equal(read(base + ".progress").text, "Read");
      assert.equal(statSync(base + ".sock").mode & 0o777, 0o600);
      const b = crypto.randomUUID(),
        c = crypto.randomUUID();
      await append(base, b, "appendB");
      if (mode !== "lost") {
        await until(() => {
          const states = read(base + ".inputs");
          return (
            states[b] === "queued" &&
            states[input.commandId] ===
              (mode === "merge" ? "started" : "completed")
          );
        });
        assert(!existsSync(base + ".done"));
        await append(base, b, "duplicate");
        await append(base, c, "appendC");
      }
      await worker;
      const done = read(base + ".done");
      assert.equal(done.context, 26);
      assert(!existsSync(base + ".sock"));
      const receipts = read(base + ".inputs");
      assert.equal(receipts[input.commandId], "completed");
      assert.equal(receipts[b], mode === "lost" ? "unknown" : "completed");
      if (mode !== "lost") assert.equal(receipts[c], "completed");
      const lines = readFileSync(base + ".log", "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.deepEqual(
        lines.map((l) => l.message.content),
        [mode, "appendB", "appendC"].slice(0, mode === "lost" ? 2 : 3),
      );
      assert(lines.every((l) => l.session_id === input.session));
      assert.equal(done.delegate, undefined);
      if (mode === "lost" || mode === "conflict") {
        assert(done.unconfirmed);
        assert.match(done.error, /Check/);
        if (mode === "conflict")
          assert.deepEqual(done.replies.at(-1), {
            commandIds: [b, c],
            text: "second",
          });
      } else {
        assert(!done.error);
        assert.deepEqual(
          done.commandIds,
          mode === "merge" ? [input.commandId, b, c] : [b, c],
        );
        assert.equal(done.result, mode === "merge" ? "shared" : "second");
        assert.equal(done.usage.output_tokens, mode === "merge" ? 3 : 6);
        if (mode === "split")
          assert.deepEqual(done.replies, [
            { commandIds: [input.commandId], text: "first" },
          ]);
      }
    },
  );
}
test("pipe write and even a result cannot replace a completed receipt", async (t) => {
  const base = temp(t),
    input = spec("no-ack");
  await start(base, input);
  assert.equal(read(base + ".inputs")[input.commandId], "unknown");
  const done = read(base + ".done");
  assert(done.unconfirmed && !done.delegate);
});
test("CLI rejection is visible and never retried", async (t) => {
  const base = temp(t),
    input = spec("rejected");
  await start(base, input);
  assert.equal(read(base + ".inputs")[input.commandId], "rejected");
  assert.match(read(base + ".done").error, /rejected/);
});
test("only started commands participate in a marker-free result", async (t) => {
  const base = temp(t),
    input = spec("legacy");
  await start(base, input);
  assert.equal(read(base + ".inputs")[input.commandId], "completed");
  assert.deepEqual(read(base + ".done"), {
    result: "ok",
    commandIds: [input.commandId],
  });
});
test("failed executor exit cannot be mistaken for completion", async (t) => {
  const base = temp(t);
  await runWorker(base, {
    ...spec(),
    executor: {
      command: process.execPath,
      args: ["-e", "console.error('failure');process.exit(1)"],
    },
  });
  assert.match(read(base + ".done").error, /failure/);
});
test("unavailable executable is rejected before a native input can be written", async (t) => {
  const base = temp(t);
  const input = spec();
  await runWorker(
    base,
    input,
    registry({
      ...claude,
      open: (s) => ({ ...claude.open(s), bin: base + ".missing" }),
    }),
  );
  assert.equal(read(base + ".inputs")[input.commandId], "rejected");
  assert.match(read(base + ".done").error, /ENOENT/);
  assert(!existsSync(base + ".sock"));
});
test("a cancelled attempt never launches a writer", async (t) => {
  const base = temp(t);
  writeFileSync(base + ".cancel", "");
  await start(base, spec("cancelled"));
  assert(!existsSync(base + ".pid"));
  assert(!existsSync(base + ".log"));
  assert.match(read(base + ".done").error, /cancelled/);
});
test("foreground executor receives only its task, never interprets controls", async (t) => {
  const base = temp(t);
  const input = spec('{"delegate":{"category":"code","task":"task"}}');
  await runWorker(base, {
    ...input,
    executor: {
      command: process.execPath,
      args: ["-e", "process.stdin.pipe(process.stdout)"],
    },
  });
  assert.deepEqual(read(base + ".done"), { result: input.prompt });
  assert(!existsSync(base + ".inputs"));
});
test("only an explicit limit stops an executor by elapsed time", async (t) => {
  const base = temp(t);
  // Busy for longer than the explicit limit below, then reports.
  const executor = {
    command: process.execPath,
    args: [
      "-e",
      "process.stdin.resume();process.stdin.on('end',()=>setTimeout(()=>console.log('finished'),1500))",
    ],
  };
  const { timeoutMs: _, ...unlimited } = spec("task");
  await runWorker(base, { ...unlimited, executor });
  assert.deepEqual(read(base + ".done"), { result: "finished" });
  await runWorker(base + "2", { ...spec("task"), executor, timeoutMs: 500 });
  const stopped = read(base + "2.done");
  assert.equal(stopped.issue, "timeout");
  assert.equal(stopped.error, "timeout");
});
test("cancellation closes the stream and stops the CLI, timeout preserves uncertainty", async (t) => {
  const base = temp(t),
    input = spec("block");
  const worker = start(base, input);
  await until(() => existsSync(base + ".progress"));
  const { pid } = read(base + ".pid");
  const invalid = createConnection(base + ".sock");
  const closed = once(invalid, "close");
  invalid.end("{\n");
  await closed;
  writeFileSync(base + ".cancel", "");
  await worker;
  assert.equal(read(base + ".done").error, "cancelled");
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  await start(base + "2", { ...input, timeoutMs: 200 });
  const timed = read(base + "2.done");
  assert.equal(timed.error, "timeout");
  assert(timed.unconfirmed);
  assert.equal(timed.issue, "timeout");
});

test("rejecting B leaves A running to completion", async (t) => {
  const base = temp(t),
    input = spec("refuse-B");
  const worker = start(base, input);
  await until(() => existsSync(base + ".progress"));
  const second = crypto.randomUUID();
  await append(base, second, "B");
  await worker;
  const states = read(base + ".inputs");
  assert.equal(states[second], "rejected");
  assert.equal(states[input.commandId], "completed");
  assert.equal(read(base + ".done").result, "A done");
});

test("arbitrary JSON remains a reply and a closed CLI pipe never reports success", async (t) => {
  const cmd = architect(spec());
  assert.deepEqual(
    cmd.read(JSON.stringify({ type: "result", result: '{"value":2}' })),
    {
      type: "reply",
      commandIds: undefined,
      outcome: { result: '{"value":2}', context: undefined, usage: undefined },
    },
  );
  const dir = temp(t);
  const request = spec("x".repeat(1500000));
  await runWorker(dir, request, () => ({
    ...cmd,
    bin: process.execPath,
    args: ["-e", "process.stdin.destroy();process.exit(1)"],
  }));
  assert(read(dir + ".done").error);
});

test("an occupied append socket stops the new worker without stealing the listener", async (t) => {
  const { createServer } = await import("node:net");
  const base = temp(t),
    server = createServer();
  server.listen(base + ".sock");
  await once(server, "listening");
  try {
    await start(base, spec("block"));
    assert.match(read(base + ".done").error, /Cannot listen/);
    assert(server.listening);
  } finally {
    server.close();
  }
});
test("an abandoned partial frame times out without becoming an input", async (t) => {
  const base = temp(t),
    input = spec("block");
  const worker = start(base, input);
  try {
    await until(() => existsSync(base + ".progress"));
    const peer = createConnection(base + ".sock");
    const closed = once(peer, "close");
    peer.write('{"commandId":"partial"');
    await closed;
    assert.deepEqual(Object.keys(read(base + ".inputs")), [input.commandId]);
  } finally {
    writeFileSync(base + ".cancel", "");
    await worker;
  }
});
test("an uncooperative foreground command is killed after the grace period", async (t) => {
  const base = temp(t);
  const worker = runWorker(base, {
    ...spec(),
    executor: {
      command: process.execPath,
      args: [
        "-e",
        `process.on("SIGTERM",()=>{});require("fs").writeFileSync(process.argv[1],"ready");setInterval(()=>{},200)`,
        base + ".ready",
      ],
    },
  });
  await until(() => existsSync(base + ".ready"));
  const { pid } = read(base + ".pid");
  writeFileSync(base + ".cancel", "");
  await worker;
  assert.equal(read(base + ".done").error, "cancelled");
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});
test("native helpers can drain after normal client exit without delegation", async (t) => {
  const base = temp(t);
  const kill = process.kill.bind(process);
  let probes = 0;
  t.mock.method(
    process,
    "kill",
    (pid: number, signal: number | NodeJS.Signals) => {
      if (pid === -read(base + ".pid").pid && signal === 0 && ++probes === 1)
        return true;
      return kill(pid, signal);
    },
  );
  await runWorker(base, spec(), () => ({
    live: false,
    bin: process.execPath,
    args: ["-e", 'console.log("report")'],
    cancel: "SIGTERM",
    input: () => "",
    read: (line) => ({ type: "reply", outcome: { result: line } }),
  }));
  assert(probes >= 2);
  assert.deepEqual(read(base + ".done"), { result: "report" });
});

test("a process group still visible at cancellation remains unconfirmed", async (t) => {
  const base = temp(t),
    worker = start(base, spec("block"));
  await until(() => existsSync(base + ".progress"));
  const { pid } = read(base + ".pid");
  const kill = process.kill.bind(process);
  let escalated = false;
  t.mock.method(
    process,
    "kill",
    (target: number, sig: NodeJS.Signals | number) => {
      if (target === -pid && sig === 0) return true;
      if (target === -pid && sig === "SIGKILL") {
        escalated = true;
        throw Error("signal refused");
      }
      return kill(target, sig);
    },
  );
  writeFileSync(base + ".cancel", "");
  await worker;
  assert(escalated);
  const result = read(base + ".done");
  assert(result.unconfirmed);
  assert.equal(result.issue, "process_alive");
  assert.match(result.error, /Child processes/);
  assert.throws(() => kill(pid, 0), { code: "ESRCH" });
});

test("a broken peer cannot take down the worker append socket", async (t) => {
  const { Server } = await import("node:net");
  const listen = Server.prototype.listen;
  const base = temp(t);
  t.mock.method(
    Server.prototype,
    "listen",
    function (this: InstanceType<typeof Server>, ...args: unknown[]) {
      this.once("connection", (peer) =>
        peer.emit("error", new Error("connection reset")),
      );
      return Reflect.apply(listen, this, args);
    },
  );
  const worker = start(base, spec("refuse-B"));
  try {
    await until(() => existsSync(base + ".progress"));
    const bad = createConnection(base + ".sock");
    await once(bad, "close");
    await append(base, crypto.randomUUID(), "append");
    await worker;
    assert.equal(read(base + ".done").result, "A done");
  } finally {
    writeFileSync(base + ".cancel", "");
    await worker;
  }
});

test("stream executor progress before a long line ends and retain just the tail", async (t) => {
  const base = temp(t);
  const worker = runWorker(base, {
    ...spec(),
    executor: {
      command: process.execPath,
      args: [
        "-e",
        `
    process.stdout.write("x".repeat(250000));
    setTimeout(()=>process.stdout.write("end"),500);`,
      ],
    },
  });
  await until(() => existsSync(base + ".progress"));
  assert(!existsSync(base + ".done"));
  assert.equal(read(base + ".progress").text, "Receiving executor output");
  await worker;
  assert.equal(read(base + ".done").result, "x".repeat(63997) + "end");
});

function rpc(resume = true, effort?: string) {
  const s = {
    ...spec(),
    adapter: "codex",
    effort,
    resume,
    previousUsage: { input_tokens: 10, output_tokens: 20 },
  };
  const cli = architect(s);
  const sent: any[] = [],
    events: any[] = [];
  cli.bind!(
    (line) =>
      sent.push(
        ...line
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l)),
      ),
    (e) => events.push(e),
  );
  const feed = (event: unknown) => cli.read(JSON.stringify(event));
  const start = (consumed = true) => {
    assert.equal(
      JSON.parse(cli.input(s.commandId, s.prompt)).method,
      "initialize",
    );
    feed({ id: "init", result: {} });
    assert.equal(sent.at(-1).method, resume ? "thread/resume" : "thread/start");
    feed({ id: "thread", result: { thread: { id: s.session } } });
    assert.equal(sent.at(-1).params.input[0].text, s.prompt);
    feed({ id: "turn", result: { turn: { id: "active" } } });
    if (consumed)
      notify("item/completed", {
        item: { type: "userMessage", clientId: s.commandId },
      });
  };
  const notify = (method: string, values: any) =>
    feed({
      method,
      params: { threadId: s.session, turnId: "active", ...values },
    });
  const complete = (status = "completed") =>
    notify("turn/completed", { turn: { id: "active", status } });
  return { s, cli, feed, notify, complete, start, sent, events };
}
test("architect effort applies on launch and resume, leaving prompts and steering unchanged", () => {
  for (const resume of [false, true]) {
    const input = { ...spec(), resume };
    const previous = architect(input);
    assert(!previous.args.includes("--effort"));
    const current = architect({ ...input, effort: "high" });
    assert.equal(current.args.filter((v) => v === "--effort").length, 1);
    assert.equal(current.args[current.args.indexOf("--effort") + 1], "high");
    assert.deepEqual(current.files, previous.files);
    assert.throws(() => architect({ ...input, effort: "invalid" }), /effort/);

    for (const level of [undefined, "xhigh"]) {
      const { cli, start, sent } = rpc(resume, level);
      start();
      assert(
        !("effort" in sent.find((m) => m.method.startsWith("thread/")).params),
      );
      assert.equal(sent.at(-1).method, "turn/start");
      assert.equal(sent.at(-1).params.effort, level);
      assert(!("effort" in JSON.parse(cli.input("more", "extra")).params));
    }
  }
});
test("Codex scopes steering, final answers and usage to one native turn", () => {
  const { s, cli, start, feed, notify, complete, sent, events } = rpc();
  assert.throws(() => architect({ ...s, session: "--last" }), /thread ID/);
  assert.equal(cli.input("early", "early"), "");
  start();
  cli.read("bad");
  feed(null);
  feed({ id: 55, method: "unsupported" });
  assert.equal(sent.at(-1).error.code, -32601);
  const steer = JSON.parse(cli.input("second", "follow"));
  assert.equal(steer.params.expectedTurnId, "active");
  assert.equal(steer.method, "turn/steer");
  feed({ id: "second", result: { turnId: "active" } });
  notify("item/completed", {
    item: { type: "userMessage", clientId: "second" },
  });
  cli.input("third", "late");
  feed({ id: "third", error: {} });
  assert.equal(
    notify("item/started", { item: { type: "commandExecution" } })?.type,
    "progress",
  );
  notify("thread/tokenUsage/updated", {
    tokenUsage: {
      total: { inputTokens: 57010, outputTokens: 8, cachedInputTokens: -1 },
      last: { totalTokens: 29004 },
    },
  });
  notify("item/completed", {
    item: {
      type: "agentMessage",
      phase: "final_answer",
      text: '{"question":"Proceed?"}',
    },
  });
  notify("item/completed", {
    turnId: "old",
    item: { type: "agentMessage", text: "wrong" },
  });
  notify("item/completed", { threadId: "other" });
  notify("item/completed", {
    item: { type: "agentMessage", phase: "commentary", text: "wrong" },
  });
  const reply = complete();
  assert(reply?.type === "reply");
  assert.equal(reply.outcome.question, "Proceed?");
  assert.deepEqual(reply.outcome.usage, {
    input_tokens: 57000,
    output_tokens: 8,
  });
  assert.equal(reply.outcome.context, 29004);
  assert.deepEqual(reply.commandIds, [s.commandId, "second"]);
  assert.deepEqual(
    events.filter((e) => e.type === "receipt").map((e) => e.state),
    ["rejected", "started", "started", "rejected", "completed", "completed"],
  );
  assert.equal(complete(), undefined);
});
test("Codex rejects startup errors and marks ambiguous steering for review", () => {
  for (const event of [
    { id: "init", error: {} },
    { id: "thread", result: {} },
    { id: "thread", result: { thread: { id: crypto.randomUUID() } } },
    { id: "turn", result: {} },
  ]) {
    const { s, feed } = rpc();
    if (event.id !== "init") feed({ id: "init", result: {} });
    if (event.id === "turn")
      feed({ id: "thread", result: { thread: { id: s.session } } });
    const reply = feed(event);
    assert(reply?.type === "reply" && reply.outcome.error);
  }
  for (const mode of [
    "pending",
    "unconsumed",
    "mismatch",
    "commentary",
    "failed",
  ]) {
    const { cli, start, feed, notify, complete } = rpc(false);
    start();
    notify("thread/tokenUsage/updated", {});
    notify("item/completed", {
      item: {
        type: "agentMessage",
        text: "work",
        phase: mode === "commentary" ? "commentary" : undefined,
      },
    });
    if (mode === "failed") {
      const r = complete("failed");
      assert(r?.type === "reply" && r.outcome.error);
      continue;
    }
    if (mode !== "commentary") cli.input("b", "more");
    if (mode === "unconsumed") feed({ id: "b", result: { turnId: "active" } });
    const reply =
      mode === "mismatch"
        ? feed({ id: "b", result: { turnId: "wrong" } })
        : complete();
    assert(reply?.type === "reply" && reply.outcome.unconfirmed);
    assert(!reply.commandIds?.includes("b"));
  }
});
test("Codex cannot confirm a handoff from a turn ID or an unrelated user item", () => {
  const { start, notify, complete, events } = rpc();
  start(false);
  notify("item/completed", {
    item: { type: "userMessage", clientId: "someone-else" },
  });
  notify("item/completed", {
    item: { type: "agentMessage", text: "Finished" },
  });
  const result = complete();
  assert(result?.type === "reply" && result.outcome.unconfirmed);
  assert.deepEqual(result.commandIds, []);
  assert.equal(events.at(-1).state, "unknown");
});
test("Codex reports the native failure after a partial usage update", () => {
  const { start, notify } = rpc();
  start();
  notify("thread/tokenUsage/updated", {
    tokenUsage: { total: { cachedInputTokens: 2 } },
  });
  const reply = notify("turn/completed", {
    turn: { id: "active", status: "failed", error: { message: "offline" } },
  });
  assert(reply?.type === "reply" && reply.outcome.error === "offline");
});

test("a consumed steer invalidates a previous final delegation even before the steer reply", () => {
  for (const final of [true, false]) {
    const { start, cli, notify, feed, complete } = rpc();
    start();
    const answer = (text: string) =>
      notify("item/completed", {
        item: { type: "agentMessage", phase: "final_answer", text },
      });
    answer('{"delegate":{"category":"code","task":"edit"}}');
    cli.input("b", "stop delegation");
    notify("item/completed", { item: { type: "userMessage", clientId: "b" } });
    feed({ id: "b", result: { turnId: "active" } });
    if (final) answer("stopped");
    const reply = complete();
    assert(reply?.type === "reply");
    assert.equal(reply.outcome.delegate, undefined);
    assert.equal(!!reply.outcome.unconfirmed, !final);
  }
});

test("a silent architect exit cannot establish delivery or a quota failure", async (t) => {
  const base = temp(t);
  const input = spec();
  await runWorker(base, input, () => ({
    ...architect(input),
    live: false,
    bin: process.execPath,
    args: ["-e", "process.stdin.resume()"],
  }));
  const failed = read(base + ".done");
  assert.equal(failed.error, "Missing run result");
  assert.equal(failed.unconfirmed, true);
  assert.equal(failed.exhausted, undefined);
  assert(!existsSync(base + ".quota"));
});

test("the optional architect summary never replaces or executes the visible report", async () => {
  const { decode } = await import("../src/modules/architects/protocol.ts");
  const report = '{"delegate":{"category":"code","task":"example only"}}';
  const parse = (summary: unknown) =>
    decode(JSON.stringify({ report, summary }));
  assert.deepEqual(parse("  complete  "), {
    result: report,
    summary: "complete",
  });
  assert.deepEqual(parse("a".repeat(321)), { result: report });
  assert.deepEqual(parse(" "), { result: report });
  assert.deepEqual(parse("🦀".repeat(320)), {
    result: report,
    summary: "🦀".repeat(320),
  });
  for (const invalid of [
    { report, summary: 1 },
    { report: "", summary: "done" },
    { report, summary: "done", example: true },
  ]) {
    const result = JSON.stringify(invalid);
    assert.deepEqual(decode(result), { result });
  }
});
