import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Run } from "../src/core/db.ts";
import {
  digest,
  readState,
  saveState,
} from "../src/modules/executor-routing/state.ts";

test("schema 6 preserves fixed child bindings and architect quota when executor state is added", async () => {
  const root = mkdtempSync(join(tmpdir(), "aeolus-upgrade-"));
  process.env.AEOLUS_HOME = root;
  const { Store } = await import("../src/core/db.ts");
  let store = new Store();
  const restart = () => {
    store.db.exec("DELETE FROM owner");
    store.db.close();
    store = new Store();
  };
  const parent: Run = {
    id: "run",
    subject: "project",
    status: "delegated",
    text: "Implement the change",
    child: "child",
    policy: {
      required: false,
      instructions: "Delegate",
      targets: { code: "fixed" },
    },
  };
  const child: Run = {
    id: "child",
    parent: "run",
    subject: "project",
    text: "Change a file",
    status: "queued",
    category: "code",
    executor: "fixed",
    executorBinding: "original",
    executorSession: "private",
  };
  try {
    store.db.exec("DROP TABLE executor_state; PRAGMA user_version=6");
    store.put("runs", parent);
    store.put("runs", child);
    const quota = JSON.stringify({ checkedAt: 123, state: "available" });
    store.db
      .prepare("INSERT INTO quota_state VALUES(?,?)")
      .run("shared", quota);
    restart();
    assert.equal(
      store.db.prepare("PRAGMA user_version").get()?.user_version,
      7,
    );
    assert.equal(readState(store, "account:shared"), undefined);
    const sample = { items: [], next: 321 };
    saveState(store, "account:shared", sample);
    restart();
    assert.deepEqual(readState(store, "account:shared"), sample);
    assert.equal(
      store.db
        .prepare("SELECT body FROM quota_state WHERE adapter=?")
        .get("shared")?.body,
      quota,
    );
    assert.deepEqual(store.run(parent.id), parent);
    assert.deepEqual(store.run(child.id), child);
  } finally {
    if (store.db.isOpen) store.db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("legacy model strings keep their captured route revision", async () => {
  const { configuration } =
    await import("../src/modules/executor-routing/config.ts");
  const revision = (code: unknown) =>
    digest(
      configuration(
        {
          platforms: {
            primary: {
              executor: "worker",
              models: { code, small: "local-two" },
            },
          },
          routes: { development: { priority: ["primary"] } },
        },
        "/test",
        { worker: { adapter: "pi" } },
      ),
    );
  // Captured from the string-only configuration before per-model effort.
  const old =
    "15b00c27bd7413bca01be0bf45eab8d25d41569167fecc7464ec0333481b0198";
  assert.equal(revision("local"), old);
  assert.equal(revision({ id: "local" }), old);
  assert.notEqual(revision({ id: "local", effort: "high" }), old);
});
