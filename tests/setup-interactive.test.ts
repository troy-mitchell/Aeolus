import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

test("first run, resume, hidden input, back, cancellation and language change through a real PTY", () => {
  const result = spawnSync(
    "python3",
    ["tests/setup-terminal.py", process.execPath, resolve("bin/aeolus")],
    {
      encoding: "utf8",
      timeout: 55000,
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /terminal scenarios passed/);
});

test("interactive setup never waits for an absent terminal", () => {
  const result = spawnSync(process.execPath, [resolve("bin/aeolus"), "setup"], {
    encoding: "utf8",
    timeout: 8000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /setup --from FILE/);
});
