import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { join } from "node:path";
import type { Config } from "../src/core/config.ts";
import type { Run } from "../src/core/db.ts";
import { Executors, executors } from "../src/modules/executors/index.ts";
import { pi } from "../src/modules/executors/pi/index.ts";

const root = mkdtempSync("/tmp/aeolus-executors-");
after(() => rmSync(root, { recursive: true, force: true }));
process.env.AEOLUS_HOME = join(root, "state");
process.env.AEOLUS_CONFIG = join(root, "config", "config.json");
mkdirSync(process.env.AEOLUS_HOME);
const { Store } = await import("../src/core/db.ts");
const { collaboration } = await import("../src/modules/delegation/index.ts");
const { testDispatcher } = await import("./runtime.ts");
const options = { adapter: "pi" };
const cfg: Config = {
  dir: root,
  architect: { adapter: "claude" },
  executors: { worker: options },
};

test("the executor catalog loads only registered adapters and preserves command aliases", () => {
  assert.throws(() => new Executors([pi, pi]), /Duplicate/);
  assert.throws(() => executors.get({ adapter: "unregistered" }), /Unknown/);
  assert.equal(
    new Executors([{ ...pi, id: "sample" }]).get({
      adapter: "sample",
    }).id,
    "sample",
  );
  for (const o of [
    { ...options, model: "reasoning" },
    { ...options, model: "x" },
    { ...options, command: "/bin/sh" },
    { command: "/bin/test", args: [], extra: true },
  ]) {
    assert.throws(() => executors.get(o));
  }
  assert.equal(
    executors.get({ command: "/bin/true", args: [] }).resumable,
    false,
  );
});
test("Pi reads only its private profile and never rewrites it", () => {
  const run = {
    id: "run",
    executor: "worker",
    executorSession: "session",
  } as Run;
  const dir = join(root, "executors/pi/worker");
  const launch = () => pi.launch(options, run, root);
  const binding = () => executors.binding("worker", options, root);
  const missing = binding();
  assert.throws(launch, /settings.json/);
  mkdirSync(dir, { recursive: true });
  const settings = join(dir, "settings.json");
  for (const entry of [
    {},
    { defaultProvider: "bad/" },
    { defaultProvider: "test" },
    { defaultProvider: "test", defaultModel: " " },
    { defaultProvider: "test", defaultModel: " x" },
  ]) {
    writeFileSync(settings, JSON.stringify(entry));
    assert.throws(launch, /defaultModel/);
  }
  writeFileSync(
    settings,
    JSON.stringify({ defaultProvider: "test", defaultModel: "worker" }),
  );
  const builtin = binding();
  assert.notEqual(builtin, missing);
  const file = join(dir, "models.json");
  writeFileSync(file, "{}");
  const original = binding();
  assert.notEqual(original, builtin);
  const first = launch();
  assert.equal(first.command, "pi");
  assert(first.args.includes("--session-id"));
  assert(first.args.includes(dir));
  assert(first.args.includes(join(dir, "sessions")));
  assert(first.args.includes("test/worker"));
  assert.equal(readFileSync(file, "utf8"), "{}");
  assert(!("env" in first));
  run.executorResume = true;
  assert(launch().args.includes("--session"));
  const shared = pi.launch(options, run, root, undefined, undefined, undefined, 2);
  assert.match(shared.args.join(" "), /source workspace at launch: 2/);
  assert.equal(binding(), original);
  writeFileSync(
    settings,
    JSON.stringify({ defaultProvider: "test", defaultModel: "changed" }),
  );
  assert.notEqual(binding(), original);
  assert(launch().args.includes("test/changed"));
});
test("routed Copilot models use the logged-in Pi profile without exposing the quota credential", () => {
  const alias = "pi-copilot";
  const dir = join(root, "executors/pi", alias);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({ defaultProvider: "github-copilot" }),
  );
  writeFileSync(join(dir, "auth.json"), "opaque login", { mode: 0o600 });
  for (const modelId of ["example-code", "example-review"]) {
    const run = {
      executor: alias,
      executorTarget: {
        platform: "primary",
        model: "code",
        modelId,
        account: "sensitive-account",
      },
      executorSession: "session",
    } as Run;
    const launch = pi.launch(options, run, root);
    assert(launch.args.includes(dir));
    assert(launch.args.includes("github-copilot/" + modelId));
    assert(!("env" in launch));
    assert.doesNotMatch(
      JSON.stringify(launch),
      /sensitive-account|opaque login/,
    );
    run.executorResume = true;
    assert(pi.launch(options, run, root).args.includes("--session"));
  }
  assert.equal(readFileSync(join(dir, "auth.json"), "utf8"), "opaque login");
});
test("a revision can reuse only the last completed matching child of its own parent", (t) => {
  const db = new Store();
  t.after(() => db.db.close());
  const subject = {
    id: "subject",
    adapter: "claude",
    title: "Review",
    session: "s",
    turns: 0,
    resume: false,
    cwd: root,
    key: root,
  };
  db.create(subject);
  const parent = db.run(db.enqueue(subject, "review").runId);
  parent.policy = {
    required: false,
    targets: { code: "worker", test: "worker" },
    instructions: "rules",
  };
  const send = (category: string, task: string, resume = false) =>
    collaboration.delegate(db, parent, { category, task, resume }, cfg);
  assert.equal(collaboration.resumeCategory(db, parent, cfg), null);
  send("code", "first", true);
  assert.equal(parent.status, "waiting");
  send("code", "first");
  const child = db.run(parent.child!);
  assert(child.executorSession);
  send("code", "not ready", true);
  assert.equal(parent.status, "waiting");
  db.put("runs", { ...child, status: "completed" } as Run);
  assert.equal(collaboration.resumeCategory(db, parent, cfg), "code");
  assert.equal(
    collaboration.resumeCategory(db, { ...parent, id: "new-parent" }, cfg),
    null,
  );
  assert.equal(
    collaboration.resumeCategory(db, { ...parent, cancel: true }, cfg),
    null,
  );
  send("test", "wrong category", true);
  assert.equal(parent.status, "waiting");
  Object.defineProperty(cfg, "models", {
    get() {
      throw Error("Unexpected console model access");
    },
  });
  send("code", "revision", true);
  const revision = db.run(parent.child!);
  assert.equal(revision.executorSession, child.executorSession);
  assert(revision.executorResume);
  const archived = {
    ...child,
    status: "completed",
    attempt: "lost-session",
  } as Run;
  db.put("runs", archived);
  db.put("attempts", {
    id: archived.attempt!,
    run: child.id,
    activity: { session: child.executorSession },
  });
  assert.equal(
    collaboration.resumeCategory(db, { ...parent, child: child.id }, cfg),
    null,
  );
  const lost: Run = {
    ...parent,
    status: "running",
    attempt: "review",
    child: archived.id,
    question: undefined,
    questionId: undefined,
  };
  collaboration.delegate(
    db,
    lost,
    { category: "code", task: "remaining", resume: true },
    cfg,
  );
  assert.equal(lost.status, "queued");
  assert.equal(lost.child, archived.id);
  assert.equal(lost.freshReview, "pending");
  collaboration.delegate(
    db,
    lost,
    { category: "code", task: "remaining" },
    cfg,
  );
  assert.equal(lost.freshReview, undefined);
  assert.notEqual(db.run(lost.child!).executorSession, child.executorSession);
  send("code", "fresh work");
  assert.notEqual(db.run(parent.child!).executorSession, child.executorSession);
  const legacy: Run = {
    ...parent,
    child: undefined,
    status: "running",
    attempt: "legacy",
    questionId: undefined,
    question: undefined,
  };
  collaboration.delegate(
    db,
    legacy,
    { category: "code", task: "revise only the missing check", resume: true },
    cfg,
  );
  assert.equal(legacy.status, "queued");
  assert.equal(legacy.freshReview, "pending");
  assert.equal(legacy.child, undefined);
  collaboration.delegate(
    db,
    { ...legacy, status: "running", freshReview: "used" },
    { category: "code", task: "still missing", resume: true },
    cfg,
  );
  assert.equal(db.run(parent.id).status, "waiting");
  const dispatcher = testDispatcher(db, cfg);
  dispatcher.collaboration = collaboration;
  const profile = join(process.env.AEOLUS_HOME!, "executors/pi/worker");
  mkdirSync(profile, { recursive: true });
  writeFileSync(
    join(profile, "settings.json"),
    JSON.stringify({ defaultProvider: "new", defaultModel: "model" }),
  );
  assert.throws(
    () => dispatcher.start(revision, subject),
    /configuration changed/,
  );
});

test("one Pi profile can serve exact concurrent targets without changing its default or sharing sessions", () => {
  const alias = "multi";
  const dir = join(root, "executors/pi", alias);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "settings.json");
  const original = JSON.stringify({
    defaultProvider: "isolated",
    defaultModel: "default",
  });
  writeFileSync(file, original);
  const target = {
    platform: "first",
    account: "shared",
    model: "logical",
    modelId: "vendor/one:2",
  };
  const binding = executors.binding(alias, options, root, target);
  const launch = (modelId: string, session: string) =>
    pi.launch(
      options,
      {
        executor: alias,
        executorTarget: { ...target, modelId },
        executorSession: session,
      } as Run,
      root,
    );
  const first = launch(target.modelId, "one");
  const second = launch("other-id", "two");
  assert(!first.args.includes("--thinking"));
  for (const effort of [
    "off",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ]) {
    const pinned = { ...target, effort };
    assert.notEqual(executors.binding(alias, options, root, pinned), binding);
    for (const executorResume of [true, false]) {
      const { args } = pi.launch(
        options,
        {
          executor: alias,
          executorTarget: pinned,
          executorSession: "one",
          executorResume,
        } as Run,
        root,
      );
      for (const flag of ["--thinking", "--aeolus-effort"]) {
        assert.equal(args.filter((a) => a === flag).length, 1);
        assert.equal(args[args.indexOf(flag) + 1], effort);
      }
    }
  }
  assert.throws(
    () =>
      executors.binding(alias, options, root, { ...target, effort: "--help" }),
    /effort/,
  );
  assert(first.args.includes("isolated/vendor/one:2"));
  assert(first.args.includes("--aeolus-target"));
  assert(first.args.includes("one"));
  assert(!first.args.includes("two"));
  assert(second.args.includes("isolated/other-id"));
  assert.equal(readFileSync(file, "utf8"), original);
  for (const change of [
    { model: "other" },
    { modelId: "other" },
    { account: "other" },
    { platform: "other" },
  ])
    assert.notEqual(
      executors.binding(alias, options, root, { ...target, ...change }),
      binding,
    );
  assert.throws(
    () =>
      executors.binding(
        alias,
        { command: "/bin/true", args: [] },
        root,
        target,
      ),
    /model selection/,
  );
  for (const invalid of ["", "bad name", "*", "x,y", "--help", "id\n"])
    assert.throws(() => launch(invalid, "one"), /exact Pi/);
  writeFileSync(file, JSON.stringify({ defaultProvider: "isolated" }));
  assert.equal(executors.binding(alias, options, root, target), binding);
  assert.deepEqual(launch(target.modelId, "one"), first);
  writeFileSync(file, JSON.stringify({ defaultProvider: "different" }));
  assert.notEqual(executors.binding(alias, options, root, target), binding);
});
test("the native guard rejects a substituted model before sending a request", async (t) => {
  const { default: routed } =
    await import("../src/modules/executors/pi/routing.ts");
  const exit = t.mock.method(process, "exit", (code: number) => {
    throw Error(String(code));
  });
  routed({
    registerFlag: (name) => assert(name.startsWith("aeolus-")),
    getFlag: (key) => (key === "aeolus-target" ? "provider/id" : undefined),
    on(name, check) {
      if (name !== "before_provider_request") return;
      check({}, { model: { provider: "provider", id: "id" } });
      assert.equal(exit.mock.callCount(), 0);
      for (const model of [
        undefined,
        { provider: "other", id: "id" },
        { provider: "provider", id: "id-latest" },
      ])
        assert.throws(() => check({}, { model }), /78/);
    },
  });
});

test("Pi stops before transport if the selected model clamps the requested effort", async (t) => {
  const { default: routed } =
    await import("../src/modules/executors/pi/routing.ts");
  t.mock.method(process, "exit", (code: number) => {
    throw Error(String(code));
  });
  let level = "max";
  routed({
    registerFlag() {},
    getFlag: (key) =>
      key === "aeolus-target"
        ? "provider/id"
        : key === "aeolus-effort"
          ? "max"
          : undefined,
    getThinkingLevel: () => level,
    on(name, check) {
      if (name !== "before_provider_request") return;
      const ctx = { model: { provider: "provider", id: "id" } };
      check({}, ctx);
      level = "high";
      assert.throws(() => check({}, ctx), /78/);
    },
  });
});
