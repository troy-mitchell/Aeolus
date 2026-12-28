import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { config } from "../src/core/config.ts";
import { Changes } from "../src/cli/setup/files.ts";
import { prepare, snapshot } from "../src/cli/setup/plan.ts";
import { loadPolicy } from "../src/modules/delegation/policy.ts";
import { readiness } from "../src/modules/environment/index.ts";

const plan = {
  language: "en",
  architect: { adapter: "claude", enabled: ["claude"] },
  fast: {
    provider: "openai-compatible",
    baseUrl: "http://127.0.0.1:1/v1",
    model: "route",
  },
};
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "ae-setup-"));
  const state = join(dir, "state"),
    file = join(dir, "config.json"),
    policy = join(dir, "delegation.yaml");
  const old = process.env.PATH;
  process.env.PATH = dir;
  t.after(() => {
    process.env.PATH = old;
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, "claude"), "#!/bin/sh\nexit 1", { mode: 0o700 });
  const cli = (data: object, code: number, ...args: string[]) => {
    const r = spawnSync(
      process.execPath,
      [resolve("bin/aeolus"), "setup", "--from", "-", ...args],
      {
        input: JSON.stringify(data),
        encoding: "utf8",
        timeout: 10000,
        env: { HOME: dir, PATH: dir, AEOLUS_CONFIG: file, AEOLUS_HOME: state },
      },
    );
    assert.equal(r.status, code, r.stderr + r.stdout);
    assert.doesNotMatch(r.stdout + r.stderr, /PRIVATE|127\.0\.0\.1:1/);
    return r.stdout;
  };
  const setup = (data: unknown, key?: string) =>
    prepare(snapshot(file), data, key, state);
  return { dir, file, state, policy, setup, cli };
}

test("batch setup requires Fast and an installed default architect without sending requests", async (t) => {
  const { cli, setup, file, state } = fixture(t);
  cli({ architect: plan.architect }, 1);
  cli({ ...plan, apiKey: "PRIVATE" }, 1);
  cli({ ...plan, fast: { ...plan.fast, apiKeyEnv: "PRIVATE_KEY" } }, 1);
  for (const data of [
    { fast: plan.fast },
    { ...plan, architect: { adapter: "agy", enabled: ["agy"] } },
    { ...plan, architect: { adapter: "claude", enabled: ["codex"] } },
    {
      ...plan,
      architect: { ...plan.architect, efforts: { claude: "invalid" } },
    },
    { ...plan, fast: { ...plan.fast, baseUrl: "http://example.org" } },
    { ...plan, web: { enabled: true, listen: "0.0.0.0:1234" } },
  ])
    await assert.rejects(setup(data));
  assert.match(cli(plan, 0, "--check"), /create config.json/);
  assert.ok(!existsSync(file));
  cli(plan, 0);
  assert.equal(config(file).models?.fast.model, "route");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.match(cli(plan, 0), /up to date/);
  assert.ok(!existsSync(state));
});

test("a local key is never in the plan, preview or JSON, and prior credentials and advanced settings survive", async (t) => {
  const { file, dir, setup, policy } = fixture(t);
  const old = {
    ...plan,
    language: undefined,
    fast: undefined,
    timeoutMs: 500,
    ui: { messageMarkerColor: "#aa1133" },
    models: {
      fast: { ...plan.fast, contextWindow: 32000 },
      reasoning: { ...plan.fast, model: "other" },
    },
    architect: {
      ...plan.architect,
      enabled: ["claude", "codex"],
      homes: { codex: "/srv/codex" },
      idleTimeout: "12m",
      model: "old-model",
    },
    executors: { work: { command: "/bin/true", args: [] } },
  };
  const original = JSON.stringify(old);
  writeFileSync(file, original);
  const path = join(dir, "credentials.env");
  writeFileSync(path, "OLD=PRIVATE", { mode: 0o600 });
  writeFileSync(policy, "# keep comments\nassignments: {}\n");
  const { changes } = await setup(
    { ...plan, language: "zh-CN" },
    "PRIVATE #new key",
  );
  assert.doesNotMatch(JSON.stringify(changes.summary()), /PRIVATE/);
  changes.commit();
  assert.equal(
    readFileSync(policy, "utf8"),
    "# keep comments\nassignments: {}\n",
  );
  const loaded = config(file);
  assert.equal(loaded.models?.fast.key(), "PRIVATE #new key");
  assert.equal(loaded.models?.fast.contextWindow, 32000);
  assert.equal(loaded.models?.reasoning?.model, "other");
  assert.equal(loaded.ui?.messageMarkerColor, "#aa1133");
  assert.equal(loaded.architect.idleTimeout, "12m");
  assert.equal(loaded.architect.models?.claude, "old-model");
  // The plan leaves this architect out, and its home with it.
  assert.equal(loaded.architect.homes, undefined);
  assert.equal(loaded.timeoutMs, 500);
  assert.doesNotMatch(readFileSync(file, "utf8"), /PRIVATE/);
  assert.match(readFileSync(path, "utf8"), /^OLD=PRIVATE\n/);
  const backups = readdirSync(dir).filter((x) => x.includes(".bak-"));
  assert.equal(backups.length, 2);
  for (const backup of backups)
    assert.equal(statSync(join(dir, backup)).mode & 0o777, 0o600);
  assert.equal(
    readFileSync(
      join(
        dir,
        backups.find((x) => x.startsWith("config"))!,
      ),
      "utf8",
    ),
    original,
  );
});

test("private Pi aliases and bounded routing templates are validated without altering a personal profile", async (t) => {
  const { file, dir, state, setup, policy } = fixture(t);
  const pi = join(dir, "pi");
  writeFileSync(
    pi,
    '#!/bin/sh\nif [ "$1" = --version ]; then echo 1.9.1; else echo "--session --session-id --session-dir --agent-dir --model --thinking --extension --no-tools --print --offline --no-approve --no-skills --no-context-files --no-prompt-templates --no-extensions --no-mcp --no-session --append-system-prompt"; fi\n',
    { mode: 0o700 },
  );
  const executor = {
    alias: "worker",
    adapter: "pi",
    runtime: "system",
    provider: "fixture",
    model: "chosen",
  };
  const delegation = {
    mode: "balanced",
    executor: "worker",
    effortRange: { min: "low", standard: "medium", max: "high" },
  };
  const bad = {
    ...delegation,
    effortRange: { min: "max", standard: "high", max: "low" },
  };
  await assert.rejects(setup({ ...plan, executor, delegation: bad }), /bounds/);
  assert.ok(!existsSync(state));
  const first = await setup({ ...plan, executor, delegation });
  first.changes.commit();
  const cfg = config(file);
  assert.equal(cfg.executors.worker.runtime, pi);
  assert.equal(readiness(cfg, state).ready, true);
  const policyFile = loadPolicy(cfg);
  const targets = policyFile.policy.targets;
  assert.equal(policyFile.policy.required, false);
  assert.equal(
    typeof targets.code === "object" && targets.code.maxComplexity,
    "standard",
  );
  assert.equal(
    typeof targets["complex-code"] === "object" &&
      targets["complex-code"].maxComplexity,
    "complex",
  );
  assert.equal(
    typeof targets.test === "object" && targets.test.maxComplexity,
    "routine",
  );
  assert.deepEqual(
    policyFile.routing.platforms.primary.effortRanges?.work,
    delegation.effortRange,
  );
  const settings = join(state, "executors/pi/worker/settings.json");
  assert.equal(
    JSON.parse(readFileSync(settings, "utf8")).defaultModel,
    "chosen",
  );
  assert.equal(statSync(settings).mode & 0o777, 0o600);
  assert.equal(
    (await setup({ ...plan, executor, delegation })).changes.summary().length,
    0,
  );
  await assert.rejects(
    setup({ executor: { ...executor, model: "different" } }),
    /different provider/,
  );
  await assert.rejects(
    setup({ executor: { ...executor, runtime: "/bin/true" } }),
    /binding/,
  );
  assert.equal(existsSync(join(dir, ".pi")), false);
  writeFileSync(policy, "# handmade\nassignments: {}\n");
  await assert.rejects(setup({ delegation }), /preserved/);
  (await setup({ delegation: { mode: "off" } })).changes.commit();
  assert.equal(config(file).modules?.delegation?.enabled, false);
  (await setup({ delegation: { mode: "existing" } })).changes.commit();
  assert.equal(readFileSync(policy, "utf8"), "# handmade\nassignments: {}\n");
});

test("commands require a real executable and explicit assignment, disabled delegation preserves the policy", async (t) => {
  const { setup, file, policy } = fixture(t);
  const executor = {
    alias: "build",
    adapter: "command",
    command: "/bin/true",
    args: [],
  };
  await assert.rejects(
    setup({ ...plan, executor: { ...executor, command: "relative" } }),
    /executable/,
  );
  (await setup({ ...plan, executor })).changes.commit();
  assert.equal(existsSync(policy), false);
  (
    await setup({ delegation: { mode: "required", executor: "build" } })
  ).changes.commit();
  assert.equal(loadPolicy(config(file)).policy.required, true);
  await assert.rejects(
    setup({ delegation: { mode: "balanced", executor: "missing" } }),
    /usable/,
  );
});

test("review detects concurrent edits and unsafe configuration links", async (t) => {
  const { setup, file, dir } = fixture(t);
  const pending = await setup(plan);
  writeFileSync(file, "{}");
  assert.throws(() => pending.changes.commit(), /changed/);
  assert.equal(readFileSync(file, "utf8"), "{}");
  const other = join(dir, "other");
  symlinkSync(file, other);
  assert.throws(() => snapshot(other), /Cannot read/);
  writeFileSync(file, '{"PRIVATE"');
  assert.throws(() => snapshot(file), /Invalid existing JSON/);
  mkdirSync(join(dir, ".setup.lock"));
  const changes = new Changes(file);
  changes.set(file, "config.json", "{}");
  assert.throws(() => changes.commit(), /in progress/);
});

test("an interrupted settings switch restores previous files and removes new private settings", (t) => {
  const { file, dir, policy } = fixture(t);
  const secret = join(dir, "credentials.env");
  writeFileSync(file, "initial");
  writeFileSync(policy, "old");
  const changes = new Changes(file);
  changes.set(file, "config.json", "new-json");
  changes.set(policy, "delegation.yaml", "new-yaml");
  changes.set(secret, "credentials.env", "new-secret", true);
  const rename = fs.renameSync;
  fs.renameSync = (a, b) => {
    if (b === file) throw Error("simulated failure");
    return rename(a, b);
  };
  syncBuiltinESMExports();
  try {
    assert.throws(() => changes.commit(), /simulated/);
  } finally {
    fs.renameSync = rename;
    syncBuiltinESMExports();
  }
  assert.equal(readFileSync(file, "utf8"), "initial");
  assert.equal(readFileSync(policy, "utf8"), "old");
  assert.ok(!existsSync(secret));
  assert.ok(!existsSync(join(dir, ".setup.lock")));
});
