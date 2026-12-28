import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parse } from "smol-toml";
import type { Run } from "../src/core/db.ts";
import type { WorkProfile } from "../src/contracts/profile.ts";
import { codex } from "../src/modules/executors/codex/index.ts";
import {
  nativeHome,
  prepareHome,
} from "../src/modules/executors/codex/profile.ts";
import { codexFixture, settings, type Mode } from "./codex-fixture.ts";
import { profile } from "./executor-routing-fixture.ts";
import { setup } from "./fixture.ts";

const f = codexFixture();
after(f.remove);
// Neither may decide where an executor works.
process.env.CODEX_HOME = join(f.root, "somebody-else");
process.env.AEOLUS_HOME = f.state;
process.env.PATH = f.root + ":" + process.env.PATH;
process.env.TMPDIR = join(f.root, "tmp");
mkdirSync(process.env.TMPDIR);
mkdirSync(f.state, { mode: 0o700 });
const { runWorker } = await import("../src/control/worker.ts");
const { signIn, loginStatus } = await import("../src/cli/codex.ts");

const options = { adapter: "codex", home: f.home };
const work = {
  cwd: f.root,
  root: f.root,
  instructionsFile: join(f.root, "work/AGENTS.md"),
  skills: join(f.root, "work/skills"),
  mcp: join(f.root, "work/mcp.json"),
} as WorkProfile;
const sessions = join(f.state, "executors/codex/one/sessions");
const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const of = (calls: any[], method: string) =>
  calls.filter((c) => c.method === method).map((c) => c.params);

const observed = (file: string) => {
  const { retryAt, ...rest } = codex.observe!(file) ?? {};
  return "kind" in rest ? { ...rest, ...(retryAt && { retryAt }) } : undefined;
};

let jobs = 0;
// One assignment through the real worker and runner.
async function job(
  mode: Mode,
  run: Partial<Run> = {},
  { cancel = false, peers = 0, home = f.home } = {},
) {
  f.mode(mode);
  const base = join(f.root, "job-" + ++jobs);
  const service = base + ".service";
  const activity = base + ".activity";
  const executor = codex.launch(
    { adapter: "codex", home },
    { executor: "one", executorSession: "session-" + jobs, ...run } as Run,
    f.state,
    work,
    service,
    activity,
    peers,
  );
  const ended = runWorker(base, {
    adapter: "codex",
    prompt: "TASK",
    commandId: "command",
    executor,
  } as unknown as Parameters<typeof runWorker>[1]);
  if (cancel) {
    while (!existsSync(activity) || !/tool\.started/.test(text(activity)))
      await wait(20);
    writeFileSync(base + ".cancel", "");
  }
  await ended;
  const records = existsSync(activity)
    ? text(activity)
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
  return {
    done: read(base + ".done"),
    observation: observed(service),
    records,
    kinds: records.map((r) => r.kind),
    calls: f.calls(),
    args: executor.args.join(" "),
  };
}
const text = (file: string) => readFileSync(file, "utf8");

test("an assignment uses the chosen model with full access and returns only its report", async () => {
  const before = readdirSync(f.home);
  const { done, observation, kinds, records, calls, args } = await job(
    { text: "REPORT", command: true },
    {
      executorTarget: {
        platform: "p",
        model: "x",
        modelId: "gpt-x",
        effort: "high",
      },
    },
    { peers: 2 },
  );
  assert.deepEqual(done, { result: "REPORT" });
  assert.deepEqual(observation, { kind: "success", rejected: false });

  const [start] = of(calls, "thread/start");
  assert.equal(start.model, "gpt-x");
  assert.equal(start.sandbox, "danger-full-access");
  assert.equal(start.approvalPolicy, "never");
  assert.match(start.developerInstructions, /PREFERENCES/);
  assert.match(start.developerInstructions, /Stay within the assigned/);
  assert.match(start.developerInstructions, /at launch: 2\./);
  // Shared extensions only. A skill of the project stays as it is.
  assert.deepEqual(start.config.skills.config, [
    { path: join(f.root, "personal/SKILL.md"), enabled: false },
  ]);
  assert.equal(start.config.mcp_servers.docs.env.KEY, "PRIVATE KEY");
  assert.deepEqual(of(calls, "skills/extraRoots/set"), [
    { extraRoots: [work.skills] },
  ]);
  const [turn] = of(calls, "turn/start");
  assert.equal(turn.effort, "high");
  assert.deepEqual(turn.input, [{ type: "text", text: "TASK" }]);
  // Every user of this computer can read arguments.
  assert.doesNotMatch(args + calls[0].args, /TASK|PRIVATE|PREFERENCES/);

  assert.deepEqual(kinds, [
    "session.started",
    "request.started",
    "tool.started",
    "tool.update",
    "tool.ended",
    "request.started",
    "request.usage",
    "message.completed",
  ]);
  assert.equal(records[0].session, "session-1");
  assert.equal(records[4].outcome, "failed");
  assert.equal(records[6].tokens.context, 9);
  assert.doesNotMatch(JSON.stringify(records), /PRIVATE/);

  // The user's home is read and never written.
  assert.deepEqual(readdirSync(f.home), before);
  assert.equal(text(join(f.home, "config.toml")), settings);
  const own = join(sessions, "session-1");
  assert(calls.every((c) => c.home === own));
  assert.equal(lstatSync(own).mode & 0o777, 0o700);
  assert.equal(readlinkSync(join(own, "auth.json")), f.home + "/auth.json");
});

test("a revision continues its own thread and learns what changed", async () => {
  const [a, b] = await Promise.all([
    job({ text: "A" }, { executorSession: "a" }),
    job({ text: "A" }, { executorSession: "b" }),
  ]);
  assert.equal(a.done.result + b.done.result, "AA");
  const threads = ["a", "b"].map(
    (id) => read(join(sessions, id, "thread.json")).thread,
  );
  assert.notEqual(threads[0], threads[1]);

  const revision = { executorSession: "a", executorResume: true };
  let { calls } = await job({ text: "B" }, revision);
  assert.equal(of(calls, "thread/start").length, 0);
  assert.equal(of(calls, "thread/resume")[0].threadId, threads[0]);
  assert.equal(of(calls, "thread/inject_items").length, 0);

  f.put("work/AGENTS.md", "OTHER PREFERENCES");
  // They have to arrive before the next attempt can leave them out.
  const early = await job({ refuse: "thread/inject_items" }, revision);
  assert(early.done.error);
  assert.equal(of(early.calls, "turn/start").length, 0);
  ({ calls } = await job({ text: "B" }, revision, { peers: 1 }));
  const [{ items }] = of(calls, "thread/inject_items");
  assert.equal(items[0].role, "developer");
  assert.match(items[0].content[0].text, /^Replace the previous[^]*OTHER PREF/);
  assert.match(items[0].content[0].text, /at launch: 1\./);
  f.put("work/AGENTS.md", "PREFERENCES");

  // Never continue in a new or a foreign thread.
  const lost = await job({ text: "B" }, { ...revision, executorSession: "c" });
  assert(lost.done.error);
  assert.equal(lost.calls.length, 0);
  const foreign = await job({ text: "B", otherThread: threads[1] }, revision);
  assert(foreign.done.error);
  assert.equal(of(foreign.calls, "turn/start").length, 0);
  assert.equal(foreign.observation?.kind, undefined);
});

const http = (httpStatusCode: number) => ({
  codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode } },
});
const failures: [string, Mode, string | undefined, boolean?][] = [
  ["a refused key", { failed: http(401) }, "authentication", true],
  ["a missing balance", { failed: http(402) }, "quota", true],
  ["throttling", { failed: http(429) }, "throttled", true],
  ["an unavailable service", { failed: http(503) }, "platform", true],
  ["a broken service", { failed: http(500) }, "platform", false],
  [
    "a used-up plan",
    { failed: { codexErrorInfo: "usageLimitExceeded" } },
    "quota",
    true,
  ],
  [
    "an unknown model",
    { failed: { codexErrorInfo: "modelNotFound" } },
    "model",
    true,
  ],
  [
    "an unknown error",
    { failed: { codexErrorInfo: "other", message: "PRIVATE 401" } },
    undefined,
  ],
  [
    "a full answer",
    {
      failed: {
        codexErrorInfo: "other",
        message: "Incomplete response returned, reason: max_output_tokens",
      },
    },
    "output_limit",
    false,
  ],
  [
    "one uncertain request",
    { errors: [http(500)], failed: http(429) },
    "throttled",
    false,
  ],
  [
    "a refusal after work",
    { command: true, failed: http(429) },
    "throttled",
    false,
  ],
  ["a refusal after text", { text: "", failed: http(429) }, "throttled", false],
  ["a turn without a report", { text: "" }, undefined],
  ["a client that leaves", { leave: true }, undefined],
];
test("a failure names its kind and only a refusal before any work can be repeated", async () => {
  await Promise.all(
    failures.map(async ([name, mode, kind, rejected = false], i) => {
      // The stand-in reads its mode at the start, so each needs its own.
      const own = codexFixture();
      try {
        own.mode(mode);
        const base = join(own.root, "job");
        const { command, args } = codex.launch(
          { adapter: "codex", home: own.home },
          { executor: "one", executorSession: "s" + i } as Run,
          own.state,
          undefined,
          base + ".service",
        );
        const { runBounded } = await import("../src/core/program.ts");
        const { code, stdout } = await runBounded(
          command,
          args,
          own.root,
          "TASK",
          20000,
          new AbortController().signal,
          { ...process.env, PATH: own.root + ":" + process.env.PATH },
        );
        assert.equal(code, 1, name);
        assert.equal(stdout.toString(), "", name);
        assert.deepEqual(
          observed(base + ".service"),
          kind && { kind, rejected },
          name,
        );
      } finally {
        own.remove();
      }
    }),
  );
});

test("a refused revision stays with its thread and a used-up plan says when it returns", async () => {
  await job({ text: "A" }, { executorSession: "limited" });
  const resetsAt = Math.floor(Date.now() / 1000) + 600;
  const { observation, done, kinds } = await job(
    {
      limited: { primary: { usedPercent: 100, resetsAt } },
      failed: { codexErrorInfo: "usageLimitExceeded", message: "PRIVATE" },
    },
    { executorSession: "limited", executorResume: true },
  );
  assert.deepEqual(observation, {
    kind: "quota",
    rejected: false,
    retryAt: resetsAt * 1000,
  });
  assert.equal(kinds.at(-1), "request.failed");
  assert(done.error);
  const refused = await job({ refuse: "thread/start" });
  assert(refused.done.error);
  assert.equal(of(refused.calls, "turn/start").length, 0);
});

test("a cancelled assignment ends its client and reports nothing", async () => {
  const { done, observation, kinds } = await job(
    { hang: true },
    {},
    {
      cancel: true,
    },
  );
  assert.equal(done.result, "");
  assert.equal(observation, undefined);
  assert(!kinds.includes("message.completed"));
});

test("a session gets the settings without personal extensions", () => {
  const dir = join(f.root, "prepared");
  assert.equal(prepareHome(f.home, dir), true);
  // Codex changes its copy. The next launch starts from the user's file.
  writeFileSync(join(dir, "config.toml"), "changed = true");
  prepareHome(f.home, dir);
  const { model_providers, ...rest } = parse(text(join(dir, "config.toml")));
  assert.deepEqual(JSON.parse(JSON.stringify({ ...rest, model_providers })), {
    model_provider: "own",
    cli_auth_credentials_store: "file",
    model_instructions_file: join(f.home, "rules.md"),
    features: { plugins: false, apps: false, web_search: true },
    agents: { enabled: false },
    sqlite_home: dir,
    log_dir: join(dir, "log"),
    model_providers: {
      own: {
        name: "own",
        base_url: "http://127.0.0.1:1/v1",
        requires_openai_auth: true,
        request_max_retries: 0,
      },
    },
  });
  // A choice of the user stays. Then some attempts are not reported.
  f.put("other/config.toml", settings + "request_max_retries = 2\n");
  assert.equal(prepareHome(join(f.root, "other"), dir), false);
  assert(!existsSync(join(dir, "auth.json")));
  f.put("other/config.toml", "");
  assert.equal(prepareHome(join(f.root, "other"), dir), false);
});

test("a home is found by its setting and has to be private and complete", (t) => {
  assert.equal(
    nativeHome({ adapter: "codex" }, "one", f.state),
    join(f.state, "executors/codex/one"),
  );
  assert.equal(
    nativeHome({ adapter: "codex", home: "~/x" }, "one", f.state),
    join(homedir(), "x"),
  );
  for (const home of ["relative", "~other/x", 1, ""])
    assert.throws(
      () => codex.validate!({ adapter: "codex", home }),
      /absolute/,
    );
  assert.throws(
    () => codex.validate!({ adapter: "codex", profile: "x" }),
    /config\.toml/,
  );
  const issue = (home: string) =>
    codex.localIssue!("one", { adapter: "codex", home }, f.state, false);
  const check = join(f.root, "check");
  const config = "check/config.toml";
  assert.equal(issue(f.home), undefined);
  assert.equal(issue(check), "profile");
  f.put(config, settings);
  assert.equal(issue(check), "profile");
  f.put("check/auth.json", "{}");
  assert.equal(issue(check), undefined);
  chmodSync(join(check, "auth.json"), 0o640);
  assert.equal(issue(check), "profile");
  rmSync(join(check, "auth.json"));
  // A provider of the user can take its key from elsewhere.
  f.put(config, settings.replace("requires_openai_auth = true", ""));
  assert.equal(issue(check), undefined);
  f.put(config, "broken = ");
  assert.equal(issue(check), "profile");
  const path = process.env.PATH;
  t.after(() => (process.env.PATH = path));
  process.env.PATH = join(f.root, "empty");
  assert.equal(issue(f.home), "missing");
});

test("a health check asks once and leaves nothing behind", async () => {
  const check = (mode: Mode, signal = new AbortController().signal) => {
    f.mode(mode);
    const target = { platform: "p", model: "x", modelId: "gpt-x" };
    return codex.probe!("one", f.state, target, 8000, signal, options);
  };
  const before = readdirSync(f.state, { recursive: true }).length;
  assert.equal((await check({ text: "OK" }))?.kind, "success");
  const calls = f.calls();
  assert.equal(of(calls, "turn/start").length, 1);
  const [start] = of(calls, "thread/start");
  assert.equal(start.sandbox, "read-only");
  assert.equal(start.ephemeral, true);
  // The first error is the result. The client would try again.
  const refused = await check({ errors: [http(503)], hang: true });
  assert.equal(refused?.kind, "platform");
  assert.equal(refused?.rejected, true);
  assert.equal(await check({ hang: true }), undefined);
  const stop = new AbortController();
  const stopped = check({ text: "OK" }, stop.signal);
  stop.abort();
  assert.equal(await stopped.catch(() => undefined), undefined);
  assert.equal(readdirSync(f.state, { recursive: true }).length, before);
  assert.deepEqual(readdirSync(process.env.TMPDIR!), []);
  f.calls();
});

test("a deleted conversation takes its session along and nothing else", async () => {
  await job({ text: "A" }, { executorSession: "gone" });
  const dir = join(sessions, "gone");
  codex.forget!("one", f.state, "gone", false);
  assert(existsSync(dir));
  codex.forget!("one", f.state, "gone", true);
  assert(!existsSync(dir));
  assert(existsSync(join(f.home, "auth.json")));
  assert(existsSync(sessions));
  codex.forget!("one", f.state, "gone", true);
  codex.forget!("never-used", f.state, "gone", true);
  assert.throws(() => codex.forget!("one", f.state, "../one", true), /Invalid/);
  // A link must not lead the deletion elsewhere.
  symlinkSync(f.home, dir);
  assert.throws(() => codex.forget!("one", f.state, "gone", true), /Unsafe/);
  rmSync(dir);
  const alias = join(f.state, "executors/codex/linked");
  symlinkSync(join(f.state, "executors/codex/one"), alias);
  assert.throws(() => codex.forget!("linked", f.state, "a", true), /Unsafe/);
  assert(existsSync(join(sessions, "a")));
  rmSync(alias);
});

test("what is left of a subscription is read and an API login has nothing to read", async () => {
  const usage = (mode: Mode, home = f.home) => {
    f.mode(mode);
    return codex.readUsage!(
      "one",
      { adapter: "codex", home },
      f.state,
      { dir: f.root } as Parameters<NonNullable<typeof codex.readUsage>>[3],
      new AbortController().signal,
    );
  };
  const account = { type: "chatgpt" };
  const primary = { usedPercent: 25, resetsAt: 2e9, windowDurationMins: 300 };
  const limits = { rateLimits: { primary } };
  assert.deepEqual(await usage({ account, limits }), [
    { usedPercent: 25, resetsAt: 2e9, minutes: 300 },
  ]);
  assert(f.calls().every((c) => basename(c.home).startsWith("aeolus-codex-")));
  assert.deepEqual(await usage({ account: { type: "apiKey" } }), []);
  assert.deepEqual(await usage({}), []);
  assert(!f.calls().some((c) => c.method === "account/rateLimits/read"));
  // Without a login there is no reason to start the client.
  assert.deepEqual(await usage({ account, limits }, f.root + "/none"), []);
  assert.equal(f.calls().length, 0);
  // A failure is not the same as no subscription.
  await assert.rejects(usage({ account, refuse: "account/rateLimits/read" }));
  await assert.rejects(usage({ account, refuse: "account/read" }));
  assert.deepEqual(readdirSync(process.env.TMPDIR!), []);
  f.calls();
});

test("the login command fills the home of its alias only", () => {
  const home = join(f.root, "new/home");
  assert.equal(loginStatus(home), "not_logged_in");
  assert(!existsSync(home));
  signIn(home, "--api-key", "PRIVATE KEY");
  assert.equal(lstatSync(home).mode & 0o777, 0o700);
  assert.equal(loginStatus(home), "logged_in");
  signIn(home, "--no-browser");
  const store = ["-c", 'cli_auth_credentials_store="file"', "login"];
  assert.deepEqual(f.calls(), [
    { home, login: [...store, "--with-api-key"], input: "PRIVATE KEY" },
    { home, login: [...store, "status"] },
    { home, login: [...store, "--device-auth"] },
  ]);
  f.put("signed-out", "");
  assert.equal(loginStatus(home), "not_logged_in");
  rmSync(join(f.root, "signed-out"));
  // The user must see a file that others can read.
  chmodSync(join(home, "auth.json"), 0o644);
  assert.throws(() => loginStatus(home), /private/);
  renameSync(join(home, "auth.json"), join(f.root, "moved"));
  writeFileSync(
    join(home, "config.toml"),
    settings.replace("requires_openai_auth = true", ""),
  );
  assert.equal(loginStatus(home), "not_required");
  f.calls();
});

test("the daemon gives a refused assignment to the next platform once and shows the subscription", async (t) => {
  const d = await setup({
    executors: { first: { adapter: "codex" }, second: { adapter: "pi" } },
    modules: { quota: { enabled: false } },
  });
  t.after(d.close);
  const native = codexFixture(d.dir);
  native.put("state/executors/codex/first/config.toml", settings);
  native.put("state/executors/codex/first/auth.json", "{}");
  native.mode({
    failed: { codexErrorInfo: "usageLimitExceeded" },
    account: { type: "chatgpt" },
    limits: {
      rateLimits: {
        primary: { usedPercent: 100, resetsAt: 4e9, windowDurationMins: 300 },
      },
    },
  });
  profile(d.dir + "/state", "second");
  writeFileSync(
    d.dir + "/pi",
    "#!/bin/sh\ncat > /dev/null; echo run >> jobs; echo checked\n",
    { mode: 0o700 },
  );
  writeFileSync(
    d.dir + "/config/delegation.yaml",
    JSON.stringify({
      platforms: {
        codex: { executor: "first", models: { native: "gpt-x" } },
        pi: { executor: "second", models: { native: "two" } },
      },
      routes: { normal: { priority: ["codex", "pi"] } },
      defaultRoute: "normal",
      assignments: { code: { scope: "Implement code", model: "native" } },
    }),
  );
  await d.restart();
  const { runId } = await d.follow("stall");
  const { runs } = await d.until(
    (s) => s.runs.find((r: any) => r.id === runId).status === "completed",
  );
  const child = runs.find((r: any) => r.parent === runId);
  assert.equal(child.executor, "second");
  assert.equal(text(d.cwd + "/jobs"), "run\n");
  assert.equal(of(native.calls(), "turn/start").length, 1);
  const { executorAccounts, executorPlatforms } = await d.api("quota");
  assert.deepEqual(
    executorAccounts.map(({ id, items }: any) => ({ id, items })),
    [
      {
        id: "first",
        items: [
          {
            id: "300m",
            name: "5h",
            type: "window",
            unit: "%",
            remaining: 0,
            total: 100,
            resetsAt: 4e9,
          },
        ],
      },
    ],
  );
  assert.deepEqual(
    executorPlatforms.map((p: any) => p.id),
    ["codex", "pi"],
  );
});
