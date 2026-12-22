import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Run, Subject } from "../src/core/db.ts";
test("an uncertain launch still holds its workspace and expired workers require review", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ae-life-"));
  process.env.AEOLUS_HOME = join(dir, "private");
  process.env.AEOLUS_CONFIG = join(dir, "config", "config.json");
  mkdirSync(dir + "/private/workers", { recursive: true });
  mkdirSync(dir + "/nested");
  const { Store } = await import("../src/core/db.ts");
  const { testDispatcher } = await import("./runtime.ts");
  const { config, id } = await import("../src/core/config.ts");
  const db = new Store();
  t.after(() => {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const cfg = config();
  const d = testDispatcher(db, cfg);
  const subject = (cwd: string): Subject => ({
    id: id(),
    title: "a",
    cwd,
    key: cwd,
    adapter: "claude",
    resume: false,
    turns: 0,
    session: id(),
  });
  const a = subject(dir),
    b = subject(dir + "/nested");
  db.create(a);
  db.create(b);
  const first = db.enqueue(a, "first"),
    second = db.enqueue(b, "second");
  d.start = (r: Run) => {
    r.attempt = id();
    db.put("runs", r);
    throw Error("interrupted after intent");
  };
  d.tick();
  assert.equal(db.run(first.runId).status, "uncertain");
  assert.equal(db.run(second.runId).status, "queued");
  const blocked = db.snapshot().runs[1];
  assert("blockedBy" in blocked);
  assert.deepEqual(blocked.blockedBy, [first.runId]);
  assert.equal(blocked.blockedReason, "uncertain");
  d.action("/v1/runs/" + first.runId + "/resolve", { confirmStopped: true });
  d.tick();
  assert.equal(db.run(second.runId).status, "uncertain");
  const x = subject("/elsewhere");
  db.create(x);
  const other = db.enqueue(x, "other");
  d.tick();
  assert.equal(db.run(other.runId).status, "uncertain");
  const queued = db.enqueue(a, "ordinary");
  const backup = db.run(queued.runId);
  backup.parent = other.runId;
  db.put("runs", backup);
  d.tick();
  assert.equal(db.run(queued.runId).status, "queued");
  const r = { ...backup, attempt: id(), status: "running" as const };
  db.put("runs", r);
  const attempt = { id: r.attempt, started: 0 };
  db.put("attempts", attempt);
  const base = join(dir, "private", "workers", r.attempt);
  writeFileSync(
    base + ".done",
    JSON.stringify({ result: "error", error: "failed" }),
  );
  d.observe(r);
  assert.equal(db.run(r.id).status, "failed");
});
