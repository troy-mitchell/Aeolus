import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
  existsSync,
} from "node:fs";
import {
  aliases,
  routing,
  assignments,
  profile,
  routedDaemon,
} from "./executor-routing-fixture.ts";
import type { Run, Subject } from "../src/core/db.ts";
import type { Config } from "../src/core/config.ts";
const root = mkdtempSync("/tmp/aeolus-routes-");
const home = (process.env.AEOLUS_HOME = root + "/state");
const dir = root + "/config";
mkdirSync(dir);
const first = profile(home, "first");
profile(home, "second");
const { Store } = await import("../src/core/db.ts");
const { compile, loadPolicy } =
  await import("../src/modules/delegation/policy.ts");
const { collaboration } = await import("../src/modules/delegation/index.ts");
const { ExecutorRouting } =
  await import("../src/modules/executor-routing/index.ts");
const { candidates } =
  await import("../src/modules/executor-routing/selection.ts");
const { testDispatcher } = await import("./runtime.ts");
const db = new Store();
after(() => {
  db.db.close();
  rmSync(root, { recursive: true, force: true });
});
const cfg: Config = {
  dir,
  architect: { adapter: "claude" },
  executors: aliases,
};
const standard = { ...routing, assignments };
const parse = (doc: object) => compile(JSON.stringify(doc), cfg);
test("compile mixed fixed and routed assignments without exposing accounts, commands or platform identifiers", () => {
  const policy = parse({
    ...standard,
    assignments: {
      ...assignments,
      explicit: { model: "native", scope: "Make a change", route: "only" },
      old: { executor: "legacy", scope: "Old task" },
    },
  });
  assert.equal(policy.targets.old, "legacy");
  assert.match(policy.instructions, /Implement code.*native/);
  assert.doesNotMatch(policy.instructions, /meter|\.\/read|primary|secondary/);
  assert.equal((policy.targets.code as any).route, "normal");
  assert.equal((policy.targets.explicit as any).route, "only");
  const implicit = parse({
    ...standard,
    defaultRoute: undefined,
    routes: { one: routing.routes.normal },
  });
  assert.equal((implicit.targets.code as any).route, "one");
  for (const change of [
    { defaultRoute: "bad" },
    { defaultRoute: undefined },
    { routes: { normal: { priority: ["wrong"] } } },
    { routes: { normal: { priority: ["primary", "primary"] } } },
    ...[
      { executor: "bad" },
      { executor: "legacy" },
      { models: {} },
      { models: { native: "bad id" } },
      { account: "unknown" },
      { budget: "bad" },
    ].map((delta) => ({
      platforms: {
        ...routing.platforms,
        primary: { ...routing.platforms.primary, ...delta },
      },
    })),
    {
      accounts: { ...routing.accounts, b: { command: "./other" } },
      platforms: {
        ...routing.platforms,
        primary: { ...routing.platforms.primary, account: "b" },
      },
    },
    ...[
      { model: "missing" },
      { model: 2 },
      { executor: "legacy" },
      { route: "bad" },
      { fallbackModels: ["native"] },
      { fallbackModels: ["absent"] },
      { risky: true },
    ].map((delta) => ({
      assignments: { code: { ...assignments.code, ...delta } },
    })),
  ])
    assert.throws(
      () => parse({ ...standard, ...change }),
      JSON.stringify(change),
    );
});

function stage(doc: object = standard) {
  const id = crypto.randomUUID(),
    cwd = root + "/" + id;
  mkdirSync(cwd);
  const subject: Subject = {
    id,
    cwd,
    key: cwd,
    title: "Routing",
    adapter: "claude",
    session: "session",
    resume: false,
    turns: 0,
  };
  db.create(subject);
  const parent = db.run(db.enqueue(subject, "develop").runId);
  writeFileSync(dir + "/delegation.yaml", JSON.stringify(doc));
  const parsed = loadPolicy(cfg);
  parent.policy = parsed.policy;
  const service = new ExecutorRouting(db, cfg, parsed.routing);
  const dispatcher = testDispatcher(db, cfg);
  dispatcher.collaboration = collaboration;
  dispatcher.routing = service;
  const send = (text: string, resume = false) => {
    collaboration.delegate(
      db,
      parent,
      { category: "code", task: text, resume },
      cfg,
    );
    return db.run(parent.child!);
  };
  const child = send("first");
  const prepare = (r: Run, attempt = "trial") =>
    db.tx(() => service.prepare(subject, r, attempt));
  return {
    s: subject,
    parent,
    child,
    send,
    prepare,
    service,
    dispatcher,
    policy: parsed.routing,
  };
}
test("model order dominates platform preference, with no unrequested fallback and exact revision identity", async () => {
  const { child, send, parent, prepare, policy, service } = stage();
  assert.equal(child.executor, undefined);
  assert.equal(child.executorSession, undefined);
  assert.deepEqual(
    candidates(policy, service.budgets, child).map((c) => c.modelId),
    ["two"],
  );
  assert(prepare(child));
  assert.equal(child.executorDecision?.reason, "alternate platform");
  assert.equal(child.executor, "second");
  assert.equal(child.executorTarget?.modelId, "two");
  db.put("runs", { ...child, status: "completed" });
  const revision = send("second", true);
  assert(prepare(revision));
  assert.equal(revision.executorSession, child.executorSession);
  assert.equal(revision.executorDecision?.reason, "resume");
  assert.deepEqual(
    candidates(policy, service.budgets, revision).map((c) => c.modelId),
    ["two"],
  );
  db.put("runs", { ...revision, status: "completed" });
  const changed = send("third", true);
  const file = home + "/executors/pi/second/settings.json";
  writeFileSync(file, JSON.stringify({ defaultProvider: "other" }));
  assert.throws(() => prepare(changed), /configuration changed/);
  profile(home, "second");
  changed.executorRoute!.revision = "stale";
  assert.throws(() => prepare(changed), /routing changed/);
  db.put("runs", { ...changed, status: "completed" });
  send("stale", true);
  assert.equal(parent.status, "waiting");
  const other = stage({
    ...standard,
    platforms: {
      ...routing.platforms,
      secondary: {
        executor: "second",
        models: { backup: "other", other: "example" },
      },
    },
  });
  assert(other.prepare(other.child));
  assert.equal(other.child.executorDecision?.reason, "fallback model");
  assert.equal(other.child.executorTarget?.modelId, "other");
  assert(existsSync(first));
});
test("an unavailable assignment can ask or wait without a claim, revalidate the workspace and cancel", async () => {
  const doc = {
    ...standard,
    assignments: { code: { ...assignments.code, route: "only" } },
  };
  const ask = stage({
    ...doc,
    routes: {
      ...doc.routes,
      only: { priority: ["primary"], onUnavailable: "ask" },
    },
  });
  assert.throws(() => ask.prepare(ask.child), /No eligible/);
  const { child, s, prepare, service } = stage(doc);
  assert(!prepare(child));
  assert.equal(db.run(child.id).status, "waiting_quota");
  assert(!child.attempt);
  assert(!prepare(child));
  writeFileSync(s.cwd + "/external", "changed");
  writeFileSync(
    dir + "/read",
    "#!/bin/sh\necho '" +
      JSON.stringify({
        version: 1,
        items: [
          {
            id: "daily",
            name: "Daily",
            unit: "requests",
            type: "credits",
            remaining: 4,
          },
        ],
      }) +
      "'\n",
    { mode: 0o700 },
  );
  await service.accounts.all();
  assert.throws(() => prepare(child), /Workspace changed/);
  service.stop();
});
test("daemon dispatches exact per-task Pi models through the native delegation protocol", async (t) => {
  const f = await routedDaemon(t, standard);
  const run = await f.follow("develop");
  const snap = await f.until((s) => s.runs[0].status === "completed");
  assert.equal(f.jobs(), "fixture/one develop\nfixture/two-more verify\n");
  const [, code, tests] = snap.runs;
  assert.equal(code.executor, "first");
  assert.equal(code.executorDecision.reservation, 1);
  assert.equal(tests.executor, "second");
  assert.notEqual(tests.executorSession, code.executorSession);
  assert.equal(code.parent, run.runId);
  const instructions = readFileSync(
    f.dir + "/state/instructions/" + run.runId + "/delegation.md",
    "utf8",
  );
  assert.doesNotMatch(instructions, /primary|meter|read$/);
  assert.equal(snap.runs.length, 3);
});
test("an empty account waits through restart, wakes on a manual refresh, and cancels without sending", async (t) => {
  const f = await routedDaemon(
    t,
    {
      ...standard,
      assignments: {
        ...assignments,
        code: { ...assignments.code, route: "only" },
      },
    },
    0,
  );
  const run = await f.follow("develop");
  const pending = await f.until((s) => s.runs[1]?.status === "waiting_quota");
  await f.restart();
  assert.equal(
    (await f.api()).runs[1].quotaWait.since,
    pending.runs[1].quotaWait.since,
  );
  await f.api("runs/" + run.runId + "/cancel", {});
  assert.equal((await f.api()).runs[1].status, "cancelled");
  assert(!existsSync(f.cwd + "/jobs"));
  await f.follow("develop");
  await f.until((s) => s.runs[3]?.status === "waiting_quota");
  f.balance(4);
  await f.api("quota");
  await f.until((s) => s.runs[2].status === "completed");
  assert.equal(f.jobs(), "fixture/one develop\nfixture/two-more verify\n");
});
