import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import type { Readiness } from "../src/contracts/environment.ts";
import { config } from "../src/core/config.ts";
import { readiness } from "../src/modules/environment/index.ts";

const fast = {
  model: "fixture",
  baseUrl: "http://127.0.0.1:1/private-endpoint",
};
const valid = {
  models: { fast },
  architect: { adapter: "claude", enabled: ["claude"] },
};
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "ae-ready-"));
  const state = join(dir, "state");
  const file = join(dir, "config.json");
  const policy = join(dir, "delegation.yaml");
  const ran = join(dir, "unexpected");
  const old = process.env.PATH;
  process.env.PATH = dir;
  t.after(() => {
    process.env.PATH = old;
    rmSync(dir, { recursive: true, force: true });
  });
  const client = (name: string) =>
    writeFileSync(join(dir, name), '#!/bin/sh\n: > "' + ran + '"\nexit 3\n', {
      mode: 0o700,
    });
  const inspect = (settings: object = valid) => {
    writeFileSync(file, JSON.stringify(settings));
    const result = readiness(config(file), state);
    assert.equal(existsSync(ran), false);
    return result;
  };
  const cli = (code: number, args = ["--json"]) => {
    const r = spawnSync(
      process.execPath,
      [resolve("bin/aeolus"), "doctor", ...args],
      {
        env: { PATH: dir, AEOLUS_HOME: state, AEOLUS_CONFIG: file, HOME: dir },
        encoding: "utf8",
        timeout: 10000,
      },
    );
    assert.equal(r.status, code, r.stderr + r.stdout);
    assert.doesNotMatch(
      r.stdout + r.stderr,
      /private-endpoint|SECRET|password/,
    );
    assert.equal(existsSync(ran), false);
    return r.stdout;
  };
  return { dir, state, file, policy, client, inspect, cli };
}
const issue = (r: Readiness, id: string) =>
  r.checks.find((c) => c.id === id)?.issue;

test("doctor is private and offline and reports every mandatory dependency", (t) => {
  const { cli, state, file, client, inspect } = fixture(t);
  const empty = JSON.parse(cli(1));
  assert.equal(empty.ready, false);
  assert.equal(empty.daemon, "stopped");
  assert.equal(issue(empty, "fast"), "unconfigured");
  assert.equal(issue(empty, "architect.claude"), "missing");
  client("claude");
  assert.equal(inspect({}).ready, false);
  assert.equal(
    issue(
      inspect({ ...valid, modules: { mainstage: { enabled: false } } }),
      "fast",
    ),
    "disabled",
  );
  assert.equal(issue(inspect(), "pi"), "missing");
  assert.equal(JSON.parse(cli(0)).authentication, "unchecked");
  assert.match(cli(0, []), /No login/);
  assert.equal(existsSync(state), false);
  for (const invalid of [
    '{"password":"SECRET"',
    '{"architect":{"adapter":"SECRET"}}',
    '{"models":{"fast":{"baseUrl":"password"}}}',
  ]) {
    writeFileSync(file, invalid);
    assert.equal(issue(JSON.parse(cli(1)), "configuration"), "invalid");
  }
  assert.equal(existsSync(state), false);
});

test("missing and unsafe endpoint credentials block Fast, native clients need a profile and sandbox", (t) => {
  const { client, dir, inspect, cli } = fixture(t);
  client("claude");
  const endpoint = {
    ...valid,
    models: { fast: { ...fast, apiKeyEnv: "AE_TEST_SECRET" } },
  };
  assert.equal(issue(inspect(endpoint), "fast"), "credential");
  const secret = join(dir, "credentials.env");
  writeFileSync(secret, "AE_TEST_SECRET=SECRET", { mode: 0o600 });
  chmodSync(secret, 0o644);
  assert.equal(issue(inspect(endpoint), "fast"), "credential");
  chmodSync(secret, 0o600);
  assert.equal(inspect(endpoint).ready, true);
  cli(0);
  const native = {
    ...valid,
    models: { fast: { model: "gpt-5", provider: "codex" } },
  };
  assert.equal(issue(inspect(native), "fast"), "missing");
  client("codex");
  inspect(native);
  assert.ok(
    ["profile", "sandbox"].includes(issue(JSON.parse(cli(1)), "fast")!),
  );
});

test("unconfigured, unused, disabled and required executors have distinct outcomes", (t) => {
  const { dir, state, policy, client, inspect } = fixture(t);
  client("claude");
  const cfg = { ...valid, executors: { first: { adapter: "pi" } } };
  assert.equal(issue(inspect(cfg), "executor.first"), "missing");
  client("pi");
  assert.equal(issue(inspect(), "pi"), "unused");
  assert.equal(issue(inspect(cfg), "executor.first"), "profile");
  const rule =
    "assignments:\n  code: { executor: first, scope: Implement changes }\n";
  writeFileSync(policy, rule);
  assert.equal(inspect(cfg).ready, true);
  writeFileSync(policy, "requireDelegation: true\n" + rule);
  assert.equal(inspect(cfg).ready, false);
  const profile = join(state, "executors/pi/first");
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(profile, "settings.json"),
    '{"defaultProvider":"test","defaultModel":"one"}',
  );
  assert.equal(inspect(cfg).ready, true);
  writeFileSync(policy, "{}");
  assert.equal(issue(inspect(cfg), "executor.first"), "unused");
  writeFileSync(policy, "invalid: SECRET");
  assert.equal(issue(inspect(cfg), "delegation"), "invalid");
  assert.equal(
    issue(
      inspect({ ...cfg, modules: { delegation: { enabled: false } } }),
      "delegation",
    ),
    "disabled",
  );
  assert.equal(existsSync(join(dir, ".pi")), false);
});

test("a disabled architect is ignored, optional peers can be absent and state stays private", (t) => {
  const { dir, client, inspect, state } = fixture(t);
  client("claude");
  assert.ok(!inspect().checks.some((c) => c.id === "architect.codex"));
  assert.equal(inspect({ models: valid.models }).ready, true);
  assert.equal(
    issue(inspect({ models: valid.models }), "architect.codex"),
    "missing",
  );
  mkdirSync(state, { mode: 0o700 });
  chmodSync(state, 0o755);
  assert.equal(issue(inspect(), "state"), "permissions");
  chmodSync(state, 0o700);
  symlinkSync(join(dir, "config.json"), join(state, "web.token"));
  assert.equal(
    issue(inspect({ ...valid, web: { enabled: true } }), "web"),
    "permissions",
  );
  assert.equal(inspect().ready, true);
});
