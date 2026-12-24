import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { authenticate } from "../src/modules/executors/pi/auth.ts";

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "aeolus-pi-auth-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const state = join(root, "state"),
    profile = join(state, "executors/pi/builder");
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  const file = join(profile, "settings.json");
  writeFileSync(
    file,
    JSON.stringify({ defaultProvider: "example", defaultModel: "one" }),
  );
  const runtime = join(root, "chosen");
  const api = { adapter: "pi", runtime };
  const config = join(root, "config.json");
  writeFileSync(config, JSON.stringify({ executors: { builder: api } }));
  const logged = join(profile, "args");
  const stub = (result: string) =>
    writeFileSync(
      runtime,
      `#!` +
        process.execPath +
        `
    const {writeFileSync}=require('node:fs');
    const [flag,dir,cmd,mode,...args]=process.argv.slice(2);
    if(flag!=="--agent-dir"||dir!==process.env.PI_CODING_AGENT_DIR||cmd!=="auth"||process.env.PRIVATE_TEST_VALUE)process.exit(5);
    if(mode==="--help"){
      if(dir===` +
        JSON.stringify(profile) +
        `)process.exit(4);
      console.log("auth login --no-browser --api-key\\nauth check --no-refresh --json");
      process.exit(0);
    }
    if(dir!==` +
        JSON.stringify(profile) +
        `)process.exit(3);
    writeFileSync(dir+"/args",JSON.stringify([mode,...args]));
    ` +
        result,
      { mode: 0o700 },
    );
  const cli = (...args: string[]) =>
    spawnSync(process.execPath, [resolve("bin/aeolus"), "pi", ...args], {
      cwd: root,
      encoding: "utf8",
      env: {
        HOME: root,
        PATH: root,
        AEOLUS_CONFIG: config,
        AEOLUS_HOME: state,
        PI_CODING_AGENT_DIR: join(root, "personal"),
        PRIVATE_TEST_VALUE: "sensitive",
      },
    });
  return { stub, cli, api, file, profile, root, runtime, logged };
}

test("explicit private Pi status checks are non-refreshing and redact native results", (t) => {
  const f = fixture(t);
  for (const [code, status] of (
    ["ready", "not_ready", "invalid"] as const
  ).entries()) {
    f.stub(
      `console.error("private status"); console.log(JSON.stringify({status:"` +
        status +
        `",provider:"example",credentials:"secret"}));process.exitCode=` +
        code,
    );
    const r = f.cli("auth", "builder", "--json");
    assert.equal(r.status, code, r.stderr);
    assert.equal(r.stderr, "");
    assert.deepEqual(JSON.parse(r.stdout), { status, alias: "builder" });
    assert.deepEqual(JSON.parse(readFileSync(f.logged, "utf8")), [
      "check",
      "--provider",
      "example",
      "--no-refresh",
      "--json",
    ]);
  }
  f.stub(
    'console.log(JSON.stringify({status:"ready",provider:"wrong",key:"sensitive"}));',
  );
  const failed = f.cli("auth", "builder");
  assert.equal(failed.status, 1);
  assert.doesNotMatch(failed.stderr + failed.stdout, /sensitive/);
  assert(!existsSync(join(f.root, "personal")));
});
test("Pi auth allows a cold start and stops before profile access on timeout", async (t) => {
  const f = fixture(t);
  f.stub('console.log(JSON.stringify({status:"ready",provider:"example"}));');
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stuck = authenticate(f.api, f.file, "example");
  t.mock.timers.tick(15_000);
  await assert.rejects(stuck, /Local program unavailable/);
  assert(!existsSync(f.logged));
  const slow = authenticate(f.api, f.file, "example");
  t.mock.timers.tick(14_999);
  assert.deepEqual(await slow, { status: "ready", code: 0 });
});

test("login requires an explicit interactive alias and forwards only a supported flag", async (t) => {
  const f = fixture(t);
  f.stub("");
  for (const args of [
    ["login", "builder"],
    ["auth", "../builder"],
    ["login", "builder", "--credentials"],
    ["login", "builder", "--api-key", "secret"],
  ]) {
    const r = f.cli(...args);
    assert.equal(r.status, 1);
    assert.doesNotMatch(r.stderr, /secret/);
  }
  assert(!existsSync(f.logged));
  await authenticate(f.api, f.file, "example", "--no-browser");
  assert.deepEqual(JSON.parse(readFileSync(f.logged, "utf8")), [
    "login",
    "example",
    "--no-browser",
  ]);
});
test("stale clients, unsafe credential files and flag-like provider IDs cannot reach login", async (t) => {
  const f = fixture(t);
  writeFileSync(f.runtime, "#!/bin/sh\necho 'old client'\n", { mode: 0o700 });
  await assert.rejects(
    authenticate(f.api, f.file, "example", "default"),
    /does not advertise/,
  );
  f.stub("");
  await assert.rejects(
    authenticate(f.api, f.file, "--api-key", "default"),
    /provider/,
  );
  symlinkSync(f.file, join(f.profile, "auth.json"));
  await assert.rejects(
    authenticate(f.api, f.file, "example", "default"),
    /private/,
  );
  assert(!existsSync(f.logged));
});
