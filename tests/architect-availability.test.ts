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

test("a premature zero keeps the original snapshot across retries and restart", async (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  const trusted = {
    ...sample("available"),
    windows: [
      { minutes: 300, usedPercent: 14, resetsAt: now / 1000 + 300 },
      { minutes: 10080, usedPercent: 49, resetsAt: now / 1000 + 900 },
    ],
  };
  let calls = 0;
  const catalog = clients(async () => {
    calls++;
    return {
      ...sample("available", 0),
      windows: [
        { minutes: 300, usedPercent: 0 },
        { minutes: 10080, usedPercent: 48, resetsAt: now / 1000 + 900 },
      ],
    };
  });
  let db = new Store();
  try {
    let q = new Quotas(undefined, catalog, db);
    q.record("codex", trusted);
    now += 90000;
    await q.refresh(cfg, "codex", true);
    const expected = {
      ...trusted,
      state: "unknown",
      pendingConfirmation: true,
    };
    assert.deepEqual(q.current("codex"), expected);
    assert.equal(q.retryAt("codex"), now + 15000);
    close(db);
    db = new Store();
    q = new Quotas(undefined, catalog, db);
    now += 14999;
    q.observe("codex", sample("unknown"));
    q.observe("codex", {
      ...sample("available"),
      windows: [{ minutes: 10080, usedPercent: 49 }],
    });
    assert.deepEqual(q.current("codex"), expected);
    await q.refresh(cfg, "codex", true);
    assert.equal(calls, 1);
    now++;
    await q.refresh(cfg, "codex", true);
    assert.equal(calls, 2);
    assert.deepEqual(q.current("codex"), expected);
    assert(!q.needsSetup("codex"));
    now++;
    q.record("codex", { ...trusted, checkedAt: now });
    assert.deepEqual(q.current("codex"), { ...trusted, checkedAt: now });
  } finally {
    close(db);
  }
});

test("a zero without a reset can be genuine on first use, reset or account change", (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  const q = new Quotas();
  const trusted = () => ({
    ...sample("exhausted"),
    windows: [{ minutes: 300, usedPercent: 100, resetsAt: now / 1000 + 5 }],
  });
  q.record("new", sample("available", 0));
  assert.equal(q.current("new").state, "available");
  q.record("reset", trusted());
  q.record("changed", { ...trusted(), accountScope: "first" });
  now++;
  q.record("changed", { ...sample("available", 0), accountScope: "second" });
  assert.equal(q.current("changed").state, "available");
  assert(!q.blocked("changed"));
  q.observe("reset", sample("available", 0));
  assert(q.blocked("reset"));
  assert.equal(q.retryAt("reset"), now + 4999);
  now += 4999;
  q.record("reset", sample("available", 0));
  assert(!q.blocked("reset"));
  assert.deepEqual(q.current("reset"), sample("available", 0));
});

test("premature zero readings cannot select a receiver or release model credits", (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  const db = new Store();
  try {
    const catalog = clients(async () => {
      throw Error("unexpected read");
    });
    const h = new Handoffs(catalog);
    const q = new Quotas(undefined, catalog);
    const s = project();
    db.create(s);
    const r = db.run(db.enqueue(s, "test").runId);
    q.record("claude", sample("exhausted"));
    q.record("codex", {
      ...sample("available"),
      windows: [{ minutes: 300, usedPercent: 5, resetsAt: now / 1000 + 120 }],
    });
    now++;
    q.record("codex", {
      ...sample("unknown"),
      creditLimit: { model: "other", checkedAt: now },
    });
    now++;
    q.record("codex", {
      ...sample("available", 0),
      usageCredits: { state: "available", checkedAt: now },
    });
    assert(q.credit("codex", "credits:other"));
    assert(!h.prepare(db, cfg, q, s, r));
    assert.equal(s.adapter, "claude");
    assert.equal(db.run(r.id).quotaWait?.checkAt, now + 15000);
    now += 15000;
    q.record("codex", sample("available", 6));
    assert(h.prepare(db, cfg, q, s, r));
    assert.equal(s.adapter, "codex");
  } finally {
    close(db);
  }
});

test("premature zero readings stay isolated within the affected group", (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  const q = new Quotas();
  const group = (id: string, usedPercent: number) => ({
    ...sample("available"),
    id,
    name: id,
    windows: [
      {
        minutes: 1440,
        usedPercent,
        resetsAt: usedPercent ? now / 1000 + 90 : undefined,
      },
    ],
  });
  q.record("client", {
    ...sample("available"),
    groups: [group("a", 35), group("b", 12)],
  });
  now++;
  q.record("client", {
    ...sample("available"),
    groups: [group("b", 15), group("a", 0)],
  });
  assert.equal(q.current("client").state, "unknown");
  assert(q.current("client", "a").pendingConfirmation);
  assert.equal(q.current("client", "a").windows[0].usedPercent, 35);
  assert.equal(q.current("client", "b").state, "available");
  assert(!q.current("client", "b").pendingConfirmation);
  assert.equal(q.current("client", "b").windows[0].usedPercent, 15);
});

test("a premature zero stream event does not suppress a concurrent confirming read", async (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  const barrier = Promise.withResolvers<Quota>();
  const q = new Quotas(
    () => true,
    clients(() => barrier.promise),
  );
  const trusted = {
    ...sample("available"),
    windows: [{ minutes: 300, usedPercent: 22, resetsAt: now / 1000 + 600 }],
  };
  q.record("codex", trusted);
  now += 61000;
  const read = demand(q);
  now++;
  q.observe("codex", sample("available", 0));
  assert(q.current("codex").pendingConfirmation);
  now++;
  barrier.resolve(sample("available", 23));
  await read;
  assert.equal(q.current("codex").state, "available");
  assert.equal(q.current("codex").windows[0].usedPercent, 23);
});
test("sparse denials preserve sibling balances for display only across restart", (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  const db = new Store();
  try {
    const catalog = clients(async () => {
      throw Error("unexpected query");
    });
    let q = new Quotas(undefined, catalog, db);
    const checkedAt = now;
    const weekly = now / 1000 + 3600;
    q.record("claude", {
      ...sample("available"),
      accountScope: "same",
      windows: [
        { minutes: 300, usedPercent: 99, resetsAt: now / 1000 + 300 },
        { minutes: 10080, usedPercent: 31.125, resetsAt: weekly },
      ],
    });
    now += 90000;
    const blocked = {
      ...sample("exhausted"),
      accountScope: "same",
      windows: [
        { minutes: 300, resetsAt: now / 1000 + 210, limited: true as const },
      ],
    };
    q.observe("claude", blocked);
    for (const restart of [false, true]) {
      if (restart) q = new Quotas(undefined, catalog, db);
      assert(q.blocked("claude"));
      assert.equal(q.current("claude").windows.length, 1);
      const windows = q.snapshot(cfg).claude.windows;
      assert.equal(windows.length, 2);
      assert.equal(windows[0].usedPercent, undefined);
      assert.equal(windows[0].limited, true);
      assert.deepEqual(windows[1], {
        minutes: 10080,
        usedPercent: 31.125,
        resetsAt: weekly,
        observedAt: checkedAt,
        cached: true,
      });
      assert.equal(q.retryAt("claude"), checkedAt + 300000);
    }
    now += 1000;
    q.observe("claude", { ...blocked, checkedAt: now });
    assert.equal(q.snapshot(cfg).claude.windows[1].observedAt, checkedAt);
    now++;
    q.observe("claude", {
      ...blocked,
      accountScope: "different",
      checkedAt: now,
    });
    assert.equal(q.snapshot(cfg).claude.windows.length, 1);
    assert(!JSON.stringify(q.snapshot(cfg)).includes("different"));
  } finally {
    close(db);
  }
});

test("a shorter quota boundary updates an existing wait and later sparse reports cannot postpone it", (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  const db = new Store();
  try {
    const catalog = clients(async () => {
      throw Error("unexpected lookup");
    });
    const only = {
      ...cfg,
      architect: { ...cfg.architect, enabled: ["claude"] },
    };
    const h = new Handoffs(catalog);
    const q = new Quotas(undefined, catalog);
    const s = project();
    db.create(s);
    const r = db.run(db.enqueue(s, "sample").runId);
    const far = now / 1000 + 7200,
      near = now / 1000 + 300;
    const deny = (minutes: number, resetsAt?: number) =>
      q.observe("claude", {
        ...sample("exhausted"),
        windows: [{ minutes, resetsAt, limited: true }],
      });
    deny(10080, far);
    assert(!h.prepare(db, only, q, s, r));
    assert.equal(r.quotaWait?.checkAt, far * 1000);
    now += 65000;
    deny(300, near);
    assert(h.ready(only, q, ["claude"], r));
    assert(!h.prepare(db, only, q, s, r));
    assert.equal(r.quotaWait?.checkAt, near * 1000);
    for (let i = 0; i < 2; i++) {
      now += 65000;
      deny(10080, far);
      assert.equal(q.retryAt("claude"), near * 1000);
      assert(!h.ready(only, q, ["claude"], r));
    }
    now = near * 1000;
    assert(h.ready(only, q, ["claude"], r));
    assert(q.blocked("claude"));
    now++;
    q.record("claude", sample("available", 0));
    assert(!q.blocked("claude"));
    assert(h.prepare(db, only, q, s, r));
    assert.equal(s.adapter, "claude");
  } finally {
    close(db);
  }
});

test("an undated refused period never borrows the reset of a usable period", (t) => {
  const now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  const q = new Quotas();
  q.observe("source", {
    ...sample("exhausted"),
    windows: [
      { minutes: 300, limited: true },
      { minutes: 10080, resetsAt: now / 1000 + 900, usedPercent: 15 },
    ],
  });
  assert.equal(q.retryAt("source"), now + 60000);
});

test("sparse refusals isolate even recently measured sibling periods", (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  const q = new Quotas();
  const start = now;
  const reset = now / 1000 + 20;
  q.record("claude", {
    ...sample("available"),
    windows: [{ minutes: 10080, usedPercent: 31, resetsAt: reset }],
  });
  now += 10000;
  q.observe("claude", {
    ...sample("exhausted"),
    windows: [{ minutes: 300, limited: true, resetsAt: reset + 300 }],
  });
  assert.equal(q.current("claude").windows.length, 1);
  assert.deepEqual(q.snapshot(cfg).claude.windows[1], {
    minutes: 10080,
    usedPercent: 31,
    resetsAt: reset,
    observedAt: start,
    cached: true,
  });
  now = reset * 1000;
  assert.equal(q.current("claude").state, "exhausted");
  assert.equal(q.snapshot(cfg).claude.windows.length, 1);
  assert.equal(q.retryAt("claude"), (reset + 300) * 1000);
});

for (const period of [300, 10080]) {
  test(`sparse refusals guard a premature zero for ${period} minutes across restart`, (t) => {
    let now = 1700000000000;
    t.mock.method(Date, "now", () => now);
    const db = new Store();
    try {
      let q = new Quotas(undefined, undefined, db);
      const reset = now / 1000 + 600;
      if (period === 10080) {
        q.record("claude", {
          ...sample("available"),
          windows: [{ minutes: period, usedPercent: 31, resetsAt: reset }],
        });
      }
      now += 90000;
      q.observe("claude", {
        ...sample("exhausted"),
        windows: [{ minutes: 300, limited: true, resetsAt: reset }],
      });
      q = new Quotas(undefined, undefined, db);
      const zero = () =>
        q.record("claude", {
          ...sample("available"),
          windows: [300, 10080].map((minutes) =>
            minutes === period
              ? { minutes, usedPercent: 0 }
              : { minutes, usedPercent: 25, resetsAt: reset },
          ),
        });
      for (const delay of [1, 15000]) {
        now += delay;
        zero();
        assert(q.blocked("claude"));
        assert(q.current("claude").pendingConfirmation);
        assert.equal(q.retryAt("claude"), now + 15000);
      }
      now = reset * 1000;
      q.record("claude", {
        ...sample("available"),
        windows: [{ minutes: period, usedPercent: 0 }],
      });
      assert(!q.blocked("claude"));
      assert.equal(q.current("claude").state, "available");
    } finally {
      close(db);
    }
  });
}

test("sparse refusals cannot postpone an already due check or cause a polling loop", async (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  for (const delay of [0, 5000]) {
    let calls = 0;
    const near = now / 1000 + 30;
    const far = near + 3600;
    const denied = (minutes: number, resetsAt: number): Quota => ({
      ...sample("exhausted"),
      windows: [{ minutes, resetsAt, limited: true }],
    });
    const q = new Quotas(
      () => true,
      clients(async () => {
        calls++;
        return denied(10080, far);
      }),
    );
    q.observe("codex", denied(300, near));
    now = near * 1000 + delay;
    q.observe("codex", denied(10080, far));
    // Handoff may replay the worker receipt before the independent read.
    q.record("codex", denied(10080, far));
    assert.equal(q.retryAt("codex"), near * 1000);
    await demand(q);
    await demand(q);
    assert.equal(calls, 1);
    assert(q.blocked("codex"));
    assert.equal(q.retryAt("codex"), far * 1000);
  }
});

test("sparse refusals need strictly newer recovery even during a due read", async (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  let calls = 0;
  const q = new Quotas(
    () => true,
    clients(async () => {
      calls++;
      return sample("available", 5);
    }),
  );
  const deny = () => q.observe("codex", sample("exhausted", 100));
  deny();
  now += 60000;
  deny();
  await demand(q);
  await demand(q);
  assert.equal(calls, 1);
  assert(q.blocked("codex"));
  now += 60000;
  await demand(q);
  assert.equal(calls, 2);
  assert(!q.blocked("codex"));
});

test("a replayed native wait can identify a legacy refusal without refreshing it", (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  const db = new Store();
  try {
    const report = {
      ...sample("exhausted"),
      windows: [{ minutes: 300, resetsAt: now / 1000 + 300 }],
    };
    const prior = new Quotas(undefined, undefined, db);
    prior.observe("claude", report);
    now += 61000;
    const q = new Quotas(undefined, undefined, db);
    const denied = {
      ...report,
      windows: [{ ...report.windows[0], limited: true as const }],
    };
    q.observe("claude", { ...denied, accountScope: "unrelated" });
    assert(!q.snapshot(cfg).claude.windows[0].limited);
    q.observe("claude", denied);
    const card = q.snapshot(cfg).claude;
    assert.equal(card.windows[0].limited, true);
    assert.equal(card.windows[0].usedPercent, undefined);
    assert.equal(card.checkedAt, report.checkedAt);
    assert.equal(card.state, "unknown");
    assert(q.blocked("claude"));
    assert.equal(q.retryAt("claude"), report.windows[0].resetsAt * 1000);
    const reopened = new Quotas(undefined, undefined, db);
    reopened.observe("claude", report);
    reopened.observe("claude", denied);
    assert.deepEqual(reopened.snapshot(cfg).claude, card);
  } finally {
    close(db);
  }
});

test("simultaneous denials keep both periods and the earliest check in either order", (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  const near = now / 1000 + 60;
  const denied = (minutes: number, resetsAt: number): Quota => ({
    ...sample("exhausted"),
    windows: [{ minutes, resetsAt, limited: true }],
  });
  const short = denied(300, near);
  const long = denied(10080, near + 7200);
  for (const order of [
    [long, short],
    [short, long],
  ]) {
    const q = new Quotas();
    for (const r of [...order, ...order]) q.observe("claude", r);
    q.observe("claude", { ...sample("available"), checkedAt: short.checkedAt });
    assert(q.blocked("claude"));
    assert.equal(q.retryAt("claude"), near * 1000);
    assert.deepEqual(
      q.snapshot(cfg).claude.windows.map((w) => w.minutes),
      [300, 10080],
    );
    now = near * 1000;
    q.observe("claude", long);
    assert(q.due("claude"));
    now = short.checkedAt;
  }
});

test("matching timestamps cannot replace conflicting balances or cross pool boundaries", (t) => {
  const now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  const q = new Quotas();
  const measured = {
    minutes: 300,
    usedPercent: 75,
    resetsAt: now / 1000 + 300,
  };
  const initial = { ...sample("exhausted"), windows: [measured] };
  q.observe("claude", initial);
  const prior = q.snapshot(cfg).claude;
  const sibling = {
    minutes: 10080,
    limited: true as const,
    resetsAt: now / 1000 + 60,
  };
  const report = { ...sample("exhausted"), windows: [sibling] };
  for (const incoming of [
    { ...report, checkedAt: now - 1 },
    { ...report, accountScope: "other" },
    { ...report, setupRequired: true as const },
    { ...report, groups: [{ ...report, id: "one", name: "One" }] },
    { ...report, windows: [{ ...sibling, cached: true as const }] },
    {
      ...report,
      windows: [{ ...measured, limited: true as const, usedPercent: 25 }],
    },
    {
      ...report,
      windows: [
        { ...measured, limited: true as const, resetsAt: now / 1000 + 60 },
      ],
    },
  ]) {
    q.observe("claude", incoming);
    assert.deepEqual(q.snapshot(cfg).claude, prior);
    assert.equal(q.retryAt("claude"), measured.resetsAt * 1000);
  }
});

test("sparse refusal history stays within the original account and group", (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  const q = new Quotas();
  const group = (
    id: string,
    state: Quota["state"],
    windows: Quota["windows"],
  ) => ({ id, name: id, ...sample(state), windows });
  const zero = [{ minutes: 300, usedPercent: 0 }];
  q.record("agy", {
    ...sample("unknown"),
    accountScope: "first",
    groups: [
      group("a", "exhausted", [
        { minutes: 300, limited: true, resetsAt: now / 1000 + 300 },
      ]),
    ],
  });
  now++;
  q.record("agy", {
    ...sample("available"),
    accountScope: "first",
    groups: [
      group("a", "available", zero),
      group("b", "available", zero),
      group("c", "exhausted", [
        { minutes: 300, limited: true, resetsAt: now / 1000 + 420 },
      ]),
    ],
  });
  assert(q.blocked("agy", "a"));
  assert(q.blocked("agy", "c"));
  assert.equal(q.current("agy", "b").state, "available");
  now++;
  q.record("agy", {
    ...sample("available"),
    accountScope: "second",
    groups: [group("a", "available", zero)],
  });
  assert(!q.blocked("agy", "a"));
  assert(!q.blocked("agy", "c"));
  assert.equal(q.current("agy", "a").state, "available");
  now++;
  q.observe("claude", {
    ...sample("exhausted"),
    windows: [{ minutes: 300, limited: true, resetsAt: now / 1000 + 300 }],
  });
  now++;
  q.record("claude", { ...sample("unknown"), setupRequired: true });
  assert(q.blocked("claude"));
  assert.deepEqual(q.snapshot(cfg).claude.windows, []);
  now++;
  q.record("claude", sample("available", 0));
  assert(!q.blocked("claude"));
});

test("display-only windows in an older quota record cannot reject a first zero", (t) => {
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  const db = new Store();
  try {
    db.db.prepare("INSERT INTO quota_state VALUES(?,?)").run(
      "claude",
      JSON.stringify({
        sample: sample("unknown"),
        failures: 0,
        retryAt: now,
        cachedWindows: [
          { minutes: 300, usedPercent: 49, resetsAt: now / 1000 + 120 },
        ],
      }),
    );
    const q = new Quotas(undefined, undefined, db);
    now++;
    q.record("claude", sample("available", 0));
    assert.equal(q.current("claude").state, "available");
    assert(!q.current("claude").pendingConfirmation);
    assert.equal(q.snapshot(cfg).claude.windows.length, 1);
  } finally {
    close(db);
  }
});
