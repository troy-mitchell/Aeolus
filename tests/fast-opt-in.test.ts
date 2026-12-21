import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("live routing refuses implicit opt-in before reading model settings", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aeolus-opt-in-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "config.json");
  writeFileSync(file, "invalid configuration");
  // Even a broken guard cannot reach a configured provider in this test.
  for (const args of [
    [],
    ["--allow-live=false"],
    ["--allow-live", "extra"],
    ["--follow-ups"],
    ["--management", "fixture"],
    ["--conversation", "fixture"],
    ["--adoption", "fixture"],
    ["--topics", "fixture"],
    ["--paths", "fixture"],
    ["--reports", "fixture"],
    ["--workspace", "fixture"],
    ["--allow-live", "--workspace"],
    ["--allow-live", "--workspace", "--other"],
    ["--allow-live", "--workspace", "fixture", "extra"],
    ["--allow-live", "--reports"],
    ["--allow-live", "--paths"],
    ["--allow-live", "--paths", "--other"],
    ["--allow-live", "--paths", "fixture", "extra"],
    ["--allow-live", "--topics"],
    ["--allow-live", "--topics", "--other"],
    ["--allow-live", "--topics", "fixture", "extra"],
    ["--allow-live", "--adoption"],
    ["--allow-live", "--adoption", "--other"],
    ["--allow-live", "--adoption", "fixture", "extra"],
    ["--allow-live", "--conversation"],
    ["--allow-live", "--conversation", "--other"],
    ["--allow-live", "--conversation", "fixture", "extra"],
    ["--allow-live", "--management"],
    ["--allow-live", "--management", "--other"],
    ["--allow-live", "--management", "fixture", "extra"],
    ["--allow-live", "--follow-ups", "extra"],
  ]) {
    const result = spawnSync(
      process.execPath,
      ["tests/live/fast-routing.ts", ...args],
      {
        encoding: "utf8",
        env: {
          HOME: dir,
          AEOLUS_CONFIG: file,
          AEOLUS_HOME: join(dir, "state"),
        },
      },
    );
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /require explicit permission/);
  }
});

test("a mismatched topic or path model refuses inference and removes its disposable home", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aeolus-mismatch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "config.json");
  writeFileSync(
    file,
    JSON.stringify({
      models: { fast: { model: "fixture", baseUrl: "http://127.0.0.1:1/v1" } },
    }),
  );
  for (const mode of ["--topics", "--paths", "--reports", "--workspace"]) {
    const result = spawnSync(
      process.execPath,
      ["tests/live/fast-routing.ts", "--allow-live", mode, "different"],
      {
        encoding: "utf8",
        env: { HOME: dir, TMPDIR: dir, AEOLUS_CONFIG: file },
        timeout: 15000,
      },
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /differs from the approved one/);
    assert.deepEqual(readdirSync(dir), ["config.json"]);
  }
});
