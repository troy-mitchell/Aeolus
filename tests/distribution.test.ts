import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { promisify } from "node:util";
import { entry, nodeCommand, packaged } from "../src/core/runtime.ts";
import { outputDigest } from "../src/core/web-client.ts";
import { freeAddress } from "./client-fixture.ts";

const exec = promisify(execFile);
test(
  "packaging refuses unrelated files and corrupt cached inputs before extraction",
  {
    skip:
      process.platform !== "linux" || process.arch !== "x64"
        ? "Linux x86_64 only"
        : false,
  },
  async (t) => {
    const tmp = mkdtempSync(join(tmpdir(), "ae build-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    const out = join(tmp, "artifacts");
    const build = (path: string) =>
      exec("scripts/distribution/build.sh", [path], {
        env: { ...process.env, AEOLUS_BUILD_CACHE: tmp },
      });
    for (const line of readFileSync("scripts/distribution/inputs.tsv", "utf8")
      .trim()
      .split("\n")) {
      if (line.startsWith("#")) continue;
      const [, name] = line.split(/\s+/);
      writeFileSync(join(tmp, name), "corrupt");
    }
    await assert.rejects(build(tmp), /must be empty/);
    await assert.rejects(build(out), /checksum did NOT match/);
    assert.deepEqual(readdirSync(out), []);
  },
);

test("entry points follow the parent module, including paths with spaces", () => {
  assert.equal(packaged, false);
  assert.equal(nodeCommand, process.execPath);
  for (const suffix of ["ts", "js"]) {
    const parent = pathToFileURL("/example.ts 1/#/app." + suffix);
    assert.equal(
      entry(parent.href, "./worker.ts"),
      "/example.ts 1/#/worker." + suffix,
    );
  }
});

test("emitted CLI starts the matching daemon and terminal without Git or Cargo", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ae dist-"));
  const home = join(root, "state");
  const app = join(root, "app");
  const bin = join(root, "runtime");
  const cli = (...args: string[]) =>
    exec(process.execPath, [join(app, "cli/main.js"), ...args], {
      cwd: tmpdir(),
      env: { HOME: root, AEOLUS_HOME: home, PATH: bin },
      timeout: 12000,
    });
  t.after(async () => {
    await cli("daemon", "stop").catch(() => {});
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, "node"));
  symlinkSync(resolve("node_modules"), join(root, "node_modules"));
  const version = "1.2.3-dev";
  const info = { version, commit: "abcdef01".repeat(5) };
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ type: "module", version }),
  );
  const manifest = join(root, "build-info.json");
  writeFileSync(manifest, JSON.stringify(info));
  await exec(process.execPath, [
    resolve("node_modules/typescript/bin/tsc"),
    "-p",
    "scripts/distribution",
    "--outDir",
    app,
  ]).catch((e) => {
    throw Error(e.stdout + e.stderr);
  });
  assert.equal((await cli("-V")).stdout, "aeolus 1.2.3-dev (abcdef0)\n");
  await assert.rejects(cli("tui", "--debug"), /source checkout/);
  writeFileSync(
    join(bin, "aeolus-tui"),
    '#!/bin/sh\nprintf "%s" "$AEOLUS_SOCKET"\n',
    { mode: 0o700 },
  );
  assert.equal((await cli("tui")).stdout, join(home, "aeolusd.sock"));
  assert.deepEqual(JSON.parse((await cli("daemon", "status")).stdout), {
    ok: true,
    version,
    commit: "abcdef0",
    dirty: false,
  });
  await cli("daemon", "stop");
  // Only a checkout has sources to compare the browser client with. The
  // emitted app/ directory must not pass for them.
  mkdirSync(join(root, ".config/aeolus"), { recursive: true });
  writeFileSync(
    join(root, ".config/aeolus/config.json"),
    JSON.stringify({ web: { enabled: true } }),
  );
  // It has no sources either, so it serves what it contains and builds nothing.
  const listen = await freeAddress();
  copyFileSync("LICENSE", join(root, "LICENSE"));
  writeFileSync(
    join(root, ".config/aeolus/config.json"),
    JSON.stringify({ web: { enabled: true, listen } }),
  );
  const client = async () =>
    JSON.parse((await cli("web", "status", "--json")).stdout).client;
  assert.equal((await cli("daemon", "start")).stderr, "");
  const { state, reason, action } = await client();
  assert.deepEqual([state, action], ["missing", undefined]);
  assert.match(reason, /Reinstall Aeolus/);
  const install = (code: string) => {
    mkdirSync(join(root, "web"), { recursive: true });
    writeFileSync(
      join(root, "web/index.html"),
      '<script src="/a.js"></script>',
    );
    writeFileSync(join(root, "web/a.js"), code);
    const inputs = createHash("sha256").update(code).digest("hex");
    const outputs = outputDigest(join(root, "web"));
    writeFileSync(
      join(root, "web/build.json"),
      JSON.stringify({ inputs, outputs }),
    );
  };
  install("first");
  assert.equal((await cli("daemon", "restart")).stderr, "");
  assert.equal((await client()).state, "current");
  // An update replaces the files below the running daemon.
  install("second");
  assert.equal((await client()).state, "restart");
  await cli("daemon", "restart");
  assert.equal((await client()).state, "current");
  await cli("daemon", "stop");

  const { stdout } = await cli("doctor", "--json").catch((e) => e);
  const ids = JSON.parse(stdout).checks.map((c: { id: string }) => c.id);
  assert(ids.includes("web") && !ids.includes("web.client"), String(ids));
  for (const bad of [
    { ...info, version: "other" },
    { ...info, commit: "not-a-commit" },
  ]) {
    writeFileSync(manifest, JSON.stringify(bad));
    await assert.rejects(cli("--version"), /Invalid build metadata/);
  }
});
