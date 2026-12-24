import assert from "node:assert/strict";
import { after, test } from "node:test";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import type { Spec, Update } from "../src/contracts/architect.ts";
import { launchGuidance } from "../src/modules/delegation/setting.ts";
import { setup, calls } from "./fixture.ts";

const root = mkdtempSync("/tmp/aeolus-acp-");
process.env.HOME = process.env.AEOLUS_HOME = root;
after(() => rmSync(root, { recursive: true, force: true }));
const { architect } = await import("../src/modules/architects/index.ts");
const sessionId = crypto.randomUUID();
const model = "gemini-4-hydrogen-low";
const init = {
  protocolVersion: 1,
  agentCapabilities: {
    sessionCapabilities: { resume: {} },
    _meta: { antigravity: { systemPrompt: { append: true } } },
  },
};
const opened = {
  sessionId,
  models: { availableModels: [{ modelId: model }] },
  configOptions: [{ id: "model", options: [{ value: "gemini-4-hydrogen" }] }],
};
const end = { stopReason: "end_turn" };
function client(extra: Partial<Spec> = {}) {
  const spec = {
    adapter: "agy",
    session: sessionId,
    resume: false,
    commandId: "first",
    prompt: "  private\ntext  ",
    ...extra,
  };
  const cli = architect(spec);
  const sent: any[] = [];
  const events: Update[] = [];
  cli.bind!(
    (line) => sent.push(JSON.parse(line)),
    (e) => events.push(e),
  );
  sent.push(JSON.parse(cli.input(spec.commandId, spec.prompt)));
  function read(frame: object, defer = false) {
    const update = cli.read(JSON.stringify({ jsonrpc: "2.0", ...frame }));
    const e = update?.type === "drain" && !defer ? update.finish() : update;
    if (e) events.push(e);
    return e;
  }
  const result = (result: object, id = sent.at(-1).id) => read({ id, result });
  const update = (update: object, session: string = sessionId) =>
    read({ method: "session/update", params: { sessionId: session, update } });
  const chunk = (text: string, session = sessionId) =>
    update(
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
      session,
    );
  const receipts = () =>
    events.filter((e) => e.type === "receipt").map((e) => [e.id, e.state]);
  return { spec, cli, sent, events, read, result, update, chunk, receipts };
}
test("Agy configures a private ACP session, selects the model and accepts only its final answer", () => {
  const mcp = join(root, "mcp.json");
  writeFileSync(
    mcp,
    JSON.stringify({
      mcpServers: {
        local: { command: "example", env: { SECRET: "sensitive" } },
      },
    }),
  );
  const c = client({
    model,
    work: {
      root,
      cwd: root,
      skills: join(root, "skills"),
      mcp,
      instructions: "Private preference",
    },
    tool: {
      file: join(root, "delegate"),
      jobId: "task",
      categories: ["test"],
      waitAttempt: "worker",
      workspace: { subject: "s", others: 3 },
    },
  });
  const { sent, events, cli, result, read, chunk, update } = c;
  assert.equal(cli.bin, "agy");
  assert.equal(cli.args[0], "acp");
  assert(cli.args.includes("--include-default-customizations=false"));
  assert(cli.args.includes("--dangerously-skip-permissions"));
  assert.doesNotMatch(
    cli.args.join(" "),
    /private|sensitive|preference|delegate/i,
  );
  assert.equal(sent[0].method, "initialize");
  assert.equal(sent[0].params.protocolVersion, 1);
  assert(!cli.input("premature", "do not send"));
  assert.deepEqual(c.receipts(), [["premature", "rejected"]]);
  result(init);
  const request = sent[1];
  assert.equal(request.method, "session/new");
  assert.equal(request.params.cwd, process.cwd());
  assert.equal(request.params.sessionId, undefined);
  const { mcpServers, _meta } = request.params;
  assert.deepEqual(
    mcpServers.find((v: any) => v.name === "local"),
    {
      name: "local",
      command: "example",
      args: [],
      env: [{ name: "SECRET", value: "sensitive" }],
    },
  );
  assert(mcpServers.some((v: any) => v.name === "aeolus"));
  assert.match(_meta.antigravity.systemPrompt.append, /Private preference/);
  assert.match(_meta.antigravity.systemPrompt.append, /skills/);
  assert.match(_meta.antigravity.systemPrompt.append, /report_wait/);
  assert.match(_meta.antigravity.systemPrompt.append, /this turn only\): 3/);
  result(opened);
  assert.equal(sent[2].method, "session/set_model");
  assert.deepEqual(sent[2].params, { sessionId, modelId: model });
  assert.equal(sent.length, 3);
  result({});
  const prompt = sent[3];
  assert.equal(prompt.method, "session/prompt");
  assert.deepEqual(prompt.params, {
    sessionId,
    prompt: [{ type: "text", text: c.spec.prompt }],
  });
  assert(events.some((e) => e.type === "session" && e.id === sessionId));
  assert.equal(cli.read("bad frame"), undefined);
  read({ id: 41, method: "session/request_permission", params: { sessionId } });
  assert.equal(sent.at(-1).result.outcome.outcome, "cancelled");
  read({ id: 43, method: "fs/read_text_file" });
  assert.equal(sent.at(-1).error.code, -32601);
  chunk("sensitive", crypto.randomUUID());
  update({
    sessionUpdate: "agent_thought_chunk",
    content: { type: "text", text: "sensitive" },
  });
  update({
    sessionUpdate: "plan",
    entries: [{ content: "Check state" }, { text: "sensitive" }],
  });
  assert(
    events.some(
      (e) =>
        e.type === "observation" &&
        e.event.kind === "plan" &&
        e.event.text === "Check state",
    ),
  );
  chunk("Interim");
  update({
    sessionUpdate: "tool_call",
    toolCallId: "op",
    kind: "edit",
    title: "sensitive",
  });
  update({
    sessionUpdate: "tool_call_update",
    toolCallId: "op",
    status: "completed",
    rawOutput: "sensitive",
  });
  update({ sessionUpdate: "usage_update", used: 700, size: 20000 });
  chunk('{"report":"Full answer",');
  chunk('"summary":"Short"}');
  assert.equal(result(end, "another"), undefined);
  assert.deepEqual(c.receipts(), [["premature", "rejected"]]);
  assert.deepEqual(
    result(
      {
        ...end,
        usage: {
          inputTokens: 20,
          outputTokens: 6,
          totalTokens: 26,
          private: "sensitive",
        },
      },
      prompt.id,
    ),
    {
      type: "reply",
      commandIds: ["first"],
      outcome: {
        result: "Full answer",
        summary: "Short",
        nativeSession: sessionId,
        context: 700,
        usage: { input_tokens: 20, output_tokens: 6 },
      },
    },
  );
  assert.equal(result(end, prompt.id), undefined);
  assert.deepEqual(c.receipts().at(-1), ["first", "completed"]);
  assert.deepEqual(
    events
      .filter((e) => e.type === "observation" && e.event.kind === "tool")
      .map((e) => e.type === "observation" && e.event.outcome),
    ["started", "succeeded"],
  );
  assert.deepEqual(
    events
      .filter((e) => e.type === "activity")
      .map((e) => [e.event.kind, e.event.note?.text ?? e.event.tool]),
    [
      ["architect.note", "Interim"],
      ["tool.started", "edit"],
      ["tool.ended", "edit"],
    ],
  );
  assert(!events.some((e) => e.type === "quota"));
  assert(!JSON.stringify(events).includes("sensitive"));
});

test("Agy gets the current multi-job contract on new and resumed ACP sessions without replaying stale scope", () => {
  for (const resume of [false, true]) {
    const tool = {
      categories: ["code"],
      jobId: crypto.randomUUID(),
      file: join(root, "delegate"),
      batch: {},
      waitAttempt: crypto.randomUUID(),
      planning: {
        subject: crypto.randomUUID(),
        limits: { global: 5, project: 4, account: 2 },
        recentSerial: 3,
        enclosing: true,
      },
    };
    const c = client({
      resume,
      tool,
      instructions:
        "# Delegation rules\nGive the executor one bounded task with the goal, scope and evidence.",
    });
    c.result(init);
    const frame = c.sent[1];
    assert.equal(frame.method, resume ? "session/resume" : "session/new");
    assert.equal(frame.params.sessionId, resume ? sessionId : undefined);
    const system = frame.params._meta.antigravity.systemPrompt.append;
    assert.match(system, /One proposal per turn can contain multiple jobs/);
    assert.match(system, /delegate_batch.*serialReason/);
    assert.match(system, /verificationOnly.*inspect_workspace/);
    assert.doesNotMatch(
      system,
      /Give the executor one bounded task|Stage one task, then/,
    );
    const [bridge] = frame.params.mcpServers;
    assert.equal(bridge.name, "aeolus");
    assert.deepEqual(JSON.parse(bridge.args.at(-1)), tool);
    assert(!c.sent.some((m) => m.method === "session/prompt"));
  }
});

test("Agy replaces parallel instructions without turning child events into permissions", () => {
  const policy = "# Delegation rules\nUse the assigned category.";
  for (const resume of [false, true]) {
    for (const setting of [{}, { delegation: "off" }, {}] as const) {
      const mode = launchGuidance(policy, true, setting);
      const native = mode.nativeSubagents;
      const cli = client({
        ...mode,
        resume,
        tool: {
          categories: native ? [] : ["code"],
          jobId: "fixture",
          file: join(root, "delegate"),
        },
      });
      assert.deepEqual(cli.sent[0].params.clientCapabilities, {
        subagents: {},
      });
      cli.result(init);
      const request = cli.sent[1];
      assert.equal(request.method, resume ? "session/resume" : "session/new");
      const text = request.params._meta.antigravity.systemPrompt.append;
      const categories = JSON.parse(
        request.params.mcpServers[0].args.at(-1),
      ).categories;
      assert.equal(text.includes("user requests parallel work"), native);
      assert.equal(text.includes("Do not launch or reactivate"), !native);
      assert.equal(text.includes("delegate_batch"), !native);
      assert.deepEqual(categories, native ? [] : ["code"]);
      assert(!text.includes(cli.spec.prompt));
      cli.cli.dispose?.();
    }
  }
});

test("Agy requires exact resume identity and a successful effort change before sending", () => {
  const c = client({ resume: true, model: "gemini-4-hydrogen", effort: "low" });
  c.result(init);
  assert.equal(c.sent[1].method, "session/resume");
  assert.equal(c.sent[1].params.sessionId, sessionId);
  c.result(opened);
  for (const [id, value] of [
    ["model", "gemini-4-hydrogen"],
    ["thought_level", "low"],
  ]) {
    const req = c.sent.at(-1);
    assert.equal(req.method, "session/set_config_option");
    assert.deepEqual(req.params, { sessionId, configId: id, value });
    c.result({ configOptions: [{ id, currentValue: value }] });
  }
  assert.equal(c.sent.at(-1).method, "session/prompt");
  assert.throws(
    () => client({ resume: true, session: "--latest" }),
    /session/i,
  );
  for (const failure of [
    "protocol",
    "capability",
    "session",
    "model",
    "effort",
    "missing",
    "auth",
    "server",
  ]) {
    const f = client({
      resume: true,
      model: failure === "model" ? "unknown" : undefined,
      effort: "low",
    });
    if (failure === "protocol") f.result({ protocolVersion: 2 });
    else if (failure === "capability")
      f.result({ protocolVersion: 1, agentCapabilities: {} });
    else {
      f.result(init);
      if (failure === "session")
        f.result({ ...opened, sessionId: crypto.randomUUID() });
      else if (failure === "model") f.result(opened);
      else if (failure === "effort") {
        f.result(opened);
        f.result({
          configOptions: [{ id: "thought_level", currentValue: "high" }],
        });
      } else
        f.read({
          id: f.sent.at(-1).id,
          error: {
            code:
              failure === "missing"
                ? -32002
                : failure === "auth"
                  ? -32000
                  : -32603,
            message: "sensitive",
          },
        });
    }
    assert(
      !f.sent.some(
        (r) => r.method === "session/prompt" || r.method === "session/new",
      ),
    );
    assert.deepEqual(f.receipts(), [["first", "rejected"]], failure);
    const reply = f.events.at(-1)!;
    assert(reply.type === "reply" && reply.outcome.error);
    assert.equal(
      reply.outcome.resumeFailure,
      failure === "missing" ? "missing" : undefined,
    );
    assert(!JSON.stringify(f.events).includes("sensitive"));
  }
});

test("Agy correlates steering replies and never executes printed delegation or ambiguous output", () => {
  for (const kind of [
    "accept",
    "refuse",
    "lost",
    "empty",
    "malformed",
    "mismatch",
    "cancel",
  ]) {
    const c = client();
    c.result(init);
    c.result(opened);
    const req = c.sent.at(-1);
    c.chunk('{"delegate":{"task":"stale"}}');
    const steer = JSON.parse(c.cli.input("next", "corrected"));
    assert.notEqual(steer.id, req.id);
    assert.equal(steer.method, "session/prompt");
    assert.equal(steer.params.prompt[0].text, "corrected");
    if (kind === "refuse") {
      c.read({ id: steer.id, error: { code: -32602, message: "sensitive" } });
      assert.deepEqual(c.receipts(), [["next", "rejected"]]);
      const r = c.result(end, req.id);
      assert(r?.type === "reply" && r.outcome.error && !r.outcome.delegate);
      assert.deepEqual(r.commandIds, ["first"]);
      continue;
    }
    assert.equal(c.result(end, req.id), undefined);
    if (kind !== "empty") c.chunk('{"question":"Continue?"}');
    const reply =
      kind === "lost"
        ? c.read({
            id: steer.id,
            error: { code: -32603, message: "sensitive" },
          })
        : c.result(
            kind === "malformed"
              ? {}
              : kind === "mismatch"
                ? { ...end, sessionId: crypto.randomUUID() }
                : kind === "cancel"
                  ? { stopReason: "cancelled" }
                  : end,
            steer.id,
          );
    assert(reply?.type === "reply");
    if (kind === "accept") {
      assert.equal(reply.outcome.question, "Continue?");
      assert.deepEqual(reply.commandIds, ["first", "next"]);
    } else {
      assert(reply.outcome.error);
      assert(!reply.outcome.question && !reply.outcome.delegate);
      assert(!JSON.stringify(reply).includes("sensitive"));
      if (kind !== "cancel") assert(reply.outcome.unconfirmed);
    }
  }
});

async function daemon() {
  const f = await setup({
    architect: {
      adapter: "agy",
      enabled: ["agy"],
      model,
      efforts: { agy: "low" },
    },
  });
  const script = [
    "#!" + process.execPath,
    'const fs=require("node:fs");',
    'if(process.argv[2]!=="acp")process.exit(2);',
    'const log=data=>console.log(JSON.stringify({jsonrpc:"2.0",...data}));',
    "const opened=" + JSON.stringify(opened) + ";",
    "const sessionId=opened.sessionId;",
    'const update=u=>log({method:"session/update",params:{sessionId,update:u}});',
    "let pending;",
    'require("node:readline").createInterface({input:process.stdin}).on("line",l=>{',
    "const {id,method,params:p}=JSON.parse(l);",
    "const result=result=>log({id,result});",
    'fs.appendFileSync("calls",JSON.stringify({method,session:p.sessionId,model:p.modelId,input:p.prompt?.[0].text,effort:p.value})+"\\n");',
    'if(method==="initialize")return result(' + JSON.stringify(init) + ");",
    'if(method==="session/new"||method==="session/resume")return result(opened);',
    'if(method==="session/set_model")return result({});',
    'if(method==="session/set_config_option")return result({configOptions:[{id:p.configId,currentValue:p.value}]});',
    'if(method==="session/cancel"&&pending&&p.sessionId===sessionId){log({id:pending,result:{stopReason:"cancelled"}});pending=null;return}',
    'if(method!=="session/prompt"||p.sessionId!==sessionId)process.exit(3);',
    "const prompt=p.prompt[0].text;",
    'if(prompt==="disconnect"){console.error("sensitive diagnostic");process.exit(4)}',
    'if(prompt==="generation"){update({sessionUpdate:"agent_message_chunk",content:{type:"text",text:"⚠ UNAVAILABLE (code 503): sensitive diagnostic"}});return result({stopReason:"end_turn"})}',
    'if(prompt==="hold"||prompt==="cancel"){pending=id;return update({sessionUpdate:"tool_call",kind:"read",toolCallId:"op"})}',
    'if(pending){update({sessionUpdate:"tool_call_update",toolCallId:"op",status:"completed"});log({id:pending,result:{stopReason:"end_turn"}})}',
    'update({sessionUpdate:"agent_message_chunk",content:{type:"text",text:"ok "+prompt}});',
    'result({stopReason:"end_turn",usage:{inputTokens:10,outputTokens:3}});',
    "});",
  ].join("\n");
  writeFileSync(join(f.dir, "agy"), script, { mode: 0o700 });
  return f;
}

test("an in-band generation failure fails the run without replacing or replaying its session", async (t) => {
  const f = await daemon();
  t.after(f.close);
  const first = await f.follow("generation");
  const done = await f.until((s) => s.runs[0].status === "failed");
  assert.equal(done.runs[0].issue, "generation_failed");
  assert.equal(done.subjects[0].session, sessionId);
  assert.match(done.runs[0].result, /generation failed/);
  assert(!JSON.stringify(done).includes("sensitive diagnostic"));
  await f.restart();
  await f.api("subjects/" + first.subjectId + "/send", { text: "continue" });
  const next = await f.until((s) => s.runs.at(-1).status === "completed");
  assert.equal(next.subjects[0].session, sessionId);
  const prompts = calls(f.cwd)
    .filter((r) => r.input)
    .map((r) => r.input);
  assert.equal(prompts.length, 2);
  assert.equal(prompts[0], "generation");
  assert.match(prompts[1], /"kind":"interruption".*generation failed/);
  assert.match(prompts[1], /Current request:\ncontinue$/);
  assert(!prompts[1].includes("sensitive diagnostic"));
  assert.equal(
    calls(f.cwd).filter((r) => r.method === "session/resume").length,
    1,
  );
});

test("Agy resumes after daemon restart and delivers a steer once on the active turn", async (t) => {
  const f = await daemon();
  t.after(f.close);
  const first = await f.follow("first");
  const path = "subjects/" + first.subjectId + "/send";
  const state = await f.until((v) => v.runs[0].status === "completed");
  assert.equal(state.subjects[0].session, sessionId);
  assert.match(state.subjects[0].profile, /^[0-9a-f]{64}$/);
  assert.equal(state.runs[0].result, "ok first");
  assert.deepEqual(state.runs[0].usage, { input_tokens: 10, output_tokens: 3 });
  await f.restart();
  const next = await f.api(path, { text: "hold" });
  await f.until((v) => v.runs.at(-1).progress === "Agy tool started");
  const appended = await f.api(path, { text: "updated" });
  assert.equal(appended.runId, next.runId);
  const done = await f.until((v) => v.runs.at(-1).status === "completed");
  assert.equal(done.runs.length, 2);
  assert.equal(done.subjects[0].session, sessionId);
  assert.equal(done.runs.at(-1).result, "ok updated");
  assert.deepEqual(
    done.entries.find((e: any) => e.text === "ok updated").commandIds,
    [done.runs.at(-1).attempt, appended.inputId],
  );
  assert.equal(done.inputs[0].status, "completed");
  const frames = calls(f.cwd);
  assert.deepEqual(
    frames.filter((r) => r.model).map((r) => r.model),
    [model, model],
  );
  assert.deepEqual(
    frames.filter((r) => r.effort).map((r) => r.effort),
    ["low", "low"],
  );
  assert.deepEqual(
    frames.filter((r) => r.input).map((r) => r.input),
    ["first", "hold", "updated"],
  );
  assert.deepEqual(
    frames.filter((r) => r.method === "session/resume"),
    [{ method: "session/resume", session: sessionId }],
  );
  assert.equal(frames.filter((r) => r.method === "session/new").length, 1);
});
test("Agy handles streaming cancellation and keeps a disconnect uncertain without leaking stderr", async (t) => {
  const f = await daemon();
  t.after(f.close);
  const run = await f.follow("cancel");
  await f.until((v) => v.runs[0].progress === "Agy tool started");
  await f.api("runs/" + run.runId + "/cancel", {});
  await f.until((v) => v.runs[0].status === "cancelled");
  await f.follow("disconnect");
  const done = await f.until((v) => v.runs.at(-1).status === "uncertain");
  assert(!JSON.stringify(done).includes("sensitive diagnostic"));
  assert.deepEqual(
    calls(f.cwd)
      .filter((r) => r.input)
      .map((r) => r.input),
    ["cancel", "disconnect"],
  );
  await f.restart();
  assert.equal((await f.api()).runs.at(-1).status, "uncertain");
  assert.equal(calls(f.cwd).filter((r) => r.input).length, 2);
});

test("Agy rejects conflicting pins, unconfirmed settings and unsupported work transports before dispatch", () => {
  assert.throws(() => client({ model, effort: "high" }), /effort/i);
  const mcp = join(root, "remote.json");
  writeFileSync(
    mcp,
    JSON.stringify({
      mcpServers: {
        remote: {
          type: "http",
          url: "https://example.invalid/mcp",
          headers: { Authorization: "private" },
        },
      },
    }),
  );
  assert.throws(
    () => client({ work: { root, cwd: root, mcp } }),
    /^Error: Agy requires stdio/,
  );
  const mismatched = client({ model });
  mismatched.result(init);
  mismatched.result(opened);
  mismatched.result({ sessionId: crypto.randomUUID() });
  assert.deepEqual(mismatched.receipts(), [["first", "rejected"]]);
  for (const selected of [model, "gemini-4-hydrogen"]) {
    const c = client({ model: selected });
    c.result(init);
    c.result(opened);
    c.result(selected === model ? { modelId: "other" } : { configOptions: [] });
    assert.deepEqual(c.receipts(), [["first", "rejected"]]);
    assert(!c.sent.some((e) => e.method === "session/prompt"));
  }
  const c = client();
  c.result(init);
  c.cli.dispose!();
  assert.deepEqual(c.receipts(), [["first", "rejected"]]);
  assert.equal(c.events.at(-1)?.type, "reply");
});
test("the last visible Agy message survives tool updates and out-of-order steer receipts", () => {
  const c = client();
  c.result(init);
  c.result(opened);
  const first = c.sent.at(-1);
  const steer = JSON.parse(c.cli.input("next", "new scope"));
  c.result(end, steer.id);
  c.update({
    sessionUpdate: "tool_call",
    toolCallId: "failed",
    status: "pending",
  });
  c.update({
    sessionUpdate: "tool_call_update",
    toolCallId: "failed",
    status: "in_progress",
  });
  c.update({
    sessionUpdate: "tool_call_update",
    toolCallId: "failed",
    status: "failed",
  });
  const message = (messageId: string, text: string) =>
    c.update({
      sessionUpdate: "agent_message_chunk",
      messageId,
      content: { type: "text", text },
    });
  message("a", "Earlier");
  message("b", "Visible");
  message("b", " answer");
  c.update({ sessionUpdate: "usage_update", used: -5, size: 100 });
  c.update({
    sessionUpdate: "agent_message_chunk",
    content: { type: "image", data: "sensitive" },
  });
  const reply = c.result(
    {
      ...end,
      usage: { cachedReadTokens: 3, thoughtTokens: 2, outputTokens: -1 },
    },
    first.id,
  );
  assert(reply?.type === "reply");
  assert.equal(reply.outcome.result, "Visible answer");
  assert.deepEqual(reply.commandIds, ["first", "next"]);
  assert.equal(reply.outcome.context, undefined);
  assert.deepEqual(reply.outcome.usage, {
    cached_input_tokens: 3,
    reasoning_output_tokens: 2,
  });
  assert(!JSON.stringify(c.events).includes("sensitive"));
  assert(
    c.events.some(
      (e) => e.type === "observation" && e.event.outcome === "failed",
    ),
  );
});

test("Carbon High requires an advertised model and confirmed high effort before prompting", () => {
  const carbon = "gemini-4-carbon-high";
  const spec = { model: carbon, effort: "high" };
  assert.throws(() => client({ ...spec, effort: "low" }), /conflicts/);
  for (const reason of [
    "unavailable",
    "mismatch",
    "effort",
    "missing",
    "accepted",
  ]) {
    const c = client(spec);
    c.result(init);
    c.result(
      reason === "unavailable"
        ? opened
        : { sessionId, models: { availableModels: [{ modelId: carbon }] } },
    );
    if (reason !== "unavailable") {
      assert.deepEqual(c.sent.at(-1).params, { sessionId, modelId: carbon });
      c.result({ modelId: reason === "mismatch" ? model : carbon });
      if (reason !== "mismatch") {
        assert.deepEqual(c.sent.at(-1).params, {
          sessionId,
          configId: "thought_level",
          value: "high",
        });
        c.result({
          configOptions:
            reason === "missing"
              ? []
              : [
                  {
                    id: "thought_level",
                    currentValue: reason === "effort" ? "medium" : "high",
                  },
                ],
        });
      }
    }
    assert.equal(
      c.sent.filter((e) => e.method === "session/prompt").length,
      reason === "accepted" ? 1 : 0,
    );
    if (reason !== "accepted")
      assert.deepEqual(c.receipts(), [["first", "rejected"]]);
  }
});

test("ACP displays public interim remarks and current plans but does not publish final or private text", () => {
  const c = client();
  c.result(init);
  c.result(opened);
  assert.deepEqual(c.sent[0].params.clientCapabilities, { subagents: {} });
  c.update({
    sessionUpdate: "agent_thought_chunk",
    content: { type: "text", text: "private thought" },
  });
  c.update({
    sessionUpdate: "plan",
    entries: [
      { status: "pending", content: "private next" },
      { status: "in_progress", content: "Check receipt" },
    ],
  });
  c.chunk("Comparing ");
  c.chunk("the two results");
  c.update({
    sessionUpdate: "tool_call",
    toolCallId: "op",
    kind: "read",
    status: "in_progress",
  });
  c.update({
    sessionUpdate: "tool_call_update",
    toolCallId: "op",
    status: "completed",
  });
  c.chunk("Final only");
  c.update({
    sessionUpdate: "session_message",
    content: { type: "text", text: "private child" },
  });
  const reply = c.result(end);
  assert(reply?.type === "reply" && reply.outcome.result === "Final only");
  assert.deepEqual(
    c.events.flatMap((e) =>
      e.type === "activity" && e.event.note ? [e.event.note] : [],
    ),
    [
      { kind: "plan", text: "Check receipt" },
      { kind: "progress", text: "Comparing the two results" },
    ],
  );
});

function acpChildren() {
  const c = client();
  c.result(init);
  c.result(opened);
  const patch = (sessionId: string, payload: object, source?: string) =>
    c.update(
      { sessionUpdate: "subagent_update", sessionId, ...payload },
      source,
    );
  const state = (state: string, stopReason?: string) => ({
    state: { state, stopReason },
  });
  const tool = (toolCallId: string, kind: string, source = "a") =>
    c.update(
      {
        sessionUpdate: "tool_call",
        toolCallId,
        kind,
        status: "in_progress",
        title: "private operation",
      },
      source,
    );
  const done = (toolCallId: string, source = "a") =>
    c.update(
      { sessionUpdate: "tool_call_update", toolCallId, status: "completed" },
      source,
    );
  const rows = () =>
    c.events.flatMap((e) =>
      e.type === "activity" && e.event.subagent && "slot" in e.event.subagent
        ? [e.event.subagent]
        : [],
    );
  const notes = () =>
    c.events.flatMap((e) =>
      e.type === "activity" && e.event.note ? [e.event.note] : [],
    );
  return { ...c, patch, state, tool, done, rows, notes };
}

test("ACP applies sparse command changes only to their own live tool", () => {
  const c = acpChildren();
  c.patch("a", c.state("running"));
  const update = (fields: object) =>
    c.update(
      { sessionUpdate: "tool_call_update", toolCallId: "process", ...fields },
      "a",
    );
  const input = (command: string) => ({ rawInput: { command } });
  const actions = () => c.notes().map((n) => [n.slot, n.kind, n.text]);
  update({ kind: "execute", ...input("git log private") });
  c.tool("process", "other");
  assert.equal(c.rows().at(-1)?.step, "tool");
  assert.deepEqual(actions(), []);
  update(input("git status private"));
  assert.deepEqual(actions(), []);
  update({ kind: "execute" });
  assert.equal(c.rows().at(-1)?.step, "command");
  update({ kind: "execute", rawInput: null });
  update({ kind: "execute" });
  update({ status: "in_progress", rawOutput: { command: "git log private" } });
  assert.deepEqual(actions(), [[1, "action", "git status …"]]);
  c.tool("foreground", "read");
  update(input("cargo test private"));
  assert.equal(c.rows().at(-1)?.step, "read");
  assert.equal(actions().length, 1);
  c.done("foreground");
  assert.equal(c.rows().at(-1)?.step, "command");
  assert.deepEqual(actions().at(-1), [1, "action", "cargo test …"]);
  update(input("unsupported private"));
  assert.deepEqual(actions().at(-1), [1, "action", ""]);
  update({ status: "failed" });
  update({ kind: "execute", ...input("git log private") });
  c.tool("process", "read");
  assert.equal(c.rows().at(-1)?.step, undefined);
  assert.equal(actions().length, 3);
  assert.doesNotMatch(JSON.stringify(c.events), /private|unsupported|git log/);
});

test("ACP legacy cancellation leaves a stopped row when only a launch receipt exists", () => {
  const c = acpChildren();
  c.update({
    sessionUpdate: "tool_call",
    toolCallId: "start",
    name: "invoke_subagent",
    status: "in_progress",
    rawInput: { Subagents: [{ TypeName: "Worker" }] },
  });
  c.update({
    sessionUpdate: "tool_call_update",
    toolCallId: "start",
    status: "completed",
    rawOutput: {
      subagents: [{ conversationId: "child", status: "cancelled" }],
    },
  });
  assert.equal(c.rows().at(-1)?.status, "stopped");
  assert.equal(c.rows().at(-1)?.slot, 1);
  assert.equal(c.rows().at(-1)?.role, "worker");
});

test("ACP accepts announced nested sessions, rejects cycles and isolates tools, plans and private channels", () => {
  const c = acpChildren();
  c.patch("a", c.state("running"), "foreign");
  c.patch(sessionId, c.state("running"));
  c.tool("x", "read");
  assert.equal(c.rows().length, 0);
  c.patch("a", { title: "Inspect states", description: "private role" });
  assert.equal(c.rows().at(-1)?.status, "unknown");
  c.tool("x", "read");
  assert.equal(c.rows().length, 1);
  c.patch("a", c.state("running"));
  c.patch("b", c.state("running"), "a");
  c.patch("a", c.state("idle", "error"), "b");
  c.patch("b", c.state("idle", "error"));
  c.patch(sessionId, c.state("running"), "a");
  c.tool("x", "read");
  c.tool("x", "edit", "b");
  c.tool("y", "search");
  c.done("x", "b");
  c.done("y");
  assert.equal(c.rows().at(-1)?.step, "read");
  c.update(
    {
      sessionUpdate: "plan",
      entries: [{ content: "Check progress", status: "in_progress" }],
    },
    "b",
  );
  c.patch("a", { title: "Check states" });
  c.patch("a", { title: null });
  c.update({ sessionUpdate: "plan", entries: [] }, "b");
  for (const sessionUpdate of [
    "agent_message_chunk",
    "agent_thought_chunk",
    "session_message",
    "session_message_chunk",
    "session_info_update",
  ])
    c.update(
      {
        sessionUpdate,
        content: { type: "text", text: "private" },
        title: "private",
        senderSessionId: sessionId,
      },
      "a",
    );
  c.update({ sessionUpdate: "usage_update", used: 9999 }, "a");
  c.patch("a", c.state("requires_action"));
  assert.equal(c.rows().at(-1)?.step, "wait");
  c.patch("a", { state: null });
  c.done("x");
  assert.equal(c.rows().at(-1)?.status, "unknown");
  c.patch("a", c.state("running"));
  assert.equal(c.rows().at(-1)?.step, undefined);
  c.patch("a", c.state("idle", "end_turn"));
  c.tool("late", "edit");
  c.patch("b", c.state("idle", "error"), "a");
  assert.deepEqual(
    c
      .rows()
      .slice(-2)
      .map((r) => [r.slot, r.status]),
    [
      [1, "completed"],
      [2, "failed"],
    ],
  );
  assert.equal(
    c.rows().some((r) => r.tokens !== undefined || r.slot > 2),
    false,
  );
  assert.deepEqual(c.notes(), [
    { kind: "title", slot: 1, text: "Inspect states" },
    { kind: "progress", slot: 2, text: "Check progress" },
    { kind: "title", slot: 1, text: "Check states" },
    { kind: "title", slot: 1, text: "" },
    { kind: "progress", slot: 2, text: "" },
  ]);
  assert.doesNotMatch(JSON.stringify(c.events), /private|9999/);
  c.chunk("Parent");
  const reply = c.result(end);
  assert(
    reply?.type === "reply" &&
      reply.outcome.result === "Parent" &&
      reply.outcome.context === undefined,
  );
});

test("ACP and native receipts join by ID across arrival orders, never by title or inferred usage", () => {
  for (const order of ["batch", "announced", "linked"]) {
    const c = acpChildren();
    const start = () =>
      c.update({
        sessionUpdate: "tool_call",
        toolCallId: "batch",
        name: "invoke_subagent",
        rawInput: { Subagents: [{ TypeName: "self" }, { TypeName: "self" }] },
      });
    const link = () =>
      c.update({
        sessionUpdate: "tool_call_update",
        toolCallId: "batch",
        status: "completed",
        rawOutput: {
          subagents: [
            { conversationId: "a", usage: { totalTokens: 17 } },
            { conversationId: "b", usage: { totalTokens: 28 } },
          ],
        },
      });
    if (order !== "announced") start();
    if (order === "linked") link();
    c.patch("b", { ...c.state("running"), title: "Same label" });
    c.patch("a", { ...c.state("running"), title: "Same label" });
    c.tool("look", "read", "b");
    if (order === "announced") start();
    if (order !== "linked") link();
    const bySlot = new Map(c.rows().map((r) => [r.slot, r]));
    assert.equal(bySlot.size, 2, order);
    const b = [...bySlot.values()].find((r) => r.tokens === 28);
    assert.equal(b?.step, "read", order);
    assert.deepEqual(
      [...bySlot.values()].map((r) => r.tokens).sort(),
      [17, 28],
    );
    assert.equal(c.notes().length, 2);
    c.patch("b", c.state("idle", "cancelled"));
    c.patch("b", c.state("running"));
    assert.equal(c.rows().at(-1)?.resumed, true);
    c.cli.interrupt!("next", "new");
    c.result({ stopReason: "cancelled" }, "prompt:0");
    const n = c.rows().length;
    c.patch("b", c.state("running"));
    c.tool("look", "edit", "b");
    assert.equal(c.rows().length, n);
  }
});

test("ACP children remain visible across mixed batches, nested announcements and late tool starts", () => {
  const c = acpChildren();
  const begin = (toolCallId: string) =>
    c.update({
      sessionUpdate: "tool_call",
      toolCallId,
      name: "invoke_subagent",
      rawInput: { Subagents: [{ TypeName: "review" }] },
    });
  const receipt = (
    toolCallId: string,
    conversationId: string,
    totalTokens = 1,
  ) =>
    c.update({
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "completed",
      rawOutput: { subagents: [{ conversationId, usage: { totalTokens } }] },
    });
  const fail = (toolCallId: string) =>
    c.update({
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "failed",
    });
  const latest = () => new Map(c.rows().map((r) => [r.slot, r]));
  begin("first");
  c.patch("a", c.state("running"));
  c.patch("nested", c.state("running"), "a");
  c.tool("look", "read", "nested");
  receipt("first", "a", 3);
  assert.equal(latest().get(1)?.tokens, 3);
  assert.equal(latest().get(2)?.step, "read");
  fail("first");
  assert.equal(latest().get(1)?.status, "running");
  c.patch("b", c.state("running"));
  c.tool("state", "edit", "b");
  assert.equal(latest().get(3)?.step, "edit");
  begin("second");
  receipt("second", "b", 11);
  assert.equal(latest().get(3)?.tokens, 11);
  assert.equal(latest().size, 3);
  c.done("state", "b");
  c.tool("state", "edit", "b");
  assert.equal(latest().get(3)?.step, undefined);
  begin("third");
  assert.equal(latest().get(4)?.status, "running");
  fail("third");
  c.patch("c", c.state("running"));
  c.tool("fresh", "search", "c");
  receipt("third", "c", 500);
  assert.equal(latest().get(4)?.status, "failed");
  assert.equal(latest().get(5)?.step, "search");
  assert.equal(latest().get(5)?.tokens, undefined);
  assert.equal(latest().size, 5);
});

test("ACP releases unmatched child announcements only after the outstanding batches are identified", () => {
  const c = acpChildren();
  for (const toolCallId of ["first", "second"])
    c.update({
      sessionUpdate: "tool_call",
      toolCallId,
      name: "invoke_subagent",
      args: { Subagents: [{ TypeName: "self" }] },
    });
  c.patch("standalone", c.state("running"));
  c.tool("query", "read", "standalone");
  c.patch("b", c.state("running"));
  c.tool("query", "search", "b");
  const link = (toolCallId: string, conversationId: string) =>
    c.update({
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "completed",
      rawOutput: { subagents: [{ conversationId }] },
    });
  link("second", "b");
  assert.deepEqual(c.rows().at(-1)?.slot, 2);
  assert.equal(c.rows().at(-1)?.step, "search");
  assert(!c.rows().some((r) => r.slot > 2));
  link("first", "a");
  assert.equal(c.rows().at(-1)?.slot, 3);
  assert.equal(c.rows().at(-1)?.step, "read");
  assert(!JSON.stringify(c.events).includes("standalone"));
});

test("an independent ACP session does not hide a distinct structured launch or create duplicate rows", () => {
  const c = acpChildren();
  c.patch("independent", c.state("running"));
  const call = {
    sessionUpdate: "tool_call",
    toolCallId: "new-call",
    name: "invoke_subagent",
    args: { Subagents: [{ TypeName: "review" }] },
  };
  c.update(call);
  assert.equal(c.rows().length, 1);
  const receipt = {
    sessionUpdate: "tool_call_update",
    toolCallId: "new-call",
    status: "completed",
    rawOutput: {
      subagents: [{ conversationId: "new-child", usage: { totalTokens: 15 } }],
    },
  };
  c.update(receipt);
  assert.equal(c.rows().at(-1)?.slot, 2);
  assert.equal(c.rows().at(-1)?.tokens, 15);
  c.patch("new-child", c.state("running"));
  c.tool("read", "read", "new-child");
  c.update(call);
  c.update(receipt);
  assert.equal(c.rows().at(-1)?.step, "read");
  assert(!c.rows().some((r) => r.slot > 2));
});

test("ACP bounds the direct child list and reports truncation once", () => {
  const c = acpChildren();
  for (let i = 0; i < 70; i++) c.patch("id" + i, c.state("running"));
  assert.equal(c.rows().length, 64);
  assert.equal(
    c.events.filter(
      (e) =>
        e.type === "activity" &&
        e.event.subagent &&
        "truncated" in e.event.subagent,
    ).length,
    1,
  );
});

test("Agy distinguishes native batch launches from per-child receipts and context usage", () => {
  const c = client();
  c.result(init);
  c.result(opened);
  const start = {
    sessionUpdate: "tool_call",
    name: "invoke_subagent",
    toolCallId: "group",
    rawInput: {
      Subagents: [
        { TypeName: "review", Role: "private role", Prompt: "private task" },
        { TypeName: "custom-private-name" },
      ],
    },
    status: "in_progress",
  };
  const rows = () =>
    c.events.flatMap((e) =>
      e.type === "activity" && e.event.kind === "subagent.update"
        ? [JSON.parse(JSON.stringify(e.event.subagent))]
        : [],
    );
  c.update(start, crypto.randomUUID());
  c.update({ ...start, name: "define_subagent" });
  c.update({ ...start, name: undefined, title: "Run invoke_subagent" });
  c.update({ ...start, status: "failed", rawOutput: "unknown tool" });
  c.update({ ...start, rawInput: { Subagents: [null] } });
  assert.deepEqual(rows(), []);
  c.update(start);
  c.update(start);
  assert(
    c.events.some(
      (e) =>
        e.type === "activity" &&
        e.event.kind === "tool.started" &&
        e.event.tool === "subagent",
    ),
  );
  const launch = {
    sessionUpdate: "tool_call_update",
    toolCallId: "group",
    status: "completed",
    rawOutput: {
      subagents: [{ conversationId: "a" }, { conversationId: "b" }],
    },
  };
  c.update({ ...launch, rawOutput: JSON.stringify(launch.rawOutput) });
  c.update(launch);
  c.update({ sessionUpdate: "usage_update", used: 9900 });
  assert.deepEqual(rows(), [
    { slot: 1, status: "running", role: "review" },
    { slot: 2, status: "running" },
  ]);
  const check = {
    sessionUpdate: "tool_call",
    toolCallId: "check",
    name: "manage_subagents",
    status: "completed",
    rawOutput: {
      subagents: [
        { conversationId: "unrelated", usage: { totalTokens: 900 } },
        { conversationId: "b", status: "failed", usage: { totalTokens: -1 } },
        {
          conversationId: "a",
          status: "completed",
          usage: { totalTokens: 37, toolUses: 2 },
        },
      ],
    },
  };
  c.update({ ...check, name: "other" });
  c.update(check);
  assert.deepEqual(rows().slice(2), [
    { slot: 2, status: "failed" },
    { slot: 1, role: "review", status: "completed", tokens: 37, tools: 2 },
  ]);
  c.chunk("answer");
  const reply = c.result({ ...end, usage: { inputTokens: 10 } });
  assert(reply?.type === "reply");
  assert.deepEqual(reply.outcome.usage, { input_tokens: 10 });
  assert.equal(reply.outcome.result, "answer");
  assert(!JSON.stringify(c.events).includes("private"));
});

test("Agy closes pending children at correction and ignores late launch receipts", () => {
  const c = client();
  c.result(init);
  c.result(opened);
  const start = {
    sessionUpdate: "tool_call",
    toolCallId: "call",
    name: "invoke_subagent",
    args: { Subagents: [{ TypeName: "self" }] },
  };
  c.update(start);
  c.cli.interrupt!("next", "new");
  c.result({ stopReason: "cancelled" }, "prompt:0");
  const failed = { sessionUpdate: "tool_call_update", status: "failed" };
  const count = c.events.length;
  c.update(start);
  c.update({ ...failed, toolCallId: "call" });
  assert.equal(c.events.length, count);
  c.update({ ...start, toolCallId: "fresh" });
  c.update({ ...failed, toolCallId: "fresh" });
  c.chunk("corrected");
  c.result(end);
  assert.deepEqual(
    c.events.flatMap((e) =>
      e.type === "activity" &&
      e.event.kind === "subagent.update" &&
      e.event.subagent &&
      "slot" in e.event.subagent
        ? [[e.event.subagent.slot, e.event.subagent.status]]
        : [],
    ),
    [
      [1, "running"],
      [1, "unknown"],
      [2, "running"],
      [2, "failed"],
    ],
  );
});

test("Agy corrects only after correlated cancellation, retaining counters across corrections", () => {
  const c = client();
  c.cli.interrupt!("early", "no");
  c.result(init);
  c.result(opened);
  c.chunk("partial");
  c.cli.interrupt!("next", "new");
  assert.deepEqual(c.sent.at(-1), {
    jsonrpc: "2.0",
    method: "session/cancel",
    params: { sessionId },
  });
  c.cli.interrupt!("again", "no");
  assert.equal(c.cli.input("steer", "no"), "");
  const cancelled = { stopReason: "cancelled", usage: { inputTokens: 1 } };
  c.result(cancelled, "other");
  c.chunk("late");
  assert.equal(c.sent.length, 4);
  c.result(cancelled, "prompt:0");
  assert.equal(c.sent.at(-1).params.prompt[0].text, "new");
  c.result(cancelled, "prompt:0");
  c.cli.interrupt!("last", "final");
  c.result(cancelled, "prompt:1");
  c.chunk("clean");
  const e = c.result(end);
  assert(e?.type === "reply");
  assert.deepEqual(e.commandIds, ["last"]);
  assert.equal(e.outcome.result, "clean");
  assert.deepEqual(e.outcome.usage, { input_tokens: 2 });
  assert.deepEqual(c.receipts(), [
    ["early", "rejected"],
    ["again", "rejected"],
    ["steer", "rejected"],
    ["first", "interrupted"],
    ["next", "interrupted"],
    ["last", "completed"],
  ]);
});
for (const scenario of [
  "end",
  "disconnect",
  "error",
  "wrong",
  "timeout",
  "steer",
  "refused",
]) {
  test("Agy interruption race: " + scenario, (t) => {
    if (scenario === "timeout") t.mock.timers.enable({ apis: ["setTimeout"] });
    const c = client();
    c.result(init);
    c.result(opened);
    if (scenario === "steer") c.cli.input("extra", "text");
    c.cli.interrupt!("next", "replace");
    if (scenario === "disconnect") c.cli.dispose!();
    if (scenario === "timeout") t.mock.timers.tick(15001);
    if (scenario === "end") {
      c.chunk("original");
      c.result(end, "prompt:0");
    }
    if (scenario === "error") c.read({ id: "prompt:0", error: { code: -1 } });
    if (["timeout", "wrong", "refused"].includes(scenario))
      c.result(
        {
          stopReason: "cancelled",
          sessionId: scenario === "wrong" ? "bad" : sessionId,
        },
        "prompt:0",
      );
    if (scenario === "refused")
      c.read({ id: "prompt:1", error: { code: -32602 } });
    c.cli.dispose!();
    assert.deepEqual(
      c.receipts().filter(([id]) => id === "next"),
      [["next", "rejected"]],
    );
    assert.equal(
      c.sent.filter((x) => x.method === "session/prompt").length,
      scenario === "refused" ? 2 : 1,
    );
    if (scenario === "end")
      assert.deepEqual(c.receipts().at(-1), ["first", "completed"]);
    if (["wrong", "timeout", "error"].includes(scenario))
      assert.deepEqual(c.receipts().at(-1), ["first", "unknown"]);
  });
}
test("Agy worker delivers only the correction across daemon restart", async (t) => {
  const f = await daemon();
  t.after(f.close);
  const first = await f.follow("hold");
  const state = await f.until((v) => v.runs[0].progress === "Agy tool started");
  await f.restart();
  const { inputId } = await f.api("subjects/" + first.subjectId + "/send", {
    text: "correct",
    mode: "interrupt",
    expectedRun: first.runId,
    expectedAttempt: state.runs[0].attempt,
  });
  const done = await f.until((v) => v.runs[0].status === "completed");
  assert.equal(done.inputs[0].status, "completed");
  assert.deepEqual(
    done.entries.find((e: any) => e.text === "ok correct").commandIds,
    [inputId],
  );
  assert.equal(
    calls(f.cwd).filter((e) => e.method === "session/cancel").length,
    1,
  );
  assert.deepEqual(
    calls(f.cwd)
      .filter((e) => e.input)
      .map((e) => e.input),
    ["hold", "correct"],
  );
});

test("Agy cannot settle a refused original while an outstanding steer may have run", () => {
  const c = client();
  c.result(init);
  c.result(opened);
  c.cli.input("extra", "more");
  c.read({ jsonrpc: "1.0", id: "prompt:0", result: end });
  assert.deepEqual(c.receipts(), []);
  c.read({ id: "prompt:0", error: { code: -32602 } });
  assert.deepEqual(c.receipts(), [
    ["first", "unknown"],
    ["extra", "unknown"],
  ]);
});

test("Agy treats explicit limits and terminal diagnostics as interruptions without publishing findings", () => {
  for (const [answer, reason, issue] of [
    [
      "⚠ NOT_FOUND (code 404): private details",
      "end_turn",
      "generation_failed",
    ],
    [
      "\n⚠️ INTERNAL (code 500): private details\n",
      "end_turn",
      "generation_failed",
    ],
    ["partial private details", "max_tokens", "output_limit"],
    ["", "max_tokens", "output_limit"],
  ]) {
    const c = client();
    c.result(init);
    c.result(opened);
    c.chunk(answer.slice(0, 4));
    c.chunk(answer.slice(4));
    const reply = c.result({ stopReason: reason });
    assert(reply?.type === "reply");
    assert.equal(reply.outcome.issue, issue);
    assert.equal(reply.outcome.result, "");
    assert.equal(reply.outcome.nativeSession, sessionId);
    assert(!reply.outcome.exhausted && !reply.outcome.resumeFailure);
    assert(!reply.outcome.quotaCheckAt);
    assert.deepEqual(c.receipts(), [["first", "interrupted"]]);
    assert(
      !c.events.some((e) => e.type === "observation" || e.type === "quota"),
    );
    assert(!JSON.stringify(c.events).includes("private details"));
  }
  const warning = "⚠ BAD_REQUEST (code 400): example";
  for (const text of [
    "A 404 is possible.",
    "Quoted: " + warning,
    "> " + warning,
    warning + "\nThis is an example.",
    warning,
  ]) {
    const c = client();
    c.result(init);
    c.result(opened);
    c.chunk(text);
    const reply = c.result({
      ...end,
      usage: text === warning ? { outputTokens: 20 } : undefined,
    });
    assert(reply?.type === "reply");
    assert.equal(reply.outcome.result, text);
    assert(!reply.outcome.error);
  }
});

test("only new terminal evidence from the selected native conversation counts", async (t) => {
  const { observeTurn } =
    await import("../src/modules/architects/agy/terminal.ts");
  const home = mkdtempSync(join(root, "home-"));
  process.env.HOME = home;
  t.after(() => {
    process.env.HOME = root;
  });
  const dir = join(home, ".gemini", "antigravity-cli", "conversations");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, sessionId + ".db");
  const newSession = observeTurn(sessionId, false);
  const missingResume = observeTurn(sessionId, true);
  function create() {
    const db = new DatabaseSync(path);
    db.exec(
      "CREATE TABLE trajectory_meta(cascade_id TEXT); CREATE TABLE steps(idx INTEGER PRIMARY KEY,step_type INTEGER,status INTEGER,step_payload BLOB)",
    );
    db.prepare("INSERT INTO trajectory_meta VALUES(?)").run(sessionId);
    return db;
  }
  let db = create();
  t.after(() => db.close());
  let next = 0;
  const step = (type: number, status = 3) =>
    db
      .prepare("INSERT INTO steps VALUES(?,?,?,?)")
      .run(next++, type, status, "private payload");
  step(14);
  step(101);
  step(17);
  assert.equal(newSession(), "before_work");
  assert.equal(missingResume(), undefined);
  assert.equal(observeTurn(sessionId, true)(), undefined);
  const warning = "⚠ NOT_FOUND (code 404): example";
  const run = (text: string, types: number[]) => {
    const c = client({ resume: true });
    c.result(init);
    c.result(opened);
    for (const type of types) step(type);
    c.chunk(text);
    const reply = c.result(end);
    assert(reply?.type === "reply");
    assert(!JSON.stringify(c.events).includes("private payload"));
    return reply.outcome;
  };
  assert.equal(run("a real answer", []).result, "a real answer");
  assert.equal(run(warning, [14, 101, 15]).result, warning);
  const changed = run("arbitrary localized diagnostic", [14, 101, 17]);
  assert.equal(changed.issue, "generation_failed");
  assert(!JSON.stringify(changed).includes("localized"));
  assert.equal(run("", [14, 17]).issue, "generation_failed");
  for (const type of [17, 15]) {
    const c = client({ resume: true });
    c.result(init);
    c.result(opened);
    step(14);
    c.chunk(warning);
    const drain = c.read({ id: c.sent.at(-1).id, result: end }, true);
    assert(drain?.type === "drain");
    assert.deepEqual(c.receipts(), []);
    assert(!c.events.some((event) => event.type === "observation"));
    step(type);
    const reply = drain.finish();
    assert(reply.type === "reply");
    assert.equal(reply.outcome.result, type === 15 ? warning : "");
    assert.deepEqual(c.receipts(), [
      ["first", type === 15 ? "completed" : "interrupted"],
    ]);
  }
  const withTool = observeTurn(sessionId, true);
  step(14);
  step(132);
  step(17);
  assert.equal(withTool(), "failed");
  const gap = observeTurn(sessionId, true);
  next++;
  step(14);
  step(17);
  assert.equal(gap(), "failed");
  const pending = observeTurn(sessionId, true);
  step(14);
  step(17, 1);
  assert.equal(pending(), undefined);
  const other = observeTurn(sessionId, true);
  db.exec("UPDATE trajectory_meta SET cascade_id='foreign'");
  step(14);
  step(17);
  assert.equal(other(), undefined);
  db.exec("UPDATE trajectory_meta SET cascade_id='" + sessionId + "'");
  const replaced = observeTurn(sessionId, true);
  db.close();
  renameSync(path, path + ".old");
  db = create();
  step(14);
  step(17);
  assert.equal(replaced(), undefined);
  const linked = observeTurn(sessionId, true);
  step(14);
  step(17);
  renameSync(path, path + ".new");
  symlinkSync(path + ".new", path);
  assert.equal(linked(), undefined);
  assert.equal(observeTurn("../other", true)(), undefined);
});
