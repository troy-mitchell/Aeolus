// Run in an empty, read-only image with only these two archives mounted.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import { Architects } from "./app/modules/architects/index.js";
import { openTable } from "./app/modules/topics/table.js";

mkdirSync(process.env.HOME, { mode: 0o700 });
const run = (bin, ...args) =>
  execFileSync(bin, args, { encoding: "utf8", timeout: 20000 }).trim();
const cli = (...args) => run("./bin/aeolus", ...args);
const info = JSON.parse(readFileSync("build-info.json"));
assert.equal(info.commit, process.env.EXPECTED_COMMIT);
assert.equal(info.version, process.env.EXPECTED_VERSION);
assert.equal(process.report.getReport().header.glibcVersionRuntime, undefined);
assert.equal(existsSync("/bin/sh"), false);
assert.equal(existsSync("node_modules/typescript"), false);
assert.equal(existsSync("node_modules/@earendil-works/pi-coding-agent"), false);
assert.equal(existsSync("runtime/aeolus-tui"), true);
assert.equal(existsSync("node_modules/leanvec/NOTICE"), true);
assert.ok(cli("-V").startsWith("aeolus " + info.version));
assert.equal(existsSync(process.env.AEOLUS_HOME), false);
const pi = JSON.parse(readFileSync("/pi/build-info.json"));
assert.equal(pi.component, "pi");
assert.equal(pi.commit, info.commit);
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
assert.ok(
  Object.keys(
    require("./node_modules/@microsoft/copilot-sdk-linuxmusl-x64/prebuilds/linuxmusl-x64/runtime.node"),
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
cli("setup", "--from", "/tmp/plan.json");
assert.equal(JSON.parse(cli("doctor", "--json")).ready, true);
const auth = spawnSync("./bin/aeolus", ["pi", "auth", "builder", "--json"], {
  encoding: "utf8",
  timeout: 25000,
});
assert.equal(auth.status, 1, auth.stderr);
assert.deepEqual(JSON.parse(auth.stdout), {
  alias: "builder",
  status: "not_ready",
});
assert.equal(existsSync("/tmp/state/executors/pi/builder/auth.json"), false);
cli("daemon", "start");
try {
  const health = JSON.parse(cli("daemon", "status"));
  assert.equal(health.commit, info.commit.slice(0, 7));
  assert.equal(health.version, info.version);
  for (const file of [
    "/",
    "/license",
    "/app.js",
    "/style.css",
    "/render.js",
    "/panels.js",
    "/model.js",
    "/marked.js",
    "/zh-CN.json",
  ]) {
    const response = await fetch(origin + file);
    assert.equal(response.status, 200, file);
    const body = await response.text();
    assert.ok(body.length, file);
    if (file === "/license")
      assert.equal(body, readFileSync("LICENSE", "utf8"));
  }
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
  assert.equal((await environment.json()).ready, true);
  assert.ok(Array.isArray(JSON.parse(cli("status")).runs));
} finally {
  assert.equal(JSON.parse(cli("daemon", "stop")).stopping, true);
}
console.log(
  "Distribution smoke passed: CLI, Pi, native dependencies, worker, daemon, Web UI",
);
