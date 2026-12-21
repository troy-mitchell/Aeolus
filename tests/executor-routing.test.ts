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
  stubPi,
} from "./executor-routing-fixture.ts";
import type { Run, Subject } from "../src/core/db.ts";
import type { Config } from "../src/core/config.ts";
const root = mkdtempSync("/tmp/aeolus-routes-");
stubPi(root);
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
      ...[
        {},
        { effort: "low" },
        { id: "bad id" },
        { id: "one", extra: true },
        { id: "one", effort: "persistent" },
        { id: "one", effort: "" },
        { id: "one", effort: 1 },
        { id: "one", effort: null },
      ].map((native) => ({ models: { native, backup: "spare" } })),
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
      { effort: "low" },
    ].map((delta) => ({
      assignments: { code: { ...assignments.code, ...delta } },
    })),
  ])
    assert.throws(
      () => parse({ ...standard, ...change }),
      JSON.stringify(change),
    );
});

test("the guide's five scopes preserve model order and use only their own fallbacks", (t) => {
  const guide = readFileSync(
    new URL("../docs/guide/executor-routing.md", import.meta.url),
    "utf8",
  );
  const yaml = guide
    .split("## Split assignments by responsibility")[1]
    ?.split("```yaml")[1]
    ?.split("```")[0];
  assert(yaml, "Missing assignment example");
  const sample = {
    ...cfg,
    executors: { "worker-a": { adapter: "pi" }, "worker-b": { adapter: "pi" } },
  };
  for (const alias of Object.keys(sample.executors)) profile(home, alias);
  writeFileSync(dir + "/delegation.yaml", yaml);
  const { policy, routing } = loadPolicy(sample);
  assert.deepEqual(Object.keys(routing.accounts), []);
  const service = new ExecutorRouting(db, sample, routing);
  t.after(() => service.stop());
  const usual = ["general", "local", "reserve"];
  const expected = {
    "complex-code": ["specialist", ...usual],
    code: usual,
    test: usual,
    verify: ["local", "reserve", "general"],
    docs: usual,
  };
  assert.deepEqual(
    Object.keys(policy.targets).sort(),
    Object.keys(expected).sort(),
  );
  assert.doesNotMatch(
    policy.instructions,
    /worker-[ab]|provider-model|alternate-model/,
  );
  for (const [category, order] of Object.entries(expected)) {
    const run = { executorRoute: policy.targets[category] } as Run;
    const list = () =>
      candidates(routing, service.budgets, run, service.health);
    assert.deepEqual(
      list().map((c) => c.model),
      order,
    );
    run.executorDeclines = list()
      .filter((c) => c.executor === "worker-a")
      .map(({ platform, modelId }) => ({ platform, modelId }));
    assert.deepEqual(
      list().map((c) => c.model),
      ["local", "reserve"],
    );
  }
});

function stage(doc: object = standard, initialTier?: Run["complexity"]) {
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
  const send = (
    text: string,
    resume = false,
    complexity?: Run["complexity"],
  ) => {
    collaboration.delegate(
      db,
      parent,
      { category: "code", task: text, resume, complexity },
      cfg,
    );
    return db.run(parent.child!);
  };
  const child = send("first", false, initialTier);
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
test("a routed serial child waits behind an uncertain writer before reserving its account", () => {
  const { dispatcher, service, child, s } = stage({
    ...standard,
    concurrency: { account: 1 },
    assignments: { code: { scope: "Test code", model: "native" } },
    routes: { normal: { priority: ["secondary"] } },
  });
  const writer: Run = {
    ...child,
    parent: "peer",
    id: "busy",
    status: "uncertain",
    executor: "second",
    attempt: "other",
  };
  // Do not cross the native launch boundary even if this guard regresses.
  const original = service.prepare.bind(service);
  service.prepare = (...args) => {
    assert(args[3]);
    assert.equal(original(...args), undefined);
    return undefined;
  };
  try {
    dispatcher.start(child, s, [writer]);
    assert.equal(dispatcher.slotWait.get(child.id), "account");
    const stored = db.run(child.id);
    assert.equal(stored.status, "queued");
    assert(
      !stored.attempt && !stored.executorSession && !stored.executorTarget,
    );
    assert(!stored.executorDecision && !stored.quotaWait);
  } finally {
    service.stop();
  }
});

test("routed effort follows each eligible target and stays pinned for a revision", () => {
  db.db.exec("DELETE FROM executor_state");
  const doc = {
    ...standard,
    platforms: {
      primary: {
        executor: "first",
        models: { native: { id: "one", effort: "high" }, backup: "spare" },
      },
      secondary: {
        executor: "second",
        models: {
          native: { id: "two", effort: "max" },
          other: { id: "other" },
        },
      },
    },
  };
  const { prepare, child, service, send, policy, s } = stage(doc);
  const list = (r: Run) =>
    candidates(policy, service.budgets, r, service.health).map((c) => [
      c.modelId,
      c.effort,
    ]);
  assert.deepEqual(list(child), [
    ["one", "high"],
    ["two", "max"],
    ["spare", undefined],
  ]);
  const admission = prepare(child)!;
  assert.equal(child.executorTarget?.effort, "high");
  child.attempt = admission.attempt;
  child.status = "running";
  assert(
    service.complete(
      s,
      child,
      admission,
      { result: "", error: "Rejected" },
      { kind: "model", rejected: true },
    ),
  );
  assert(prepare(child, "fallback"));
  assert.equal(child.executorTarget?.effort, "max");
  db.put("runs", { ...child, status: "completed" });
  const revision = send("second", true);
  assert.deepEqual(list(revision), [["two", "max"]]);
  assert.deepEqual(
    list({
      ...revision,
      executorTarget: { ...revision.executorTarget!, effort: "low" },
    }),
    [],
  );
  assert(prepare(revision, "resume"));
  assert.equal(revision.executorSession, child.executorSession);
  assert.equal(revision.executorTarget?.effort, "max");
  doc.platforms.secondary.models.native.effort = "high";
  const changed = stage(doc);
  assert.throws(() => changed.prepare(revision), /routing changed/);
  service.stop();
  changed.service.stop();
  db.db.exec("DELETE FROM executor_state");
});

test("routing skips an incomplete profile but never moves a pinned revision", () => {
  writeFileSync(first + "/settings.json", "{}");
  const { child, prepare, send, service } = stage({
    ...standard,
    platforms: {
      ...routing.platforms,
      primary: {executor:"first",models:{native:"one",backup:"one-more"}},
    },
  });
  try {
    assert(prepare(child));
    assert.equal(child.executor, "second");
    db.put("runs", { ...child, status: "completed" });
    const revision = send("revision", true);
    profile(home, "first");
    writeFileSync(home + "/executors/pi/second/settings.json", "{}");
    assert.throws(() => prepare(revision), /configuration changed.*doctor/);
    assert.equal(revision.executor, "second");
  } finally {
    service.stop();
    profile(home, "first");
    profile(home, "second");
    db.db.exec("DELETE FROM executor_state");
  }
});

test("model order dominates platform preference, with no unrequested fallback and exact revision identity", async () => {
  const { child, send, parent, prepare, policy, service } = stage();
  assert.equal(child.executor, undefined);
  assert.equal(child.executorSession, undefined);
  assert.deepEqual(
    candidates(policy, service.budgets, child, service.health).map(
      (c) => c.modelId,
    ),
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
    candidates(policy, service.budgets, revision, service.health).map(
      (c) => c.modelId,
    ),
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
test("a private provider change cannot reuse admission evidence or redirect a pending job", () => {
  db.db.exec("DELETE FROM executor_state");
  const { child, s, prepare, service, policy } = stage();
  const ticket = prepare(child)!;
  child.attempt = ticket.attempt;
  child.status = "running";
  const file = home + "/executors/pi/second/settings.json";
  writeFileSync(file, JSON.stringify({ defaultProvider: "changed" }));
  try {
    const pending = {
      ...child,
      status: "queued" as const,
      attempt: undefined,
      executor: undefined,
      executorBinding: undefined,
      executorTarget: undefined,
      executorSession: undefined,
    };
    assert.throws(() => prepare(pending), /configuration changed/);
    const restarted = new ExecutorRouting(db, cfg, policy);
    assert(
      !restarted.complete(
        s,
        child,
        ticket,
        { result: "", error: "Rejected" },
        { kind: "platform", rejected: true },
      ),
    );
    assert(!child.executorDeclines);
    assert(!restarted.platforms()[1].lastAt);
    restarted.stop();
  } finally {
    profile(home, "second");
    service.stop();
  }
});
test("a stateless model adapter honors service retry timing even without a metered account", async (t) => {
  const { executors } = await import("../src/modules/executors/index.ts");
  const original = executors.get(aliases.second);
  t.mock.method(executors, "get", () => ({ ...original, resumable: false }));
  db.db.exec("DELETE FROM executor_state");
  const doc = {
    platforms: { secondary: routing.platforms.secondary },
    routes: { normal: { priority: ["secondary"] } },
    assignments: { code: { scope: "Develop", model: "native" } },
  };
  const first = stage(doc);
  const admission = first.prepare(first.child)!;
  assert(!first.child.executorSession);
  const retryAt = Date.now() + 60000;
  first.service.health.finish(first.child.executorTarget!, admission, {
    kind: "throttled",
    rejected: false,
    retryAt,
  });
  first.service.stop();
  const next = stage(doc);
  assert(!next.prepare(next.child));
  assert.equal(next.child.quotaWait?.checkAt, retryAt);
  assert(!next.child.executorSession);
  assert.deepEqual(next.service.usage(), []);
  next.service.stop();
  db.db.exec("DELETE FROM executor_state");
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
test("a reviewed fresh proposal can adopt a live route only after a proven non-start", (t) => {
  for (const mode of [
    "safe",
    "uncertain",
    "changed scope",
    "stale daemon",
    "started",
  ]) {
    const { parent, child, service } = stage();
    t.after(() => service.stop());
    const change = {
      ...standard,
      routes: {
        ...routing.routes,
        normal: { priority: ["secondary", "primary"] },
      },
      assignments:
        mode === "changed scope"
          ? {
              ...assignments,
              code: { ...assignments.code, scope: "Different work" },
            }
          : assignments,
    };
    const updated = stage(change);
    t.after(() => updated.service.stop());
    assert.throws(() => updated.prepare(child), /routing changed/);
    child.status = "failed";
    child.attempt = mode === "started" ? "old" : undefined;
    child.interruption = {
      cause: "launch_failed",
      established: "not_started",
      unknownEffects: mode === "uncertain",
      error: "old route",
      workspace: parent.subject,
      eligible: false,
    };
    db.put("runs", child);
    parent.status = "running";
    parent.attempt = "reviewed";
    collaboration.delegate(
      db,
      parent,
      { category: "code", task: child.text },
      cfg,
      mode === "stale daemon" ? service.revision : updated.service.revision,
    );
    assert.equal(db.run(child.id).executorRoute?.revision, service.revision);
    assert.equal(parent.history?.length, 1);
    if (mode !== "safe") {
      assert.equal(parent.child, child.id, mode);
      assert.equal(db.run(parent.id).status, "waiting");
    } else {
      const next = db.run(parent.child!);
      assert.notEqual(next.id, child.id);
      assert.equal(next.executorRoute?.revision, updated.service.revision);
      assert(!next.executorResume);
      assert(updated.prepare(next));
    }
  }
});
test("executor wait preserves its baseline across a transient read failure and retries once", async (t) => {
  const { wait } = await import("../src/modules/executor-routing/wait.ts");
  for (const mode of ["restored", "unreadable", "missing baseline"]) {
    const { child, s, service, prepare } = stage();
    t.after(() => service.stop());
    const missing = { ...s, key: s.key + "/missing" };
    wait(db, mode === "missing baseline" ? missing : s, child);
    if (mode === "missing baseline") {
      assert.throws(() => prepare(child), /Workspace changed/);
      continue;
    }
    const baseline = child.quotaWait!.workspace;
    const blocked = () => service.prepare(missing, child, "blocked");
    assert(!blocked());
    assert(db.run(child.id).quotaWait?.workspaceRetryAt);
    assert.equal(child.quotaWait?.workspace, baseline);
    assert(!prepare(child));
    child.quotaWait!.workspaceRetryAt = 1;
    if (mode === "restored") assert(prepare(child));
    else assert.throws(blocked, /Workspace changed/);
  }
});
test("active recovery withdraws triple capacity on the next start and leaves the admitted worker alone", async () => {
  db.db.exec("DELETE FROM executor_state");
  const { child, prepare, service, policy } = stage({
    ...standard,
    platforms: {
      ...routing.platforms,
      secondary: {
        ...routing.platforms.secondary,
        health: {
          cooldown: "1s",
          failures: { consecutive: 1 },
          recovery: {
            mode: "script",
            command: "./check-health",
            consecutiveSuccesses: 1,
          },
        },
      },
    },
    routes: {
      ...routing.routes,
      normal: {
        ...routing.routes.normal,
        emergency: { when: "secondary.unhealthy", use: "primary" },
      },
    },
  });
  const read = async (remaining: number) => {
    const result = {
      version: 1,
      items: [
        {
          id: "daily",
          name: "Work",
          type: "requests",
          unit: "calls",
          remaining,
        },
      ],
    };
    writeFileSync(
      dir + "/read",
      "#!/bin/sh\necho '" + JSON.stringify(result) + "'\n",
      { mode: 0o700 },
    );
    await service.accounts.all();
  };
  const next = () =>
    candidates(policy, service.budgets, child, service.health)[0];
  const budget = () => service.usage()[0].budgets[0];
  await read(10);
  assert.equal(next().platform, "primary");
  await read(8);
  assert.equal(next().platform, "secondary");
  const now = Date.now() - 2000;
  const target = next();
  const attempt = service.health.begin(target, "another", "failed", now);
  service.health.finish(
    target,
    attempt,
    { kind: "model", rejected: false },
    now,
  );
  assert.equal(next().reason, "emergency");
  assert.equal(budget().remaining, 0);
  assert.equal(budget().emergencyRemaining, 4);
  const start = prepare(child)!;
  db.put("runs", { ...child, status: "running", attempt: start.attempt });
  assert.equal(budget().emergencyRemaining, 3);
  writeFileSync(
    dir + "/check-health",
    `#!/bin/sh
echo '{"status":"healthy"}'
`,
    { mode: 0o700 },
  );
  service.probes.tick();
  await service.probes.drain();
  assert.equal(next().platform, "secondary");
  assert.equal(budget().emergencyRemaining, undefined);
  const running = db.run(child.id);
  assert.equal(running.status, "running");
  assert.equal(running.executorTarget?.platform, "primary");
  assert(running.executorDecision?.emergency);
  service.stop();
  db.db.exec("DELETE FROM executor_state");
  db.put("runs", { ...running, status: "completed" });
});
test("daemon dispatches exact per-task Pi models through the native delegation protocol", async (t) => {
  const f = await routedDaemon(t, standard);
  const run = await f.follow("develop");
  await f.until((s) => s.runs[1]?.status === "completed");
  await f.until((s) => s.runs[2]?.status === "completed");
  const snap = await f.until((s) => s.runs[0].status === "completed");
  assert.equal(
    f.jobs(),
    "fixture/one develop fixture\nfixture/two-more verify fixture\n",
  );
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
test("initial refusals exhaust each eligible platform and model pair at most once", () => {
  db.db.exec("DELETE FROM executor_state");
  const { s, child, prepare, service } = stage({
    ...standard,
    platforms: {
      primary: {
        executor: "first",
        models: { native: "one", backup: "one-more" },
      },
      secondary: routing.platforms.secondary,
    },
  });
  const refusal = { kind: "model" as const, rejected: true };
  const error = { result: "", error: "Refused" };
  const choices = ["one", "two", "one-more"];
  for (const [index, model] of choices.entries()) {
    const ticket = prepare(child, crypto.randomUUID())!;
    assert.equal(child.executorTarget?.modelId, model);
    child.attempt = ticket.attempt;
    child.status = "running";
    db.put("runs", child);
    const old = { ...ticket, attempt: "superseded" };
    const target = child.executorTarget!;
    const previous = service.health.view(target);
    assert(!service.complete(s, child, old, error, refusal));
    assert.deepEqual(service.health.view(target), previous);
    const again = db.tx(() =>
      service.complete(s, child, ticket, error, refusal),
    );
    assert.equal(again, index < choices.length - 1);
    if (again) {
      assert.equal(db.run(child.id).status, "queued");
      assert(!child.executorSession);
      assert(!child.attempt);
    }
  }
  assert.deepEqual(
    child.executorDeclines?.map((d) => d.modelId),
    choices,
  );
  service.stop();
});
test("a refusal cannot replay a partial report, a revision or an uncertain delivery", () => {
  for (const mode of [
    "partial",
    "stop",
    "resume",
    "uncertain",
    "cancel",
    "unconfirmed",
    "changed",
  ] as const) {
    db.db.exec("DELETE FROM executor_state");
    const { s, child, prepare, service } = stage();
    const ticket = prepare(child)!;
    child.attempt = ticket.attempt;
    child.status = mode === "uncertain" ? "uncertain" : "running";
    child.executorResume = mode === "resume";
    if (mode === "stop")
      child.interrupt = {
        actor: "user",
        reason: "Approved stop",
        inspection: "check",
        at: Date.now(),
        attempt: ticket.attempt,
      };
    child.cancel = mode === "cancel";
    if (mode === "changed") writeFileSync(s.cwd + "/file", "change");
    const result = {
      result: mode === "partial" ? "progress" : "",
      error: "Failed",
      unconfirmed: mode === "unconfirmed",
    };
    const refusal = { kind: "platform" as const, rejected: true };
    assert(!service.complete(s, child, ticket, result, refusal), mode);
    assert.equal(child.executorDeclines, undefined, mode);
    assert.equal(child.attempt, ticket.attempt);
    service.stop();
  }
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
  await f.until((s) => s.runs[3]?.status === "completed");
  await f.until((s) => s.runs[4]?.status === "completed");
  await f.until((s) => s.runs[2].status === "completed");
  assert.equal(
    f.jobs(),
    "fixture/one develop fixture\nfixture/two-more verify fixture\n",
  );
});

function adaptive(maxComplexity = "complex") {
  return {
    ...standard,
    platforms: {
      primary: {
        executor: "first",
        models: {
          native: {
            id: "one",
            effort: "high",
            effortRange: { min: "low", standard: "high", max: "xhigh" },
          },
          backup: {
            id: "spare",
            effortRange: { min: "high", standard: "high", max: "max" },
          },
        },
      },
      secondary: {
        executor: "second",
        models: {
          native: {
            id: "two",
            effortRange: { min: "low", standard: "medium", max: "high" },
          },
          other: "other",
        },
      },
    },
    assignments: {
      ...assignments,
      code: { ...assignments.code, maxComplexity },
    },
  };
}

test("validate effort ranges on every reachable platform and prevent native overrides", () => {
  const valid = adaptive();
  assert.doesNotMatch(
    parse(valid).instructions,
    /effortRange|maxComplexity|xhigh/,
  );
  for (const bad of [
    { min: "high", standard: "low", max: "max" },
    { min: "high", standard: "max", max: "low" },
    { min: "low", standard: "high", max: "medium" },
    { min: "unknown", standard: "high", max: "max" },
    { min: "low", standard: "high", max: 1 },
    { min: "low", standard: "medium", max: "medium" },
    { min: "low", standard: "high", max: "max", other: "high" },
    { min: "low", max: "high" },
    null,
  ]) {
    const doc = adaptive();
    Object.assign(doc.platforms.primary.models.native, { effortRange: bad });
    assert.throws(() => parse(doc));
  }
  for (const model of [
    valid.platforms.primary.models.backup,
    valid.platforms.secondary.models.native,
  ]) {
    const range = model.effortRange;
    Object.assign(model, { effortRange: undefined });
    assert.throws(() => parse(valid), /every target/);
    model.effortRange = range;
  }
  assert.throws(() => parse(adaptive("max")));
  assert.throws(() =>
    parse({
      ...valid,
      assignments: {
        other: { executor: "first", scope: "Fixed", maxComplexity: "complex" },
      },
    }),
  );
});

test("cap serial difficulty locally, resolve each fallback separately and pin revisions after a reload", () => {
  db.db.exec("DELETE FROM executor_state");
  for (const [max, requested, expected, levels] of [
    ["complex", "routine", "routine", ["low", "low", "high"]],
    ["complex", undefined, "standard", ["high", "medium", "high"]],
    ["complex", "complex", "complex", ["xhigh", "high", "max"]],
    ["standard", "complex", "standard", ["high", "medium", "high"]],
    ["routine", "complex", "routine", ["low", "low", "high"]],
    ["routine", undefined, "routine", ["low", "low", "high"]],
  ] as const) {
    const doc = adaptive(max);
    const { child, parent, service, prepare, policy, send, s } = stage(
      doc,
      requested,
    );
    const list = (r: Run) =>
      candidates(policy, service.budgets, r, service.health).map(
        (c) => c.effort,
      );
    assert.equal(child.complexity, expected);
    assert.equal(db.run(child.id).complexity, expected);
    assert.deepEqual(list(child), levels);
    assert.throws(
      () => list({ ...child, complexity: "bad" as any }),
      /complexity/,
    );
    if (max === "routine")
      assert.deepEqual(list({ ...child, complexity: "complex" }), levels);
    assert.deepEqual(
      list({ ...child, member: { verificationOnly: true } as Run["member"] }),
      ["low", "low", "high"],
    );
    child.executorDeclines = [
      { platform: "primary", modelId: "one" },
      { platform: "secondary", modelId: "two" },
    ];
    assert(prepare(child));
    assert.equal(child.executorTarget?.effort, levels[2]);
    db.put("runs", { ...child, status: "completed" });
    const resume = send(
      "revise the return",
      true,
      requested === "complex" ? "routine" : "complex",
    );
    assert.equal(resume.complexity, expected);
    assert.equal(parent.child, resume.id);
    assert.deepEqual(list(resume), [levels[2]]);
    service.stop();
    const reload = new ExecutorRouting(db, cfg, loadPolicy(cfg).routing);
    const queued = db.run(resume.id);
    assert(db.tx(() => reload.prepare(s, queued, "again")));
    assert.equal(queued.executorTarget?.effort, levels[2]);
    assert.equal(queued.executorSession, child.executorSession);
    reload.stop();
    doc.platforms.primary.models.backup.effortRange.max = "xhigh";
    const changed = stage(doc);
    assert.throws(() => changed.prepare(resume), /routing changed/);
    changed.service.stop();
    db.db.exec("DELETE FROM executor_state");
  }
});

const beforeEffort = {
  ...standard,
  platforms: {
    primary: {
      executor: "first",
      models: { native: { id: "one", effort: "high" }, backup: "spare" },
    },
    secondary: {
      executor: "second",
      models: { native: "two", other: "other" },
    },
  },
};

test("a question before the first delegation can adopt only compatible effort additions on reply", () => {
  for (const mode of [
    "compatible",
    "rotated",
    "in flight",
    "prior job",
    "changed scope",
    "discussion",
    "history",
  ]) {
    const next = adaptive("routine");
    if (mode === "changed scope") next.assignments.code.scope = "Different";
    const { s, service, dispatcher } = stage(next);
    try {
      s.generation = crypto.randomUUID();
      db.put("subjects", s);
      const r = db.run(db.enqueue(s, "await clarification").runId);
      r.status = "waiting";
      r.session = s.session;
      r.generation = s.generation;
      r.attempt = crypto.randomUUID();
      r.policy = parse(beforeEffort);
      r.question = "Which check?";
      r.questionId = crypto.randomUUID();
      if (mode === "history") r.history = ["earlier assignment"];
      db.put("runs", r);
      db.put("attempts", {
        id: r.attempt,
        run: r.id,
        generation: s.generation,
        nativeSession: mode === "rotated" ? "other" : s.session,
        finished: mode === "in flight" ? undefined : Date.now(),
      });
      if (mode === "prior job")
        db.put("runs", {
          id: crypto.randomUUID(),
          parent: r.id,
          subject: s.id,
          status: "failed",
        });
      const path = "/v1/runs/" + r.id + "/answer";
      dispatcher.action(path, {
        questionId: r.questionId,
        text: "Run checks",
        ...(mode === "discussion" && { mode: "clarify" }),
      });
      const queued = db.run(r.id);
      assert.equal(queued.answer, "Run checks");
      assert.equal(queued.session, r.session);
      assert.equal(queued.generation, r.generation);
      if (mode === "compatible") {
        queued.status = "running";
        collaboration.delegate(
          db,
          queued,
          { category: "code", task: "Run checks", complexity: "complex" },
          cfg,
          service.revision,
        );
        const job = db.run(queued.child!);
        assert.equal(job.complexity, "routine");
        assert(!job.recoveryOf);
        assert(db.tx(() => service.prepare(s, job, crypto.randomUUID())));
        assert.equal(job.executorTarget?.effort, "low");
      } else
        assert.deepEqual(
          queued.policy,
          JSON.parse(JSON.stringify(r.policy)),
          mode,
        );
    } finally {
      service.stop();
    }
  }
});

test("only a confirmed answer after a drained failure adopts effort-only additions for fresh jobs", () => {
  for (const mode of [
    "compatible",
    "changed scope",
    "changed priority",
    "changed model",
    "stale daemon",
    "bad file",
    "active",
    "uncertain",
    "other checkout",
    "missing attempt",
    "user stop",
  ]) {
    const next = adaptive("routine");
    const { parent, child, s, prepare, service, dispatcher } =
      stage(beforeEffort);
    const attempt = crypto.randomUUID();
    assert(prepare(child, attempt));
    const binding = child.executorBinding;
    child.status = "failed";
    child.attempt = attempt;
    child.issue = "output_limit";
    child.interruption = {
      attempt,
      cause: "output_limit",
      eligible: true,
      error: "incomplete",
      workspace: mode === "other checkout" ? "other" : s.key,
      generation: s.generation,
      unknownEffects: mode === "uncertain",
      established: mode === "user stop" ? "user" : "receipt",
    };
    db.put("runs", child);
    if (mode !== "missing attempt")
      db.put("attempts", {
        id: attempt,
        run: child.id,
        executor: child.executor,
        finished: mode === "active" ? undefined : Date.now(),
      });
    parent.status = "waiting";
    parent.questionId = crypto.randomUUID();
    parent.question = "Review remaining work";
    parent.recoveries = 3;
    db.put("runs", parent);
    if (mode === "changed scope") next.assignments.code.scope = "Other work";
    if (mode === "changed priority") {
      next.routes = structuredClone(next.routes);
      next.routes.normal.priority.reverse();
    }
    if (mode === "changed model")
      next.platforms.primary.models.native.id = "new";
    const current = stage(next);
    if (mode !== "stale daemon") dispatcher.routing = current.service;
    if (mode === "bad file") writeFileSync(dir + "/delegation.yaml", "bad: [");
    const path = "/v1/runs/" + parent.id + "/answer";
    assert.throws(() =>
      dispatcher.action(path, {
        questionId: crypto.randomUUID(),
        text: "stale",
      }),
    );
    assert.equal(db.run(parent.id).status, "waiting");
    db.tx(() =>
      dispatcher.action(path, {
        questionId: parent.questionId,
        text: "check existing edits",
      }),
    );
    const queued = db.run(parent.id);
    assert.equal(queued.status, "queued");
    assert.equal(queued.answer, "check existing edits");
    assert.equal(queued.policy!.instructions, parent.policy!.instructions);
    assert.equal(db.run(child.id).executorBinding, binding);
    assert.equal(db.run(child.id).executorRoute!.revision, service.revision);
    if (mode === "compatible") {
      assert.equal(collaboration.resumeCategory(db, queued, cfg), null);
      queued.status = "running";
      collaboration.delegate(
        db,
        queued,
        {
          category: "code",
          task: "Run the remaining checks",
          complexity: "complex",
        },
        cfg,
        current.service.revision,
      );
      const fresh = db.run(queued.child!);
      assert.notEqual(fresh.id, child.id);
      assert.equal(fresh.executorRoute?.revision, current.service.revision);
      assert.equal(fresh.complexity, "routine");
      assert(
        db.tx(() => current.service.prepare(s, fresh, crypto.randomUUID())),
      );
      assert.equal(fresh.executorTarget?.effort, "low");
      assert.notEqual(fresh.executorSession, child.executorSession);
    } else
      assert.deepEqual(
        queued.policy,
        JSON.parse(JSON.stringify(parent.policy)),
        mode,
      );
    current.service.stop();
    service.stop();
  }
});

test("a reviewed fresh checkpoint drops to the minimum and an identical replay cannot launch", () => {
  for (const duplicate of [false, true]) {
    const { child, parent, service, prepare, send } = stage(
      adaptive(),
      "complex",
    );
    assert(prepare(child));
    assert.equal(child.executorTarget?.effort, "xhigh");
    child.interruption = {
      cause: "output_limit",
      established: "receipt",
      error: "stopped",
      unknownEffects: false,
      eligible: true,
      workspace: "w",
    };
    db.put("runs", { ...child, status: "failed" });
    parent.status = "running";
    parent.attempt = "review";
    const chosen = send(
      duplicate ? child.text : "Check the remaining file",
      false,
      "complex",
    );
    if (duplicate) {
      assert.equal(chosen.id, child.id);
      assert.equal(parent.status, "queued");
      assert(!parent.question);
      assert.equal(parent.reviewPlan, "take_over");
      assert.equal(
        JSON.parse(parent.review!).interruption.recovery.action,
        "take_over",
      );
    } else {
      assert.equal(chosen.recoveryOf, child.id);
      assert.equal(chosen.complexity, "routine");
      assert(prepare(chosen));
      assert.equal(chosen.executorTarget?.effort, "low");
      assert.notEqual(chosen.executorSession, child.executorSession);
    }
    service.stop();
  }
});
