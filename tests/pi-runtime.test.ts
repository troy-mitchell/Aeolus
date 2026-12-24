import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import type { Run } from "../src/core/db.ts";
import { commands } from "../src/core/commands.ts";
import { executors } from "../src/modules/executors/index.ts";
import { checkPi, managedPi } from "../src/modules/executors/pi/binary.ts";
import { pi } from "../src/modules/executors/pi/index.ts";
import { probe } from "../src/modules/executors/pi/probe.ts";

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "ae-pi path-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const runtime = join(dir, "pi");
  const script = (contents: string) =>
    writeFileSync(runtime, "#!/bin/sh\n" + contents + "\n", { mode: 0o700 });
  return { dir, runtime, script };
}

test("discovery ignores relative PATH entries, broken links, directories and duplicates", async (t) => {
  const { dir, runtime, script } = fixture(t);
  const other = join(dir, "other");
  mkdirSync(other);
  const managed = join(dir, ".local/lib/aeolus/pi");
  const bin = join(managed, "versions/1/bin");
  mkdirSync(bin, { recursive: true });
  const marker = join(dir, "ran");
  script("touch '" + marker + "'");
  const path = ["", ".", "relative", dir, other].join(":");
  symlinkSync(runtime, join(other, "pi"));
  symlinkSync("versions/1", join(managed, "current"));
  assert.deepEqual(commands("pi", path), [runtime]);
  assert.deepEqual(commands(dir), []);
  assert.equal(managedPi(join(dir, ".local/lib/aeolus")), undefined);
  const selected = join(bin, "pi");
  writeFileSync(selected, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  assert.equal(managedPi(join(dir, ".local/lib/aeolus")), selected);
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [resolve("bin/aeolus"), "pi", "status", "--json"],
    { env: { HOME: dir, PATH: path + ":/usr/bin" } },
  );
  const status = JSON.parse(stdout);
  assert.equal(status.installed[0].path, runtime);
  assert.deepEqual(status.installed.at(-1), {
    source: "managed",
    path: selected,
  });
  assert.deepEqual(status.configured, []);
  assert.equal(existsSync(marker), false);
  chmodSync(runtime, 0o600);
  assert.deepEqual(commands("pi", path), []);
});

test("an explicit Pi compatibility check is isolated, bounded and checks the actual flags", async (t) => {
  const { runtime, script } = fixture(t);
  const flags =
    "--session --session-id --session-dir --agent-dir --model --thinking --extension --no-tools --print --offline --no-approve --no-skills --no-context-files --no-prompt-templates --no-extensions --no-mcp --no-session --append-system-prompt";
  const before = process.env.TEST_PRIVATE;
  t.after(() => {
    if (before === undefined) delete process.env.TEST_PRIVATE;
    else process.env.TEST_PRIVATE = before;
  });
  process.env.TEST_PRIVATE = "not-for-clients";
  function client(help: string) {
    script(
      'test -z "$TEST_PRIVATE" && test "$PWD" = "$HOME" && test "$PI_OFFLINE" = 1 || exit 1\ncase "$1" in --version) echo 1.9.1;; --help) echo "' +
        help +
        '";; *) exit 1;; esac',
    );
  }
  client(flags);
  assert.deepEqual(await checkPi(runtime), {
    status: "compatible",
    version: "1.9.1",
  });
  client(flags.replace("--session ", "--session-old "));
  assert.deepEqual((await checkPi(runtime)).missing, ["session"]);
  script('echo "private:fake"');
  assert.deepEqual(await checkPi(runtime), { status: "unsupported" });
  script("exec /bin/sleep 10");
  assert.deepEqual(await checkPi(runtime, 100), { status: "unavailable" });
  assert.deepEqual(await checkPi("pi"), { status: "unavailable" });
});

test("Pi compatibility allows a cold start but still bounds the version probe", async (t) => {
  const { runtime, script } = fixture(t);
  script('if [ "$1" = --version ]; then echo 1.9.1; else exit 1; fi');
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const slow = checkPi(runtime);
  t.mock.timers.tick(14_999);
  // Reaching --help distinguishes an unsupported client from a timeout.
  assert.deepEqual(await slow, { status: "unsupported", version: "1.9.1" });
  const stuck = checkPi(runtime);
  t.mock.timers.tick(15_000);
  assert.deepEqual(await stuck, { status: "unavailable" });
});

test("a selected binary covers direct, MCP and recovery launches and changes invalidate queued bindings", async (t) => {
  const { runtime, dir, script } = fixture(t);
  const legacy = { adapter: "pi" };
  const options = { ...legacy, runtime };
  const alias = "builder";
  for (const bad of ["pi", "", 1, null, "/x\ny"])
    assert.throws(
      () => executors.get({ ...options, runtime: bad }),
      /absolute/,
    );
  script("exit 1");
  const profile = join(dir, "executors/pi", alias);
  mkdirSync(profile, { recursive: true });
  writeFileSync(
    join(profile, "settings.json"),
    '{"defaultProvider":"service","defaultModel":"example"}',
  );
  const run = { executor: alias, executorSession: "s" } as Run;
  assert.equal(pi.launch(legacy, run, dir).command, "pi");
  assert.equal(pi.launch(options, run, dir).command, runtime);
  assert.equal(
    executors.binding(alias, legacy, dir),
    createHash("sha256")
      .update(
        JSON.stringify([
          alias,
          legacy,
          JSON.stringify(["service/example", null]),
        ]),
      )
      .digest("hex"),
  );
  const old = executors.binding(alias, options, dir);
  const mcp = pi.launch(options, run, dir, {
    cwd: dir,
    root: dir,
    mcp: "/test/mcp",
  });
  assert.equal(mcp.command, "/usr/bin/bwrap");
  assert.equal(mcp.args[mcp.args.indexOf("--") + 1], runtime);
  let checked = false;
  await probe(
    profile,
    "service/example",
    100,
    new AbortController().signal,
    async (_, args) => {
      checked = args[args.indexOf("--") + 1] === runtime;
      return { code: 1, stdout: Buffer.alloc(0) };
    },
    runtime,
  );
  assert.ok(checked);
  renameSync(runtime, runtime + ".old");
  assert.notEqual(executors.binding(alias, options, dir), old);
  script("exit 0");
  assert.notEqual(executors.binding(alias, options, dir), old);
});
