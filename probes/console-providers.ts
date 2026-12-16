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
}[] = [];
let started = 0,
  hits = 0;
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
  });
  if (provider === "claude") {
    assert(raw.includes("Answer in JSON."));
    // Stop before any tool loop. The request itself is the evidence.
    res.writeHead(400, { "content-type": "application/json" }).end(
      JSON.stringify({
        type: "error",
        error: { type: "invalid_request_error", message: "End of probe" },
      }),
    );
    return;
  }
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
    output: [message],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  };
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of [
    {
      type: "response.created",
      response: { ...response, status: "in_progress", output: [] },
    },
    { type: "response.output_item.done", output_index: 0, item: message },
    { type: "response.completed", response },
  ])
    res.write("data: " + JSON.stringify(event) + "\n\n");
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
        });
      }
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
  const child = withPrivateInputs(home, ["Answer in JSON."], (inputs) =>
    spawn(
      "/usr/bin/bwrap",
      [
        ...box.args,
        "--safe-mode",
        "--restricted",
        "-p",
        "--model",
        models.claude,
        "--no-session-persistence",
        "--tools",
        "",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--system-prompt-file",
        "/proc/self/fd/3",
        "--max-turns",
        "1",
        "--output-format",
        "json",
      ],
      {
        cwd,
        env: {
          ...box.env,
          ANTHROPIC_API_KEY: "fixture",
          ANTHROPIC_BASE_URL: url,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        },
        timeout: 20000,
        stdio: [
          "pipe",
          "ignore",
          "pipe",
          ...inputs,
          ...Array(box.files).fill(fd),
        ],
      },
    ),
  );
  child.stderr!.resume();
  child.stdin!.end("Say ok");
  await once(child, "close");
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
