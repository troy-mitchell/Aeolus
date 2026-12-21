import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, test } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import type { Run, Subject } from "../src/core/db.ts";
import type { Config } from "../src/core/config.ts";
import type { Quota } from "../src/contracts/quota.ts";
import type { Outcome } from "../src/contracts/architect.ts";

const home = mkdtempSync("/tmp/aeolus-terminal-");
process.env.AEOLUS_HOME = home;
mkdirSync(join(home, "workers"));
const { Store } = await import("../src/core/db.ts");
const { Architects } = await import("../src/modules/architects/index.ts");
const { Handoffs } = await import("../src/modules/handoff/index.ts");
const { Quotas } = await import("../src/modules/quota/index.ts");
const { prepare } = await import("../src/modules/sessions/index.ts");
const { history } = await import("../src/modules/sessions/work.ts");
const { base } = await import("../src/control/inputs.ts");
const { testDispatcher } = await import("./runtime.ts");
afterEach(() => rmSync(join(home, "state.sqlite"), { force: true }));
after(() => rmSync(home, { recursive: true, force: true }));

const cfg: Config = {
  dir: home,
  executors: {},
  architect: {
    adapter: "codex",
    enabled: ["codex", "agy"],
    autoHandoff: true,
    priorities: { codex: "high", agy: "low" },
    models: { agy: "gemini-test" },
  },
};
const id = () => crypto.randomUUID();
function sample(state: Quota["state"], reset = 600): Quota {
  return {
    state,
    checkedAt: Date.now(),
    windows: [
      {
        minutes: 300,
        usedPercent: state === "exhausted" ? 100 : 30,
        resetsAt: Math.floor(Date.now() / 1000) + reset,
      },
    ],
  };
}
function groups(
  selected: Quota["state"],
  other: Quota["state"] = "available",
): Quota {
  return {
    ...sample("unknown"),
    groups: [
      { id: "gemini", name: "First", ...sample(selected, 3600) },
      { id: "3p", name: "Second", ...sample(other) },
    ],
  };
}

function fixture() {
  let db = new Store();
  const catalog = new Architects();
  const response = Promise.withResolvers<Quota>();
  let reads = 0;
  catalog.get("agy").readQuota = () => {
    reads++;
    return response.promise;
  };
  function connect() {
    const d = testDispatcher(db, cfg);
    d.handoffs = new Handoffs(catalog);
    d.quotas = new Quotas(() => true, catalog, db);
    return d;
  }
  let d = connect();
  const close = () => {
    d.quotas.stop();
    db.db.exec("DELETE FROM owner");
    db.db.close();
  };
  const restart = () => {
    close();
    db = new Store();
    d = connect();
  };
  const cwd = mkdtempSync(join(home, "project-"));
  const original: Subject = {
    id: id(),
    title: "Example",
    key: cwd,
    cwd,
    session: id(),
    adapter: "codex",
    turns: 0,
    resume: false,
    generation: id(),
    through: 0,
  };
  db.create(original);
  const { runId } = db.enqueue(original, "plan only", true);
  const run = () => db.run(runId);
  const owner = () => db.subject(original.id);
  function deliver(result: Partial<Outcome>, tools = false) {
    const r = run(),
      s = owner(),
      attempt = id();
    const { packet, source } = prepare(db, s, r, attempt, 10000);
    Object.assign(r, {
      attempt,
      status: "running",
      session: s.session,
      generation: s.generation,
      architect: s.adapter,
    });
    db.put("runs", r);
    db.put("attempts", {
      id: attempt,
      run: runId,
      generation: s.generation,
      nativeSession: s.session,
      started: Date.now(),
      request: source,
      packet,
    });
    const file = base(r);
    if (result.exhausted)
      writeFileSync(file + ".quota", JSON.stringify(sample("exhausted")));
    const work = tools
      ? ["started", "succeeded"]
          .map(
            (outcome) =>
              JSON.stringify({
                kind: "tool",
                operation: "op",
                outcome,
                source: outcome,
                text: "read inventory",
              }) + "\n",
          )
          .join("")
      : "";
    if (work) writeFileSync(file + ".work", work);
    writeFileSync(
      file + ".inputs",
      JSON.stringify({ [attempt]: "interrupted" }),
    );
    writeFileSync(
      file + ".done",
      JSON.stringify({
        commandIds: [attempt],
        nativeSession: s.session,
        error: "generation stopped",
        result: "",
        evidenceBytes: Buffer.byteLength(work),
        ...result,
      }),
    );
    d.observe(r);
  }
  const admit = () => d.handoffs.prepare(db, cfg, d.quotas, owner(), run());
  d.quotas.record("agy", groups("available", "exhausted"));
  deliver({ exhausted: true });
  assert(run().handoffPending);
  assert(admit());
  assert.equal(owner().adapter, "agy");
  return {
    get d() {
      return d;
    },
    get db() {
      return db;
    },
    reads: () => reads,
    response,
    deliver,
    admit,
    run,
    owner,
    original,
    close,
    restart,
  };
}

for (const mode of [
  "resume",
  "same",
  "cancel",
  "unknown",
  "other",
  "stale",
  "unconfirmed",
  "missing",
] as const)
  test("terminal failure after a quota transfer: " + mode, async (t) => {
    let now = 1850000000000;
    t.mock.method(Date, "now", () => now);
    const f = fixture();
    t.after(f.close);
    now += 50;
    const at = now;
    f.deliver(
      {
        issue: "generation_failed",
        quotaCheckAt: mode === "missing" ? undefined : at,
        unconfirmed: mode === "unconfirmed",
      },
      mode !== "same",
    );
    const interrupted = f.run();
    if (mode === "unconfirmed" || mode === "missing") {
      assert.equal(f.reads(), 0);
      assert.equal(
        interrupted.status,
        mode === "unconfirmed" ? "uncertain" : "failed",
      );
      return;
    }
    assert.equal(interrupted.status, "running");
    f.d.observe(f.run());
    assert.equal(f.reads(), 1);
    if (mode === "cancel")
      f.d.action("/v1/runs/" + interrupted.id + "/cancel", {});
    now++;
    const q = groups(
      mode === "unknown"
        ? "unknown"
        : mode === "other"
          ? "available"
          : "exhausted",
      mode === "other" ? "exhausted" : "available",
    );
    if (mode === "stale") q.groups![0].checkedAt = at - 1;
    f.response.resolve(q);
    await flush();
    f.d.observe(f.run());
    assert.equal(f.reads(), 1);
    if (
      mode === "cancel" ||
      mode === "unknown" ||
      mode === "other" ||
      mode === "stale"
    ) {
      assert.equal(f.run().status, mode === "cancel" ? "cancelled" : "failed");
      assert(!f.run().handoffPending);
      return;
    }
    assert.equal(f.run().status, "queued");
    assert(f.run().continuation);
    assert(!f.admit());
    assert.equal(f.run().status, "waiting_quota");
    assert.equal(f.run().quotaWait?.checkAt, 1850000600000);
    assert(f.run().quotaWait?.workspace);
    const parked = f.owner().session;
    f.restart();
    f.d.tick();
    assert.equal(f.run().status, "waiting_quota");
    assert.equal(f.d.quotas.current("agy", "3p").state, "available");
    assert(f.d.quotas.blocked("agy", "gemini"));
    assert.equal(f.reads(), 1);
    now += 1000;
    if (mode === "resume") f.d.quotas.record("codex", sample("available"));
    f.d.quotas.record("agy", groups("available"));
    const starts: string[] = [];
    t.mock.method(f.d, "start", (r: Run, s: Subject) => {
      if (!f.d.handoffs.prepare(f.db, cfg, f.d.quotas, s, r)) return;
      starts.push(prepare(f.db, s, r, id(), 10000).prompt);
      f.db.put("runs", { ...r, status: "completed" });
    });
    f.d.tick();
    f.d.tick();
    assert.equal(starts.length, 1);
    assert.equal(
      f.owner().session,
      mode === "resume" ? f.original.session : parked,
    );
    assert.equal(f.run().id, interrupted.id);
    assert.match(starts[0], /Continue the interrupted request/);
    const rows = history(f.db, f.original.id);
    assert.equal(rows.filter((e) => e.kind === "request").length, 1);
    assert.equal(rows.filter((e) => e.kind === "interruption").length, 2);
    if (mode === "resume") {
      assert.match(starts[0], /read inventory/);
      assert.equal(
        rows.filter((e) => e.kind === "tool" && e.outcome === "succeeded")
          .length,
        1,
      );
    }
  });

test("overlapping failures skip a pre-failure lookup and share the next read", async (t) => {
  let now = 1850000000000;
  t.mock.method(Date, "now", () => now);
  const catalog = new Architects();
  const old = Promise.withResolvers<Quota>();
  let calls = 0;
  catalog.get("agy").readQuota = async () =>
    ++calls === 1 ? old.promise : groups("exhausted");
  const q = new Quotas(() => true, catalog);
  const earlier = q.refresh(cfg, "agy");
  now++;
  const checks = [
    q.afterFailure(cfg, "agy", now),
    q.afterFailure(cfg, "agy", now),
  ];
  assert.equal(calls, 1);
  old.resolve(groups("available"));
  await Promise.all([earlier, ...checks]);
  assert.equal(calls, 2);
  assert.equal(q.current("agy", "gemini").state, "exhausted");
});
