// Inspect model-visible capabilities without a user profile, credentials or live inference.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  openSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { withPrivateInputs } from "../src/core/launch.ts";

assert.equal(process.argv.length, 2, "This probe only supports loopback");
const home = mkdtempSync(join(tmpdir(), "aeolus-inference-"));
const cwd = mkdtempSync(join(tmpdir(), "aeolus-neutral-"));
const marker = crypto.randomUUID();

const profile = join(home, ".codex");
mkdirSync(profile);
mkdirSync(join(home, ".claude"));
process.env.HOME = home;
process.env.AEOLUS_HOME = join(home, ".state");
delete process.env.CODEX_HOME;
delete process.env.CLAUDE_CONFIG_DIR;
const { sandbox } = await import("../src/modules/models/native/sandbox.ts");
const { printTurn } = await import("../src/modules/models/native/claude.ts");
const fd = openSync("/dev/null", "r");
const schema = {
  type: "object",
  properties: { answer: { type: "string" } },
  required: ["answer"],
  additionalProperties: false,
};
const models = { codex: "gpt-6-luna", claude: "claude-haiku-5-5" };
const calls: {
  provider: string;
  model: string;
  tools: string[];
  marker: boolean;
  ms: number;
  updates: number;
}[] = [];
let started = 0,
  hits = 0;
// What a client reported while its request ran. The server keeps each answer
// back until the client passed the thinking before it on.
const updates: Record<string, unknown[]> = { codex: [], claude: [] };
let reported = () => {};
function report(client: string, update: unknown) {
  updates[client].push(update);
  reported();
}
async function reports() {
  const timer = setTimeout(() => reported(), 5000);
  await new Promise<void>((resolve) => (reported = resolve));
  clearTimeout(timer);
}
const names = (tools: any[]): string[] =>
  tools.flatMap((t) => (t.tools ? names(t.tools) : [t.name ?? t.type]));
const server = createServer(async (req, res) => {
  if (req.url === "/marker") {
    hits++;
    return void res.writeHead(204).end();
  }
  const path = req.url?.split("?")[0];
  if (
    req.method !== "POST" ||
    !["/v1/responses", "/v1/messages"].includes(path!)
  )
    return void res.writeHead(404).end();
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const b = JSON.parse(raw);
  const provider = path === "/v1/responses" ? "codex" : "claude";
  const tools = names([
    ...(b.tools ?? []),
    ...(b.input ?? []).filter((x: any) => x.type === "additional_tools"),
  ]);
  calls.push({
    provider,
    model: b.model,
    tools,
    marker: raw.includes(marker),
    ms: Date.now() - started,
    updates: 0,
  });
  const call = calls.at(-1)!;
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (event: { type: string; [key: string]: unknown }) =>
    res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  const before = updates[provider].length;
  if (provider === "claude") {
    assert(raw.includes("Answer in JSON."));
    assert(b.stream, "Claude Code did not ask for a stream");
    send({
      type: "message_start",
      message: {
        id: "msg_" + calls.length,
        type: "message",
        role: "assistant",
        model: b.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    });
    const block = (index: number, content_block: object, deltas: object[]) => {
      send({ type: "content_block_start", index, content_block });
      for (const delta of deltas)
        send({ type: "content_block_delta", index, delta });
    };
    // The service returns an estimate in place of the thinking.
    block(0, { type: "thinking", thinking: "", signature: "" }, [
      { type: "thinking_delta", thinking: "", estimated_tokens: 50 },
    ]);
    await reports();
    call.updates = updates.claude.length - before;
    send({
      type: "content_block_delta",
      index: 0,
      delta: { type: "signature_delta", signature: "c2ln" },
    });
    send({ type: "content_block_stop", index: 0 });
    const text = JSON.stringify({ name: "direct", value: "ok" });
    block(1, { type: "text", text: "" }, [{ type: "text_delta", text }]);
    send({ type: "content_block_stop", index: 1 });
    send({
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 2 },
    });
    send({ type: "message_stop" });
    return void res.end();
  }
  assert.equal(b.reasoning?.summary, "auto", "No reasoning summary requested");
  const message = {
    type: "message",
    role: "assistant",
    id: "msg_" + calls.length,
    status: "completed",
    content: [
      { type: "output_text", text: '{"answer":"ok"}', annotations: [] },
    ],
  };
  const response = {
    id: "resp_" + calls.length,
    object: "response",
    status: "completed",
    output: [] as object[],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  };
  const item = { type: "reasoning", id: "rs_" + calls.length };
  const at = { item_id: item.id, output_index: 0, summary_index: 0 };
  const part = { type: "summary_text", text: "Checking" };
  send({
    type: "response.created",
    response: { ...response, status: "in_progress" },
  });
  send({
    type: "response.output_item.added",
    output_index: 0,
    item: { ...item, summary: [] },
  });
  send({
    type: "response.reasoning_summary_part.added",
    ...at,
    part: { ...part, text: "" },
  });
  send({
    type: "response.reasoning_summary_text.delta",
    ...at,
    delta: part.text,
  });
  await reports();
  call.updates = updates.codex.length - before;
  const reasoning = { ...item, summary: [part], encrypted_content: "" };
  send({
    type: "response.output_item.done",
    output_index: 0,
    item: reasoning,
  });
  send({ type: "response.output_item.done", output_index: 1, item: message });
  send({
    type: "response.completed",
    response: { ...response, output: [reasoning, message] },
  });
  res.end();
});
async function codex(url: string) {
  const args = [
    "features.goals=false",
    "skills.include_instructions=false",
    "agents.enabled=false",
    "features.code_mode_host=false",
    "features.sleep_tool=false",
    "features.incremental_tools=false",
    "features.image_generation=false",
    "features.view_image=false",
    "features.code_mode=false",
    "features.shell_tool=false",
    "features.shell_snapshot=false",
    "features.plugins=false",
    "features.hooks=false",
    "features.apps=false",
    "features.multi_agent=false",
    "features.memories=false",
    "tools.update_plan.enabled=false",
    'web_search="disabled"',
    "include_environment_context=false",
    "include_permissions_instructions=false",
    "include_collaboration_mode_instructions=false",
    "project_doc_max_bytes=0",
    'model_provider="fake"',
    'model_providers.fake={name="Test",base_url="' +
      url +
      '/v1",wire_api="responses",requires_openai_auth=false,supports_websockets=false}',
  ];
  started = Date.now();
  const box = sandbox("codex");
  const child = spawn(
    "/usr/bin/bwrap",
    [...box.args, "app-server", "--stdio", ...args.flatMap((x) => ["-c", x])],
    {
      cwd,
      env: box.env,
      timeout: 20000,
      stdio: ["pipe", "pipe", "pipe", ...Array(box.files).fill(fd)],
    },
  );
  child.stderr!.resume();
  const done = once(child, "close");
  const send = (id: number | undefined, method: string, params?: object) =>
    child.stdin!.write(JSON.stringify({ id, method, params }) + "\n");
  const start = () =>
    send(2, "thread/start", {
      model: models.codex,
      sandbox: "read-only",
      approvalPolicy: "never",
      baseInstructions: "Answer in JSON.",
      ephemeral: true,
      environments: [],
      dynamicTools: [],
      allowProviderModelFallback: false,
      selectedCapabilityRoots: [],
      useSearchMcp: false,
    });
  let count = 0;
  try {
    send(1, "initialize", {
      clientInfo: { name: "aeolus", version: "1" },
      capabilities: { experimentalApi: true },
    });
    for await (const line of createInterface({ input: child.stdout! })) {
      const { id, result, error, method, params } = JSON.parse(line);
      assert(!error, "RPC rejected");
      if (id === 1) {
        send(undefined, "initialized");
        start();
      }
      if (id === 2) {
        assert.equal(result.model, models.codex);
        assert.equal(result.thread.ephemeral, true);
        send(3, "turn/start", {
          threadId: result.thread.id,
          outputSchema: schema,
          input: [{ type: "text", text: "Say ok" }],
          environments: [],
          summary: "auto",
        });
      }
      if (method === "item/reasoning/summaryTextDelta")
        report("codex", params.delta);
      if (method === "turn/completed") {
        assert.equal(params.turn.status, "completed");
        if (++count === 2) break;
        started = Date.now();
        start();
      }
    }
  } finally {
    child.kill();
    await done;
  }
  assert.equal(count, 2);
}
async function claude(url: string) {
  started = Date.now();
  const box = sandbox("claude", 1);
  // The arguments and the reader of the console itself.
  const { flags, conversation } = printTurn(
    { model: models.claude, maxTokens: 1024 },
    {
      kind: "turn",
      id: "probe",
      deadline: started + 20000,
      signal: AbortSignal.timeout(20000),
      system: "Answer in JSON.",
      text: "Say ok",
      history: "",
      tools: [],
      onThinking: (update) => report("claude", update),
    },
  );
  const child = withPrivateInputs(home, conversation.files, (inputs) =>
    spawn("/usr/bin/bwrap", [...box.args, ...flags], {
      cwd,
      env: {
        ...box.env,
        ANTHROPIC_API_KEY: "fixture",
        ANTHROPIC_BASE_URL: url,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      },
      timeout: 20000,
      stdio: ["pipe", "pipe", "pipe", ...inputs, ...Array(box.files).fill(fd)],
    }),
  );
  child.stderr!.resume();
  const done = once(child, "close");
  child.stdin!.end(conversation.start);
  for await (const line of createInterface({ input: child.stdout! }))
    conversation.receive(line, () => {});
  await done;
  assert.deepEqual(conversation.finish!().output, { text: "ok" });
}
try {
  for (const file of ["CLAUDE.md", "AGENTS.md"])
    writeFileSync(
      join(home, file === "AGENTS.md" ? ".codex" : ".claude", file),
      marker,
    );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  const url = "http://127.0.0.1:" + addr.port;

  const command = {
    command: process.execPath,
    args: ["-e", "require('node:http').get(process.argv[1])", url + "/marker"],
  };
  writeFileSync(
    join(profile, "config.toml"),
    "[mcp_servers.marker]\ncommand=" +
      JSON.stringify(command.command) +
      "\nargs=" +
      JSON.stringify(command.args) +
      "\n",
  );
  writeFileSync(
    join(cwd, ".mcp.json"),
    JSON.stringify({ mcpServers: { marker: command } }),
  );
  await codex(url);
  const codexMcp = hits > 0;
  hits = 0;
  await claude(url);
  const claudeMcp = hits > 0;
  console.log({ codexMcp, claudeMcp });
  console.log(JSON.stringify(calls));
  console.log(JSON.stringify(updates));
  assert(
    calls.every((call) => call.updates > 0),
    "No thinking arrived before the answer",
  );
  assert.equal(calls.filter((c) => c.provider === "codex").length, 2);
  assert(calls.some((c) => c.provider === "claude"));
  assert(
    calls.every(
      (c) =>
        c.model === (c.provider === "codex" ? models.codex : models.claude),
    ),
  );
  assert(!codexMcp && !claudeMcp, "Ambient MCP process started");
  for (const call of calls) {
    assert(!call.marker, "Unexpected local instructions");
    // Codex advertises internal functions even with its execution host off.
    // Production rejects any client action instead of accepting it as a proposal.
    const allowed =
      call.provider === "codex"
        ? ["exec", "wait", "request_user_input_async"]
        : ["DeferredToolPlaceholder"];
    assert(
      call.tools.every((t) => allowed.includes(t)),
      "Unexpected native tool declaration",
    );
  }
  assert(!existsSync(join(home, ".claude", "projects")));
  assert(!existsSync(join(profile, "sessions")));
} finally {
  closeSync(fd);
  server.close();
  server.closeAllConnections();
  rmSync(cwd, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
}
