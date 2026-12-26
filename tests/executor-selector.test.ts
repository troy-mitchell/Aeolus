import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  rmSync,
} from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type { Config } from "../src/core/config.ts";
import type { Subject, Run } from "../src/core/db.ts";
import {
  aliases,
  profile,
  assignments,
  routing,
  routedDaemon,
  stubPi,
} from "./executor-routing-fixture.ts";
const root = mkdtempSync("/tmp/aeolus-selector-");
stubPi(root);
const home = (process.env.AEOLUS_HOME = root + "/state");
const dir = root + "/config";
mkdirSync(dir);
profile(home, "first");
profile(home, "second");
const { Store } = await import("../src/core/db.ts");
const { ExecutorRouting } =
  await import("../src/modules/executor-routing/index.ts");
const { loadPolicy } = await import("../src/modules/delegation/policy.ts");
const { collaboration } = await import("../src/modules/delegation/index.ts");
const cfg: Config = {
  dir,
  executors: aliases,
  architect: { adapter: "claude" },
};
const db = new Store();
after(() => {
  db.db.close();
  rmSync(root, { recursive: true, force: true });
});
const doc = {
  ...routing,
  assignments,
  routes: { normal: { ...routing.routes.normal, selector: "./select" } },
};
function program(body: string, path = dir) {
  writeFileSync(path + "/select", "#!/bin/sh\ncat >> choices\n" + body + "\n", {
    mode: 0o700,
  });
}
function balance(n: number) {
  writeFileSync(
    dir + "/read",
    "#!/bin/sh\necho '" +
      JSON.stringify({
        version: 1,
        items: [
          {
            id: "daily",
            name: "Meter",
            type: "requests",
            unit: "calls",
            remaining: n,
          },
        ],
      }) +
      "'\n",
    { mode: 0o700 },
  );
}
const results = () =>
  readFileSync(dir + "/choices", "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((s) => JSON.parse(s));
const reply = (obj: object) => "echo '" + JSON.stringify(obj) + "'";
const choose = reply({ executor: "second", reason: "Least busy" });
async function scenario(body = choose, amount = 2) {
  const id = crypto.randomUUID(),
    cwd = root + "/" + id;
  mkdirSync(cwd);
  const subject: Subject = {
    id,
    cwd,
    key: cwd,
    title: "private title",
    adapter: "claude",
    session: "session",
    turns: 0,
    resume: false,
  };
  db.create(subject);
  db.db.exec("DELETE FROM executor_state");
  writeFileSync(dir + "/delegation.yaml", JSON.stringify(doc));
  writeFileSync(dir + "/choices", "");
  balance(amount);
  program(body);
  const parsed = loadPolicy(cfg);
  const service = new ExecutorRouting(db, cfg, parsed.routing);
  await service.accounts.all();
  const parent = db.run(db.enqueue(subject, "private request", true).runId);
  parent.policy = parsed.policy;
  collaboration.delegate(
    db,
    parent,
    { category: "code", task: "private task" },
    cfg,
  );
  const child = db.run(parent.child!);
  const prepare = () =>
    db.tx(() => service.prepare(subject, child, crypto.randomUUID()));
  return { child, service, prepare, cwd, parent };
}
async function until(check: () => unknown) {
  for (let i = 0; i < 2000; i++) {
    if (check()) return;
    await delay(10);
  }
  throw Error("Timed out waiting for a selector result");
}

test("selection runs once outside the transaction and sees eligible identities, observations and active counts only", async () => {
  const { child, parent, prepare, service, cwd } = await scenario();
  db.put("runs", {
    id: "another",
    status: "uncertain",
    parent: parent.id,
    subject: parent.subject,
    executor: "second",
    executorTarget: { platform: "secondary", modelId: "two" },
  });
  assert(!prepare());
  assert(!prepare());
  assert.equal(child.status, "waiting_quota");
  assert(!db.db.isTransaction);
  assert.equal(service.budgets.view("day").reserved, 0);
  await until(prepare);
  assert.equal(child.executor, "second");
  assert.equal(child.executorDecision?.explanation, "Least busy");
  assert.equal(child.executorTarget?.modelId, "two");
  const list = results();
  assert.equal(list.length, 1);
  const input = list[0];
  assert.equal(input.version, 1);
  assert.equal(input.category, "code");
  assert(!JSON.stringify(input).includes(cwd));
  assert(!JSON.stringify(input).includes("private"));
  assert(!JSON.stringify(input).includes(parent.id));
  assert.equal(input.accounts[0].items[0].remaining, 2);
  assert.deepEqual(
    input.candidates.map((c: any) => c.modelId),
    ["one", "two", "one-more"],
  );
  assert.equal(input.candidates[1].inFlight, 1);
  assert.equal(input.candidates[1].executorInFlight, 1);
  assert.equal(input.candidates[0].budget.remaining, 2);
  assert.equal(input.candidates[0].health.platform.phase, "healthy");
  assert(
    !db
      .snapshot()
      .entries.some(
        (e) => e.run === child.id && e.text.includes("Waiting for an eligible"),
      ),
  );
  db.put("runs", { id: "another", status: "completed" });
  service.stop();
});
test("a local selector may pause across restart and then choose a precise alias and logical model", async () => {
  const { child, prepare, service } = await scenario(
    reply({ action: "wait", retryAfter: 5 }),
  );
  await until(() => {
    prepare();
    return child.quotaWait?.selector === "paused";
  });
  const check = child.quotaWait!.checkAt!;
  assert(check > Date.now());
  const notices = () =>
    db
      .snapshot()
      .entries.filter(
        (e) => e.run === child.id && e.text.includes("Waiting for an eligible"),
      );
  assert.deepEqual(
    notices().map((e) => e.subject),
    [child.subject, "main"],
  );
  child.quotaWait!.checkAt = Date.now() - 1;
  await until(() => {
    prepare();
    return child.quotaWait?.selector === "paused";
  });
  assert.equal(notices().length, 2);
  service.stop();
  const r = db.run(child.id);
  const next = new ExecutorRouting(db, cfg, loadPolicy(cfg).routing);
  const start = () =>
    db.tx(() => next.prepare(db.subject(r.subject), r, crypto.randomUUID()));
  program(reply({ executor: "first", model: "backup", platform: "primary" }));
  assert(!start());
  assert.equal(results().length, 2);
  r.quotaWait!.checkAt = Date.now() - 1;
  await until(start);
  assert.equal(results().length, 3);
  assert.equal(r.executorTarget?.modelId, "one-more");
  assert.equal(r.executorDecision?.reservation, 1);
  next.stop();
});
test("invalid decisions never default to another platform, grant credit or reveal diagnostics", async () => {
  for (const [body, amount] of [
    ["echo private-error >&2; exit 1", 2],
    [reply({ executor: "missing" }), 2],
    [reply({ executor: "first" }), 2],
    [reply({ executor: "first", model: "native" }), 0],
    [reply({ executor: "second", override: true }), 2],
    [reply({ executor: "second", reason: "line\nbreak" }), 2],
    [reply({ action: "wait", retryAfter: 0 }), 2],
  ] as const) {
    const { child, prepare, service } = await scenario(body, amount);
    await assert.rejects(
      until(prepare),
      (e) =>
        e instanceof Error &&
        e.message.includes("selector") &&
        !e.message.includes("private-error"),
    );
    assert(!child.executor);
    assert(!child.executorSession);
    service.stop();
  }
});
test("an observation changing while the script runs invalidates the old proposal", async () => {
  const { child, prepare, service } = await scenario(
    "echo started > gate\nwhile [ ! -f release ]; do sleep .01; done\n" +
      reply({ executor: "first", model: "native" }),
  );
  assert(!prepare());
  await until(() => existsSync(dir + "/gate"));
  balance(0);
  await service.accounts.all();
  program(choose);
  assert(!prepare());
  writeFileSync(dir + "/release", "");
  await until(prepare);
  assert.equal(child.executor, "second");
  assert.equal(results().length, 2);
  assert.deepEqual(
    results()[1].candidates.map((c: any) => c.executor),
    ["second"],
  );
  service.stop();
});
test("workspace changes and cancellation prevent a stale script from authorizing work", async () => {
  const { prepare, cwd, service } = await scenario();
  assert(!prepare());
  writeFileSync(cwd + "/external", "changed");
  await assert.rejects(until(prepare), /Workspace changed/);
  service.stop();
  const cancelled = await scenario("sleep .4\necho invalid > orphan");
  cancelled.prepare();
  await until(() => results().length === 1);
  cancelled.service.cancel(cancelled.child.id);
  await delay(500);
  assert(!existsSync(dir + "/orphan"));
  cancelled.service.stop();
  const early = await scenario();
  early.prepare();
  early.service.stop();
  await delay(20);
  assert.equal(results().length, 0);
  const abandoned = await scenario();
  abandoned.prepare();
  db.put("runs", { ...abandoned.child, cancel: true });
  await delay(20);
  assert.equal(results().length, 0);
  abandoned.service.stop();
});
test("a real daemon invokes a local selector then verifies the chosen model through both delegated jobs", async (t) => {
  const f = await routedDaemon(t, doc);
  program(choose, f.dir + "/config");
  await f.follow("develop");
  await f.until((s) => s.runs[1]?.status === "completed");
  await f.until((s) => s.runs[2]?.status === "completed");
  const snap = await f.until((s) => s.runs[0].status === "completed");
  assert.equal(f.jobs(), "fixture/two develop fixture\nfixture/two-more verify fixture\n");
  assert(snap.runs[1].executorDecision.selected);
  assert.equal(snap.runs[1].executorDecision.explanation, "Least busy");
});
