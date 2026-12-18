import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { setImmediate as flush } from "node:timers/promises";
import type { Quota } from "../src/contracts/quota.ts";
import type { ArchitectModule } from "../src/contracts/architect.ts";
import type { Config } from "../src/core/config.ts";
import type { Run, Subject } from "../src/core/db.ts";

const home = mkdtempSync("/tmp/ae-availability-");
process.env.AEOLUS_HOME = home;
afterEach(() => rmSync(home + "/state.sqlite", { force: true }));
after(() => rmSync(home, { recursive: true, force: true }));
const { Store } = await import("../src/core/db.ts");
const { Architects } = await import("../src/modules/architects/index.ts");
const { Quotas } = await import("../src/modules/quota/index.ts");
const { Handoffs } = await import("../src/modules/handoff/index.ts");
const { testDispatcher } = await import("./runtime.ts");
const cfg: Config = {
  dir: home,
  executors: {},
  architect: {
    adapter: "claude",
    enabled: ["claude", "codex"],
    autoHandoff: true,
  },
};
const sample = (state: Quota["state"], usedPercent?: number): Quota => ({
  state,
  checkedAt: Date.now(),
  windows: usedPercent === undefined ? [] : [{ minutes: 300, usedPercent }],
});
function clients(readQuota: ArchitectModule["readQuota"], safe = true) {
  const module = (id: string): ArchitectModule => ({
    id,
    capabilities: { resume: true, liveAppend: true },
    open: () => {
      throw Error("Unexpected launch");
    },
    concurrentQuota: safe ? true : undefined,
    readQuota,
  });
  return new Architects(
    ["claude", "codex", "third"].map((id) => [id, () => module(id)] as const),
  );
}
function close(db: InstanceType<typeof Store>) {
  db.db.exec("DELETE FROM owner");
  db.db.close();
}
function project(): Subject {
  const cwd = mkdtempSync(home + "/checkout-");
  return {
    id: crypto.randomUUID(),
    title: "Test",
    session: crypto.randomUUID(),
    adapter: "claude",
    turns: 0,
    resume: false,
    key: cwd,
    cwd,
  };
}
const demand = (q: InstanceType<typeof Quotas>) =>
  q.refresh(cfg, "codex", false, {});

test("active queries require a safe reader, share the deadline and back off only on failed reads", async (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const reads: AbortSignal[] = [];
  const read: ArchitectModule["readQuota"] = async (_, signal) => {
    reads.push(signal);
    return new Promise(() => {});
  };
  const unsafe = new Quotas(() => true, clients(read, false));
  await demand(unsafe);
  const q = new Quotas(() => true, clients(read));
  await unsafe.refresh(cfg);
  await unsafe.refresh(cfg, undefined, true);
  assert.equal(reads.length, 0);
  const pending = Promise.all([
    demand(q),
    q.refresh(cfg, "codex"),
    q.refresh(cfg, "codex", true),
  ]);
  assert.equal(reads.length, 1);
  now += 16000;
  t.mock.timers.tick(16000);
  await pending;
  assert(reads[0].aborted);
  const check = now + 60000;
  assert.equal(q.retryAt("codex"), check);
  now++;
  q.observe("codex", sample("unknown", 23));
  await demand(q);
  assert.equal(reads.length, 1);
  assert.equal(q.retryAt("codex"), check);
  now = check;
  const again = demand(q);
  assert.equal(reads.length, 2);
  q.stop();
  await again;
  assert(reads[1].aborted);
  assert.equal(q.retryAt("codex"), check);
});

test("late availability survives a partial report but cannot replace a denial or a changed account", async (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  for (const change of ["partial", "earlier", "exhausted", "account"]) {
    const barrier = Promise.withResolvers<Quota>();
    const q = new Quotas(
      () => true,
      clients(() => barrier.promise),
    );
    const scoped = (scope: string, value: Quota) => ({
      ...value,
      accountScope: scope,
    });
    q.record("codex", scoped("first", sample("available", 5)));
    now += 61000;
    const checking = demand(q);
    now++;
    q.observe(
      "codex",
      scoped(
        change === "account" ? "second" : "first",
        sample(change === "exhausted" ? "exhausted" : "unknown", 79),
      ),
    );
    now++;
    barrier.resolve(
      scoped("first", {
        ...sample("available", 10),
        checkedAt: change === "earlier" ? now - 2 : now,
      }),
    );
    await checking;
    const current = q.current("codex");
    assert.equal(
      current.state,
      change === "account"
        ? "unknown"
        : change === "exhausted"
          ? "exhausted"
          : "available",
    );
    assert.equal(current.windows[0].usedPercent, 79);
    assert(!("accountScope" in current));
    if (change === "exhausted") {
      q.observe("codex", scoped("first", sample("unknown", 82)));
      assert(q.blocked("codex"));
      q.observe("codex", { ...sample("available"), checkedAt: now - 4 });
      assert(q.blocked("codex"));
    }
  }
});

test("legacy window backoff cannot suppress a required read and restart retains real failure deadlines", async (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  let db = new Store();
  let count = 0;
  const catalog = clients(async () => {
    count++;
    throw Error("disconnected");
  });
  try {
    const old = {
      sample: sample("unknown", 37),
      failures: 5,
      retryAt: now + 900000,
    };
    db.db
      .prepare("INSERT INTO quota_state VALUES(?,?)")
      .run("codex", JSON.stringify(old));
    let q = new Quotas(() => true, catalog, db);
    now++;
    await demand(q);
    assert.equal(count, 1);
    const retry = now + 60000;
    assert.equal(q.retryAt("codex"), retry);
    close(db);
    db = new Store();
    q = new Quotas(() => true, catalog, db);
    now++;
    q.observe("codex", sample("unknown", 42));
    await demand(q);
    assert.equal(count, 1);
    assert.equal(q.retryAt("codex"), retry);
    now = retry;
    await demand(q);
    assert.equal(count, 2);
    assert.equal(q.retryAt("codex"), now + 120000);
  } finally {
    close(db);
  }
});

for (const mode of ["resume", "changed", "cancel", "disabled"])
  test(
    "unknown preflight survives restart and checks " +
      mode +
      " before releasing work",
    async (t) => {
      let now = 1700000000000;
      t.mock.method(Date, "now", () => now);
      let count = 0;
      const barrier = Promise.withResolvers<Quota>();
      const catalog = clients(async () =>
        ++count === 1 ? sample("unknown", 4) : barrier.promise,
      );
      let db = new Store();
      function connect() {
        const d = testDispatcher(db, cfg);
        d.handoffs = new Handoffs(catalog);
        d.quotas = new Quotas((id) => id === "codex", catalog, db);
        return d;
      }
      try {
        let d = connect();
        const s = project();
        db.create(s);
        d.quotas.record("claude", {
          ...sample("exhausted"),
          windows: [{ resetsAt: now / 1000 + 900 }],
        });
        const { runId } = db.enqueue(s, "test", true);
        d.tick();
        await flush();
        d.tick();
        const wait = db.run(runId);
        assert.equal(wait.status, "waiting_quota");
        assert.equal(wait.quotaWait?.availability, "unknown");
        assert.equal(wait.quotaWait?.checkAt, now + 60000);
        assert.equal(wait.attempt, undefined);
        assert.equal(
          db
            .snapshot()
            .entries.filter(
              (e) =>
                e.subject === s.id &&
                e.text.includes("Waiting for architect availability"),
            ).length,
          1,
        );
        d.quotas.stop();
        close(db);
        db = new Store();
        d = connect();
        assert(d.quotas.blocked("claude"));
        now += 59999;
        d.quotas.observe("codex", sample("unknown", 35));
        d.tick();
        await flush();
        d.tick();
        assert.equal(count, 1);
        now++;
        d.tick();
        d.tick();
        await flush();
        assert.equal(count, 2);
        if (mode === "cancel") d.action("/v1/runs/" + runId + "/cancel", {});
        if (mode === "changed") writeFileSync(s.cwd + "/edit", "new");
        if (mode === "disabled")
          d.cfg = {
            ...cfg,
            architect: { ...cfg.architect, autoHandoff: false },
          };
        barrier.resolve(sample("available"));
        await flush();
        if (mode === "resume") {
          const starts: string[] = [];
          t.mock.method(d, "start", (r: Run, owner: Subject) => {
            if (!d.handoffs.prepare(db, d.cfg, d.quotas, owner, r)) return;
            starts.push(r.id);
            db.put("runs", { ...r, status: "completed" });
          });
          d.tick();
          d.tick();
          assert.deepEqual(starts, [runId]);
          assert.equal(db.subject(s.id).adapter, "codex");
          assert.equal(
            db.snapshot().entries.filter((e) => e.role === "Architect handoff")
              .length,
            1,
          );
        } else {
          d.tick();
          assert.equal(db.subject(s.id).adapter, "claude");
          assert.equal(
            db.run(runId).status,
            mode === "changed"
              ? "waiting"
              : mode === "cancel"
                ? "cancelled"
                : "waiting_quota",
          );
          assert.equal(db.run(runId).attempt, undefined);
        }
        assert.equal(
          db
            .snapshot()
            .entries.filter((e) => e.role === "You" && e.subject === s.id)
            .length,
          1,
        );
        assert.equal(count, 2);
      } finally {
        close(db);
      }
    },
  );

test("confirmed capacity skips an unproven busy client and setup problems stay visible", async (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  let count = 0;
  const db = new Store();
  try {
    const catalog = clients(async () => {
      count++;
      return { ...sample("unknown"), setupRequired: true };
    });
    const h = new Handoffs(catalog);
    const q = new Quotas(() => true, catalog);
    q.record("claude", sample("exhausted"));
    q.record("third", sample("available"));
    const s = project();
    db.create(s);
    const r = db.run(db.enqueue(s, "test").runId);
    assert(
      h.prepare(
        db,
        {
          ...cfg,
          architect: {
            ...cfg.architect,
            enabled: ["claude", "codex", "third"],
          },
        },
        q,
        s,
        r,
      ),
    );
    assert.equal(s.adapter, "third");
    assert.equal(count, 0);
    const next = project();
    db.create(next);
    const wait = db.run(db.enqueue(next, "test").runId);
    assert(!h.prepare(db, cfg, q, next, wait));
    await flush();
    now++;
    assert(!h.prepare(db, cfg, q, next, wait));
    assert.equal(count, 1);
    assert.equal(db.run(wait.id).quotaWait?.availability, "setup");
  } finally {
    close(db);
  }
});

test("a partial group report cannot renew another pool or clear its block", (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  const q = new Quotas();
  const group = (id: string, state: Quota["state"], used: number) => ({
    ...sample(state, used),
    id,
    name: id,
  });
  q.record("agy", {
    ...sample("unknown"),
    groups: [group("gemini", "available", 30), group("3p", "exhausted", 100)],
  });
  now += 30000;
  q.observe("agy", {
    ...sample("unknown"),
    groups: [group("gemini", "unknown", 40)],
  });
  assert.equal(q.current("agy", "gemini").windows[0].usedPercent, 40);
  assert.equal(q.current("agy", "gemini").checkedAt, now - 30000);
  assert.equal(q.current("agy", "3p").windows[0].usedPercent, 100);
  now += 30000;
  assert.equal(q.current("agy", "gemini").state, "unknown");
  assert(q.blocked("agy", "3p"));
});

test("busy panel reads recheck reset, back off on failure and require positive recovery", async (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  let reads = 0;
  const q = new Quotas(
    () => true,
    clients(async () => {
      if (++reads === 1) throw Error("offline");
      return sample("available", 0);
    }),
  );
  const blocked = sample("exhausted", 100);
  blocked.windows[0].resetsAt = now / 1000 + 60;
  q.observe("codex", blocked);
  const poll = () => q.refresh(cfg, "codex", true);
  now += 59999;
  await poll();
  assert.equal(reads, 0);
  now++;
  const { codex } = await poll();
  assert.equal(codex.state, "unknown");
  assert.equal(codex.checkedAt, blocked.checkedAt);
  assert(q.blocked("codex"));
  now++;
  await poll();
  assert.equal(reads, 1);
  await q.refresh(cfg, "codex");
  assert.equal(reads, 2);
  assert(!q.blocked("codex"));
  assert.equal(q.current("codex").state, "available");
});

test("an empty probe cannot erase scoped windows or authorize a launch", (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  const q = new Quotas();
  const original = { ...sample("available", 42), accountScope: "first" };
  q.record("codex", original);
  for (const elapsed of [1, 61000, 900000]) {
    now += elapsed;
    q.record("codex", sample("unknown"));
    assert.deepEqual(q.current("codex"), {
      state: "unknown",
      checkedAt: original.checkedAt,
      windows: original.windows,
    });
  }
  now++;
  q.record("codex", { ...sample("unknown"), accountScope: "second" });
  assert.deepEqual(q.current("codex").windows, []);
  now++;
  q.record("codex", { ...sample("exhausted", 100), accountScope: "second" });
  now++;
  q.record("codex", sample("unknown"));
  assert(q.blocked("codex"));
  assert.equal(q.current("codex").windows[0].usedPercent, 100);
  now++;
  q.record("codex", { ...sample("unknown"), setupRequired: true });
  assert.deepEqual(q.current("codex").windows, []);
  assert(q.needsSetup("codex"));
});
