// Run in an empty, read-only image with only these two archives mounted.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { Script } from "node:vm";
import { Worker } from "node:worker_threads";
import { Architects } from "./app/modules/architects/index.js";
import { codex } from "./app/modules/executors/codex/index.js";
import { pi as adapter } from "./app/modules/executors/pi/index.js";
import { openTable } from "./app/modules/topics/table.js";

mkdirSync(process.env.HOME, { mode: 0o700 });
const run = (bin, ...args) =>
  execFileSync(bin, args, { encoding: "utf8", timeout: 20000 }).trim();
const cli = (...args) => run("./bin/aeolus", ...args);
const info = JSON.parse(readFileSync("build-info.json"));
assert.equal(info.commit, process.env.EXPECTED_COMMIT);
assert.equal(info.version, process.env.EXPECTED_VERSION);
assert.equal(process.version, "v24.23.0");
assert.ok(["arm64", "x64"].includes(process.arch));
assert.equal(
  info.target,
  process.arch === "arm64" ? "linux-arm64" : "linux-x86_64",
);
assert.equal(process.report.getReport().header.glibcVersionRuntime, undefined);
assert.equal(existsSync("/bin/sh"), false);
assert.equal(existsSync("node_modules/typescript"), false);
assert.equal(existsSync("node_modules/@earendil-works/pi-coding-agent"), false);
assert.equal(existsSync("runtime/aeolus-tui"), true);
assert.equal(existsSync("node_modules/leanvec/NOTICE"), true);
// The browser client is one script. Its packages are named only here.
const notices = readFileSync("THIRD-PARTY-NOTICES", "utf8");
for (const name of ["react", "react-dom", "react-native-web"]) {
  const [, version] = notices.match(
    new RegExp(`^browser client ${name}@(\\S+) MIT$`, "m"),
  );
  assert.match(
    readFileSync(`notices/browser/${name}-${version}/LICENSE`, "utf8"),
    /Permission is hereby granted/,
  );
}
assert.match(
  notices,
  /^Credential masking rules.*: notices\/redact\.LICENSE$/m,
);
assert.match(
  readFileSync("notices/redact.LICENSE", "utf8"),
  /hermes-agent[^]*Nous Research[^]*Permission is hereby granted/,
);
assert.ok(cli("-V").startsWith("aeolus " + info.version));
assert.equal(existsSync(process.env.AEOLUS_HOME), false);
const pi = JSON.parse(readFileSync("/pi/build-info.json"));
assert.equal(pi.component, "pi");
assert.equal(pi.commit, info.commit);
assert.equal(pi.target, info.target);
assert.equal(run("/pi/bin/pi", "--version"), info.pi);
const help = run("/pi/bin/pi", "--help");
for (const flag of [
  "--session-dir",
  "--session-id",
  "--agent-dir",
  "--extension",
  "--thinking",
  "--no-approve",
  "--no-mcp",
  "--offline",
  "--print",
])
  assert.ok(help.includes(flag), "Pi must support " + flag);

const require = createRequire("/aeolus/package.json");
assert.ok(require("koffi").version);
const copilot = "linuxmusl-" + process.arch;
assert.ok(
  Object.keys(
    require(
      `./node_modules/@microsoft/copilot-sdk-${copilot}/prebuilds/${copilot}/runtime.node`,
    ),
  ).length,
);
const table = openTable();
assert.ok(table.embed("offline sample").length);
table.close();
const adapters = new Architects();
for (const id of adapters.ids()) assert.equal(adapters.get(id).id, id);
mkdirSync("/tmp/work");
const worker = new Worker("/aeolus/app/modules/recovery/scan.js", {
  workerData: { cwd: "/tmp/work", key: "/tmp/work" },
  execArgv: [],
});
const [digest] = await once(worker, "message");
assert.match(digest, /^[a-f0-9]{64}$/);

const origin = "http://127.0.0.1:8769";
// The architect is an executable placeholder for passive detection only.
// No request is sent. Exercise the actual private Pi auth protocol.
mkdirSync("/tmp/bin");
symlinkSync("/aeolus/runtime/node", "/tmp/bin/claude");
process.env.PATH = "/tmp/bin";
writeFileSync(
  process.env.AEOLUS_CONFIG,
  JSON.stringify({
    web: { enabled: true },
    modules: { quota: { enabled: false } },
  }),
  { mode: 0o600 },
);
writeFileSync(
  "/tmp/plan.json",
  JSON.stringify({
    architect: { adapter: "claude", enabled: ["claude"] },
    fast: {
      provider: "openai-compatible",
      baseUrl: "http://127.0.0.1:1/v1",
      model: "fixture",
    },
    executor: {
      alias: "builder",
      adapter: "pi",
      runtime: "/pi/bin/pi",
      provider: "openai",
      model: "fixture",
    },
  }),
);
// Each command can launch two offline Pi probes of up to 15 seconds each.
const probeOptions = { encoding: "utf8", timeout: 45_000 };
execFileSync(
  "./bin/aeolus",
  ["setup", "--from", "/tmp/plan.json"],
  probeOptions,
);
assert.equal(JSON.parse(cli("doctor", "--json")).ready, true);
const auth = spawnSync(
  "./bin/aeolus",
  ["pi", "auth", "builder", "--json"],
  probeOptions,
);
assert.equal(auth.status, 1, auth.stderr);
assert.deepEqual(JSON.parse(auth.stdout), {
  alias: "builder",
  status: "not_ready",
});
assert.equal(existsSync("/tmp/state/executors/pi/builder/auth.json"), false);

// A successful --version probe cannot establish that the emitted Pi
// extensions still load. Exercise a real session in the offline image.
// Codex is not in this image. The program that runs it has to get that far.
{
  const { command, args } = codex.launch(
    { adapter: "codex" },
    { executor: "absent", executorSession: "package-check" },
    "/tmp/state",
  );
  const { status, stdout, stderr } = spawnSync(command, args, {
    input: "Request",
    encoding: "utf8",
    timeout: 20000,
  });
  assert.equal(status, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /Codex returned no report/);
}
const agent = "/tmp/state/executors/pi/sample";
mkdirSync(agent, { mode: 0o700 });
const requests = [];
const provider = createServer(async (req, res) => {
  let body = "";
  for await (const part of req) body += part;
  const { model, messages, tools } = JSON.parse(body);
  requests.push({ model, messages, tools });
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const [delta, finish_reason] of [
    [{ role: "assistant", content: "Answer " + requests.length }, null],
    [{}, "stop"],
  ]) {
    res.write(
      "data: " +
        JSON.stringify({
          id: "response" + requests.length,
          model,
          object: "chat.completion.chunk",
          created: 1,
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        "\n\n",
    );
  }
  res.end("data: [DONE]\n\n");
});
try {
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const save = (name, value) =>
    writeFileSync(agent + "/" + name, JSON.stringify(value), { mode: 0o600 });
  save("auth.json", { stub: { type: "api_key", key: "fixture" } });
  save("settings.json", {
    defaultProvider: "stub",
    defaultModel: "sample",
    retry: { enabled: false, provider: { maxRetries: 0 } },
  });
  save("models.json", {
    providers: {
      stub: {
        baseUrl: "http://127.0.0.1:" + provider.address().port + "/v1",
        api: "openai-completions",
        models: [
          {
            id: "sample",
            name: "sample",
            contextWindow: 32000,
            maxTokens: 128,
          },
        ],
      },
    },
  });
  const session = "pi-package-check";
  const cwd = "/tmp/work";
  for (const turn of [1, 2]) {
    const activity = agent + "/activity-" + turn;
    const evidence = agent + "/evidence-" + turn;
    const { command, args } = adapter.launch(
      { adapter: "pi", runtime: "/pi/bin/pi" },
      {
        executor: "sample",
        executorSession: session,
        executorResume: turn > 1,
        executorTarget: { platform: "stub", model: "work", modelId: "sample" },
      },
      "/tmp/state",
      { cwd, root: cwd },
      evidence,
      activity,
    );
    const response = promisify(execFile)(
      command,
      [...args, "--offline"],
      { cwd, timeout: 20000 },
    );
    response.child.stdin.end("Request " + turn);
    const { stdout } = await response;
    assert.equal(stdout.trim(), "Answer " + turn);
    assert.equal(requests.length, turn);
    const request = requests.at(-1);
    assert.equal(request.model, "sample");
    for (const name of ["aeolus_instructions", "aeolus_check"])
      assert.ok(
        request.tools.some((t) => t.function.name === name),
        name,
      );
    if (turn > 1) assert.match(JSON.stringify(request.messages), /Answer 1/);
    assert.equal(adapter.observe(evidence)?.kind, "success");
    assert.ok(readFileSync(activity, "utf8").length);
    assert.ok(adapter.sessionRevision("sample", "/tmp/state", session, cwd));
  }
  console.log(
    "Private Pi routed session and revision passed against the loopback fixture",
  );
} finally {
  provider.closeAllConnections();
  provider.close();
}

// Allow the CLI itself to start before the daemon readiness window.
execFileSync("./bin/aeolus", ["daemon", "start"], { timeout: 35_000 });
try {
  const health = JSON.parse(cli("daemon", "status"));
  assert.equal(health.commit, info.commit.slice(0, 7));
  assert.equal(health.version, info.version);
  const load = async (file, type, cache = "no-store") => {
    const response = await fetch(origin + file);
    assert.equal(response.status, 200, file);
    assert.equal(response.headers.get("content-type"), type, file);
    assert.equal(response.headers.get("cache-control"), cache, file);
    const body = Buffer.from(await response.arrayBuffer());
    assert.ok(body.length, file);
    return body;
  };
  const text = "text/plain; charset=utf-8";
  const page = String(await load("/", "text/html; charset=utf-8"));
  // The page names everything that a browser loads for the first screen.
  const files = Array.from(
    page.matchAll(/(?:src|href)="([^"]+)"/g),
    ([, file]) => file,
  );
  const scripts = files.filter((file) => file.endsWith(".js"));
  assert.ok(scripts.length && files.includes("/page.css"), page);
  for (const file of scripts) {
    const body = await load(
      file,
      "text/javascript; charset=utf-8",
      "public, max-age=31536000, immutable",
    );
    assert.deepEqual(body, readFileSync("web" + file));
    new Script(String(body));
  }
  for (const file of files.filter((file) => file.endsWith(".css")))
    await load(file, "text/css; charset=utf-8");
  for (const icon of ["mark", "mark-waiting"])
    await load("/" + icon + ".svg", "image/svg+xml; charset=utf-8");
  for (const name of ["geist", "mono", "lucide"])
    await load("/" + name + "-license.txt", text);
  assert.equal(
    String(await load("/license", text)),
    readFileSync("LICENSE", "utf8"),
  );
  for (const font of ["geist", "mono"])
    assert.equal(
      (await load("/" + font + ".woff2", "font/woff2")).toString("ascii", 0, 4),
      "wOF2",
    );
  assert.equal((await fetch(origin + "/v1/snapshot")).status, 401);
  const token = readFileSync(
    process.env.AEOLUS_HOME + "/web.token",
    "utf8",
  ).trim();
  const response = await fetch(origin + "/v1/health", {
    headers: { authorization: "Bearer " + token },
  });
  assert.deepEqual(await response.json(), health);
  const environment = await fetch(origin + "/v1/environment", {
    headers: { authorization: "Bearer " + token },
  });
  const { ready, checks } = await environment.json();
  assert.equal(ready, true);
  // Only a checkout compares the client with its sources.
  assert.ok(!checks.some((check) => check.id === "web.client"));
  assert.ok(Array.isArray(JSON.parse(cli("status")).runs));
} finally {
  assert.equal(JSON.parse(cli("daemon", "stop")).stopping, true);
}
console.log(
  "Distribution smoke passed: CLI, Pi, native dependencies, worker, daemon, Web UI",
);
