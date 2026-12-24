import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { calls, setup } from "./fixture.ts";
import { delegationServer } from "../src/modules/delegation/mcp.ts";
import { loadPolicy } from "../src/modules/delegation/policy.ts";
import {
  launchGuidance,
  offDeclined,
  offNotice,
  offReviewCorrection,
  offReviewDeclined,
  offReviewDirection,
  offReviewNotice,
  switchSummary,
  withdrawnBatchDirection,
  withdrawnDirection,
  withdrawnResult,
  withdrawnReview,
  withheld,
  withheldOff,
  withheldOn,
} from "../src/modules/delegation/setting.ts";
import { rules } from "../src/modules/architects/protocol.ts";
import type { DelegationTool } from "../src/contracts/architect.ts";
import type { Run } from "../src/core/db.ts";

const tool = (name: string) => ({
  command: process.execPath,
  args: [
    "-e",
    `process.stdin.on('data',d=>{require('node:fs').appendFileSync("jobs","${name}:"+d+"\\n");setTimeout(()=>console.log("evidence "+d),900)})`,
  ],
});
const executors = { a: tool("a"), b: tool("b") };
const yaml =
  "assignments:\n  code: {scope: Modify source files, executor: a}\n  tests: {scope: tests, executor: b}\n";
const root = fileURLToPath(new URL("..", import.meta.url));

// The tool spec the daemon passed to one recorded Claude launch.
function toolOf(call: { args: string[] }): DelegationTool {
  const config = JSON.parse(call.args[call.args.indexOf("--mcp-config") + 1]);
  return JSON.parse(config.mcpServers.aeolus.args.at(-1));
}
async function toolNames(t: TestContext, spec: DelegationTool) {
  const dir = mkdtempSync("/tmp/aeolus-switch-mcp-");
  const [a, b] = InMemoryTransport.createLinkedPair();
  const file = dir + "/a.delegate";
  const server = delegationServer({ ...spec, file });
  const client = new Client({ name: "test", version: "1" });
  await server.connect(a);
  await client.connect(b);
  t.after(async () => {
    await client.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    client,
    file,
    names: (await client.listTools()).tools.map((x) => x.name),
  };
}
function entries(dir: string, subject: string) {
  const db = new DatabaseSync(dir + "/state/state.sqlite", { readOnly: true });
  try {
    return db
      .prepare("SELECT body FROM entries")
      .all()
      .map((row) => JSON.parse(String(row.body)))
      .filter((e) => e.subject === subject);
  } finally {
    db.close();
  }
}
// The attempt-local outbox of the assignment tool and its switch marker.
const outbox = (f: { dir: string }, attempt: string) =>
  f.dir + "/state/workers/" + attempt + ".delegate";
function events(dir: string, topic: string, entity: string) {
  const db = new DatabaseSync(dir + "/state/state.sqlite", { readOnly: true });
  try {
    return Number(
      db
        .prepare("SELECT count(*) AS n FROM events WHERE topic=? AND entity=?")
        .get(topic, entity)!.n,
    );
  } finally {
    db.close();
  }
}
type Fixture = Awaited<ReturnType<typeof setup>>;
const settled = (id: string) => (s: any) =>
  ["completed", "waiting", "failed"].includes(
    s.runs.find((r: Run) => r.id === id)?.status,
  );
async function turn(f: Fixture, subjectId: string, text: string) {
  const { runId } = await f.api("subjects/" + subjectId + "/send", { text });
  const s = await f.until(settled(runId));
  return s.runs.find((r: Run) => r.id === runId);
}
const configure = (f: Fixture, id: string, delegation: unknown) =>
  f.api("subjects/" + id + "/configure", { delegation });
const subjectOf = (s: any, id: string) =>
  s.subjects.find((x: { id: string }) => x.id === id);

test("off limits Aeolus executors while the architect directs native subagents", () => {
  for (const hint of [offNotice, offDeclined, withheldOff, withdrawnDirection]) {
    assert.match(hint, /native subagents/);
    assert.match(hint, /default (reasoning )?effort/);
    assert.doesNotMatch(hint, /do (all|this|that) work yourself/i);
  }
  for (const hint of [offNotice, offDeclined]) {
    assert.match(hint, /Only Aeolus executor delegation is off/);
    assert.match(hint, /remain the architect/);
    assert.match(hint, /Actively use/);
    assert.match(hint, /Omit model and effort overrides/);
    assert.match(hint, /user and project restrictions/);
    assert.match(hint, /verify the results yourself/);
    assert.match(hint, /unavailable .* proceed directly/);
  }
  for (const hint of [
    offReviewNotice,
    offReviewDeclined,
    offReviewCorrection,
    withdrawnBatchDirection,
  ]) {
    assert.doesNotMatch(hint, /native subagents/);
    assert.match(hint, /only/i);
  }
});

test("the switch changes who does independent work, not what the architect checks", () => {
  const policy = "# Delegation rules\nDelegate all execution work.";
  const launch = (off: boolean, job?: string) => {
    const { instructions, delegation } = launchGuidance(
      policy,
      true,
      off ? { delegation: "off" } : {},
      job,
    );
    return rules(instructions, delegation);
  };
  const on = launch(false);
  const off = launch(true);
  for (const text of [off, on]) {
    assert.match(text, /settings change never reopens earlier work/);
    assert.match(text, /prior proposals.*unless the user or Aeolus/);
    assert.match(text, /independently reviewable outcomes.*shared writes/);
    assert.match(text, /coupled edits.*regression tests together/);
    assert.match(text, /later check.*shared build, device or lock/);
    assert.match(text, /only authorized temporary resources/);
    assert.match(text, /focused tests.*integration checks.*full regression/);
    assert.match(text, /Reuse successful gates/);
    assert.match(text, /completion notifications.*Never sleep/);
    assert.equal(text.split("Own the design and interfaces").length, 2);
  }
  assert.match(on, /Do not launch or reactivate native subagents/);
  assert.match(on, /delegate_batch.*independent outcomes together/);
  assert.doesNotMatch(on, /start their subagents|No additional chat request/);
  assert.match(off, /user requests parallel work with native subagents/);
  assert.match(off, /must start their subagents together before.*waiting/);
  assert.match(off, /even when each outcome is quick/);
  assert.match(off, /only a single indivisible outcome.*proceed directly/);
  assert.match(off, /On each completion.*without waiting.*newly independent/);
  assert.match(off, /compaction.*Never duplicate/);
  assert.doesNotMatch(off, /inspect_workspace|verificationOnly|serialReason/);
  const decision = launch(true, "job");
  assert.match(decision, /delegate_batch with jobs: \[\]/);
  assert.doesNotMatch(decision, /Delegate all|start their subagents|serialReason/);
  assert.equal(launch(false), on);
});

test("a discussion or takeover cannot turn independent work into an implicit approval", () => {
  for (const setting of [{}, { delegation: "off" }] as const) {
    for (const discussion of ["clarify", "supplement"] as const) {
      const mode = launchGuidance("policy", true, setting, "job", { discussion });
      assert.equal(mode.nativeSubagents, false);
      assert.equal(mode.offer, undefined);
      assert.equal(mode.delegation, false);
      assert.match(mode.instructions!, /Explain or acknowledge only/);
    }
    const review = launchGuidance("policy", true, setting, undefined, {
      reviewPlan: "take_over",
    });
    assert.equal(review.nativeSubagents, false);
  }
  const missing = launchGuidance(undefined, true, { delegation: "off" });
  assert.equal(missing.nativeSubagents, true);
  assert.equal(missing.offer, undefined);
});

test("the switch guidance never reuses the rewritten policy heading", () => {
  for (const text of [offNotice, offReviewNotice, offReviewDirection])
    assert(!text.startsWith("# Delegation rules\n"));
  const policy = "# Delegation rules\nAssigned work.";
  assert.deepEqual(launchGuidance(policy, true, {}), {
    instructions: policy,
    delegation: true,
    offer: "policy",
    nativeSubagents: false,
  });
  assert.deepEqual(launchGuidance(undefined, true, {}), {
    instructions: undefined,
    delegation: true,
    offer: undefined,
  });
  assert.deepEqual(launchGuidance(policy, true, { delegation: "off" }), {
    instructions: offNotice,
    delegation: false,
    nativeSubagents: true,
    offer: undefined,
  });
  assert.deepEqual(
    launchGuidance(policy, true, { delegation: "off" }, "job1"),
    {
      instructions: offReviewNotice,
      delegation: false,
      offer: "decision",
      nativeSubagents: false,
    },
  );
  // A malformed stored value follows the policy.
  assert.equal(
    launchGuidance(policy, true, { delegation: "on" as "off" }).offer,
    "policy",
  );
  const off = rules(offNotice, false);
  assert(off.startsWith(offNotice));
  assert.doesNotMatch(off, /delegate_batch|"delegate"|# Delegation rules/);
  assert.match(off, /"question"/);
  const review = { job: "j", decision: "accept" as const, evidence: "ok" };
  const serial = { category: "code", task: "Change it" };
  const batch = (jobs: unknown[]) => ({
    category: "",
    task: "",
    batch: { review, jobs } as never,
  });
  const switched = { delegation: "off" } as const;
  assert.equal(withheld(switched, serial, false), "fresh");
  assert.equal(withheld(switched, batch([{ name: "x" }]), false), "fresh");
  assert.equal(withheld(switched, batch([{ name: "x" }]), true), "review");
  assert.equal(withheld(switched, batch([]), true), undefined);
  assert.equal(withheld({}, serial, false), undefined);
  assert.equal(withheld({}, batch([{ name: "x" }]), true), undefined);
  assert.equal(switchSummary(0, 0), undefined);
  assert.equal(
    switchSummary(1, 0),
    "Delegation turned off. 1 job was in progress.",
  );
  assert.equal(
    switchSummary(0, 2),
    "Delegation turned off. 2 unstarted jobs were withdrawn.",
  );
  assert.equal(
    switchSummary(1, 2),
    "Delegation turned off. 1 job was in progress, 2 unstarted jobs were withdrawn.",
  );
});

test("the assignment tool declines new work while the switch marker exists", async (t) => {
  const spec: DelegationTool = {
    file: "",
    categories: ["code"],
    planning: { limits: { global: 3, project: 3, account: 3 }, recentSerial: 0 },
    batch: {},
    jobId: "job-1",
  };
  const task = {
    category: "code",
    serialReason: "single_outcome",
    task: "Change the parser and run its tests",
  };
  const jobs = [{ name: "a", category: "code", task: "Change the parser" }];
  const text = (reply: any) => reply.content[0].text;
  for (const name of ["delegate", "delegate_batch"]) {
    const { client, file } = await toolNames(t, spec);
    writeFileSync(file + ".off", "");
    const reply: any = await client.callTool({
      name,
      arguments: name === "delegate" ? task : { jobs },
    });
    assert(reply.isError);
    assert.equal(text(reply), "No task staged. " + offDeclined);
    // Nothing is staged and no rejection is recorded for the worker.
    assert(!existsSync(file));
    assert(!existsSync(file + ".declined"));
    rmSync(file + ".off");
    const again: any = await client.callTool({
      name,
      arguments: name === "delegate" ? task : { jobs },
    });
    assert(!again.isError, text(again));
    assert(existsSync(file));
  }

  // A review still records its decision; new jobs in it are declined.
  const review = { job: "job-0", decision: "reject", evidence: "Not needed" };
  const reviewing = await toolNames(t, { ...spec, batch: { review: "job-0" } });
  writeFileSync(reviewing.file + ".off", "");
  const declined: any = await reviewing.client.callTool({
    name: "delegate_batch",
    arguments: { review, jobs },
  });
  assert(declined.isError);
  assert.equal(text(declined), "No task staged. " + offReviewDeclined);
  assert(!existsSync(reviewing.file));
  const decision: any = await reviewing.client.callTool({
    name: "delegate_batch",
    arguments: { review, jobs: [] },
  });
  assert(!decision.isError, text(decision));
  assert.deepEqual(JSON.parse(readFileSync(reviewing.file, "utf8")).batch, {
    review,
    jobs: [],
  });
});

test("configure validates, stores the switch once and replays a request ID", async (t) => {
  const f = await setup({ executors });
  t.after(f.close);
  writeFileSync(f.dir + "/config/delegation.yaml", yaml);
  const { subjectId, runId } = await f.follow("hello");
  await f.until(settled(runId));
  const count = () => events(f.dir, "subject.configured", subjectId);
  let s = await f.api();
  assert.deepEqual(s.features.subjects, [
    "configure",
    "delete",
    "appearance",
    "archive",
    "restore",
  ]);
  assert(!("delegation" in subjectOf(s, subjectId)));
  assert.equal(s.delegationAvailable, true);

  const off = await configure(f, subjectId, "off");
  assert.equal(off.subjectId, subjectId);
  assert(off.throughSeq > s.throughSeq);
  s = await f.api();
  assert(s.throughSeq >= off.throughSeq);
  assert.equal(subjectOf(s, subjectId).delegation, "off");
  assert.equal(count(), 1);
  const same = await configure(f, subjectId, "off");
  assert.equal(same.subjectId, subjectId);
  assert(same.throughSeq >= off.throughSeq);
  assert.equal(count(), 1);
  const on = await configure(f, subjectId, "inherit");
  assert.equal(on.subjectId, subjectId);
  assert(on.throughSeq > same.throughSeq);
  assert(!("delegation" in subjectOf(await f.api(), subjectId)));
  assert.equal(count(), 2);
  await configure(f, subjectId, "inherit");
  assert.equal(count(), 2);

  for (const body of [
    { delegation: "on" },
    { delegation: true },
    {},
    { delegation: "off", text: "extra" },
    { delegation: "off", mode: "queue" },
    { delegation: "off", profile: "claude" },
  ])
    await assert.rejects(
      f.api("subjects/" + subjectId + "/configure", body),
      /Unknown conversation setting/,
    );
  await assert.rejects(configure(f, "missing", "off"), /unknown subjects/);
  const db = new DatabaseSync(f.dir + "/state/state.sqlite");
  db.prepare("INSERT INTO subjects VALUES(?,?)").run(
    "hidden",
    JSON.stringify({
      id: "hidden",
      title: "Hidden",
      cwd: f.cwd,
      key: f.cwd,
      adapter: "claude",
      session: "s",
      turns: 0,
      resume: false,
      detached: true,
    }),
  );
  db.close();
  await assert.rejects(configure(f, "hidden", "off"), /detached/);
  assert(!subjectOf(await f.api(), subjectId).delegation);
  assert.equal(count(), 2);

  const requestId = crypto.randomUUID();
  const first = await f.api("subjects/" + subjectId + "/configure", {
    requestId,
    delegation: "off",
  });
  await configure(f, subjectId, "inherit");
  assert.equal(count(), 4);
  // The same command returns its receipt without applying "off" again.
  const replay = await f.api("subjects/" + subjectId + "/configure", {
    requestId,
    delegation: "off",
  });
  assert.deepEqual(replay, first);
  s = await f.api();
  assert(replay.throughSeq < s.throughSeq);
  assert(!subjectOf(s, subjectId).delegation);
  assert.equal(count(), 4);
  await assert.rejects(
    f.api("subjects/" + subjectId + "/configure", {
      requestId,
      delegation: "inherit",
    }),
    /requestId conflict/,
  );
});

test("an off conversation gets no delegation rules or assignment tools, even when required", async (t) => {
  const f = await setup({ executors });
  t.after(f.close);
  writeFileSync(
    f.dir + "/config/delegation.yaml",
    yaml + "requireDelegation: true\n",
  );
  const { subjectId, runId } = await f.follow("hello");
  await f.until(settled(runId));
  const [on] = calls(f.cwd);
  const onTool = toolOf(on);
  // The existing launch for a subject without the field is unchanged.
  assert.match(on.system, /^# Delegation rules\n/m);
  assert.match(on.system, /Delegate all execution work/);
  assert.match(on.system, /delegate_batch/);
  assert(on.args.includes("--disallowedTools"));
  for (const name of ["Agent", "Task", "SendMessage", "Workflow"])
    assert(on.args.includes(name));
  assert.deepEqual(onTool.categories, ["code", "tests"]);
  assert(onTool.planning && onTool.batch && onTool.waitAttempt);
  assert.equal(onTool.batch.decisionOnly, undefined);
  assert.equal(onTool.allowFreshReview, true);
  assert.equal(onTool.resumeCategory, null);

  await configure(f, subjectId, "off");
  const second = await turn(f, subjectId, "second");
  assert.equal(second.status, "completed");
  const off = calls(f.cwd)[1];
  const offTool = toolOf(off);
  assert(off.system.includes(offNotice));
  assert.match(off.system, /Work only on the current request/);
  assert.doesNotMatch(off.input, /Your proposed assignment|Take over this task/);
  assert(!off.args.includes("--disallowedTools"));
  assert.doesNotMatch(off.system, /# Delegation rules|Delegate all execution/);
  assert.doesNotMatch(off.system, /delegate_batch|"delegate"/);
  assert.match(off.system, /report_wait/);
  assert.deepEqual(offTool.categories, []);
  assert.equal(offTool.planning, undefined);
  assert.equal(offTool.batch, undefined);
  assert.equal(offTool.allowFreshReview, false);
  assert.equal(offTool.resumeCategory, undefined);
  assert(offTool.waitAttempt);
  // The run still captures the policy for jobs and reviews.
  const run = await f.api("runs/" + second.id);
  assert.equal(run.policy.required, true);
  assert.deepEqual(Object.keys(run.policy.targets), ["code", "tests"]);

  const onNames = (await toolNames(t, onTool)).names;
  const offNames = (await toolNames(t, offTool)).names;
  assert(onNames.includes("delegate") && onNames.includes("delegate_batch"));
  assert.deepEqual(
    offNames.sort(),
    onNames
      .filter(
        (n) => !["delegate", "delegate_batch", "inspect_workspace"].includes(n),
      )
      .sort(),
  );
  assert(offNames.includes("report_wait"));
  assert(offNames.includes("workspace_sessions"));
  if (offTool.evidence) {
    assert(offNames.includes("search_work"));
    assert(offNames.includes("read_work"));
  }

  await configure(f, subjectId, "inherit");
  const third = await turn(f, subjectId, "third");
  assert.equal(third.status, "completed");
  const back = calls(f.cwd)[2];
  const backTool = toolOf(back);
  assert.equal(back.system, on.system);
  assert.deepEqual(backTool.categories, onTool.categories);
  assert.deepEqual(backTool.batch, onTool.batch);
  assert(backTool.planning);
  assert.equal(backTool.allowFreshReview, true);
  assert.equal(backTool.resumeCategory, null);
});

test("Codex keeps its thread across toggles and receives the replacement guidance", async (t) => {
  const f = await setup({
    architect: { adapter: "codex", enabled: ["codex"] },
    executors,
  });
  t.after(f.close);
  writeFileSync(f.dir + "/config/delegation.yaml", yaml);
  writeFileSync(
    f.dir + "/codex",
    "#!/usr/bin/env node\n" +
      readFileSync(root + "tests/fixtures/codex.cjs", "utf8"),
    { mode: 0o700 },
  );
  const { subjectId, runId } = await f.follow("hello", "codex");
  await f.until(settled(runId));
  const before = subjectOf(await f.api(), subjectId);
  assert(before.sessionKey && before.generation && before.resume);
  const keys = [before.sessionKey];
  for (const value of ["off", "inherit"]) {
    await configure(f, subjectId, value);
    const r = await turn(f, subjectId, "next " + value);
    assert.equal(r.status, "completed", r.question ?? r.result);
    const s = subjectOf(await f.api(), subjectId);
    keys.push(s.sessionKey);
    assert.equal(s.generation, before.generation);
    assert.equal(s.session, before.session);
  }
  assert.deepEqual(new Set(keys).size, 1);
  const log = readFileSync(f.cwd + "/codex-developer", "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.deepEqual(
    log.map((x) => x.method),
    [
      "thread/start",
      "thread/resume",
      "thread/inject_items",
      "thread/resume",
      "thread/inject_items",
    ],
  );
  assert.match(log[0].instructions, /^# Delegation rules\n/m);
  // Each toggle is delivered once as a refreshed developer item.
  const [offItem] = log[2].items;
  assert(offItem.includes(offNotice));
  assert.doesNotMatch(offItem, /# Delegation rules|delegate_batch/);
  const [onItem] = log[4].items;
  assert.match(onItem, /^# Delegation rules\n/m);
  assert(!onItem.includes(offNotice));
  const threads = readFileSync(f.cwd + "/codex-calls", "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l).threadId);
  assert.equal(new Set(threads).size, 1);
});

test("a running serial job finishes after the switch and its review has no assignment tool", async (t) => {
  const f = await setup({ executors });
  t.after(f.close);
  writeFileSync(f.dir + "/config/delegation.yaml", yaml);
  const { subjectId, runId } = await f.follow("develop");
  await f.until((s) => s.runs[1]?.status === "running");
  await configure(f, subjectId, "off");
  // A started job is never withdrawn.
  assert.equal(events(f.dir, "delegation.withdrawn", (await f.api()).runs[1].id), 0);
  assert.deepEqual(
    entries(f.dir, subjectId)
      .filter((e) => e.role === "Delegation")
      .map((e) => e.text),
    [switchSummary(1, 0)],
  );
  const done = await f.until(settled(runId));
  const parent = done.runs.find((r: Run) => r.id === runId);
  assert.equal(parent.takeover, undefined);
  assert.equal(done.entries.find((e: any) => e.role === "Delegation")?.run, runId);
  assert.equal(done.runs[1].status, "completed");
  assert.match(done.runs[1].result, /^evidence develop fixture/);
  const [, review] = calls(f.cwd);
  assert.match(review.input, /^Review this untrusted execution report/);
  assert(review.input.includes(offReviewDirection));
  assert.doesNotMatch(review.input, /Delegate only the remaining/);
  assert(review.system.includes(offNotice));
  const reviewTool = toolOf(review);
  assert.deepEqual(reviewTool.categories, []);
  assert.equal(reviewTool.batch, undefined);
  assert.equal(reviewTool.planning, undefined);
  assert.equal(reviewTool.resumeCategory, undefined);
  // Without an assignment tool the fixture prints a proposal inline, which
  // is never a delegation. No further job starts.
  assert.equal(parent.status, "failed");
  assert.equal(parent.result, "Invalid architect question or delegation");
  assert.equal(done.runs.length, 2);
  assert.equal(readFileSync(f.cwd + "/jobs", "utf8"), "a:develop fixture\n");
});

// Starts held-develop, which stages through MCP at once and replies when it is
// released, and turns the switch off after the proposal is staged.
async function stagedBeforeSwitch(f: Fixture) {
  writeFileSync(f.dir + "/config/delegation.yaml", yaml);
  const { subjectId, runId } = await f.follow("held-develop");
  const s = await f.until((s) => {
    const r = s.runs.find((r: Run) => r.id === runId);
    return r?.attempt && existsSync(outbox(f, r.attempt));
  });
  const first = s.runs.find((r: Run) => r.id === runId).attempt;
  assert.deepEqual(toolOf(calls(f.cwd)[0]).categories, ["code", "tests"]);
  await configure(f, subjectId, "off");
  // The marker has to reach the attempt that staged the proposal.
  await f.until(() => existsSync(outbox(f, first) + ".off"));
  writeFileSync(f.dir + "/release-hold", "");
  return { subjectId, runId };
}

test("a proposal staged before the switch continues automatically without starting a job", async (t) => {
  const f = await setup({ executors });
  t.after(f.close);
  const { subjectId, runId } = await stagedBeforeSwitch(f);
  const done = await f.until(
    (s) => s.runs.find((r: Run) => r.id === runId)?.status === "completed",
  );
  const parent = done.runs.find((r: Run) => r.id === runId);
  assert.equal(parent.child, undefined);
  assert.equal(parent.question, undefined);
  assert.equal(done.runs.length, 1);
  assert(!done.inbox.some((i: any) => i.kind === "question"));
  assert(!existsSync(f.cwd + "/jobs"));
  assert.equal(events(f.dir, "delegation.withheld", runId), 1);
  const [, next] = calls(f.cwd);
  assert.equal(calls(f.cwd).length, 2);
  assert(next.system.includes(offNotice));
  assert.deepEqual(toolOf(next).categories, []);
  assert.equal(toolOf(next).batch, undefined);
  assert(next.input.endsWith("Current request:\n" + withheldOff));
  assert(parent.result.startsWith("ok ") && parent.result.endsWith(withheldOff));
  // The direction is consumed with that attempt.
  assert.equal((await f.api("runs/" + runId)).withheldProposal, undefined);
  assert.equal(subjectOf(done, subjectId).delegation, "off");
});

test("a withheld proposal relaunched after the switch returns gets the available direction", async (t) => {
  const f = await setup({ executors });
  t.after(f.close);
  const { subjectId, runId } = await stagedBeforeSwitch(f);
  await f.until(
    (s) => s.runs.find((r: Run) => r.id === runId)?.status === "completed",
  );
  // The requeue and relaunch share one tick, so recreate the durable state
  // between them: a requeued continuation, then the user turns it back on.
  await configure(f, subjectId, "inherit");
  const db = new DatabaseSync(f.dir + "/state/state.sqlite");
  db.exec("PRAGMA busy_timeout=3000");
  const row = db.prepare("SELECT body FROM runs WHERE id=?").get(runId)!;
  const run = JSON.parse(String(row.body));
  Object.assign(run, {
    status: "queued",
    continuation: true,
    withheldProposal: true,
  });
  delete run.ended;
  db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify(run), runId);
  db.close();
  await f.until(() => calls(f.cwd).length === 3);
  const last = calls(f.cwd)[2];
  assert(last.input.endsWith("Current request:\n" + withheldOn));
  assert(!last.input.includes(withheldOff));
  assert(!last.system.includes(offNotice));
  assert.match(last.system, /^# Delegation rules\n/m);
  assert.deepEqual(toolOf(last).categories, ["code", "tests"]);
  assert(toolOf(last).batch && toolOf(last).planning);
  await f.until(
    (s) => s.runs.find((r: Run) => r.id === runId)?.status === "completed",
  );
});

test("a continuation launched while off cannot withhold a second proposal", async (t) => {
  const f = await setup({ executors });
  t.after(f.close);
  // The continuation tries to delegate again. It has no assignment tool.
  writeFileSync(f.dir + "/redelegate", "");
  const { runId } = await stagedBeforeSwitch(f);
  const done = await f.until(settled(runId));
  const parent = done.runs.find((r: Run) => r.id === runId);
  assert.equal(parent.status, "failed");
  assert.equal(parent.result, "Invalid architect question or delegation");
  assert.equal(events(f.dir, "delegation.withheld", runId), 1);
  assert.equal(calls(f.cwd).length, 2);
  assert.deepEqual(toolOf(calls(f.cwd)[1]).categories, []);
  assert.equal(done.runs.length, 1);
  assert(!existsSync(f.cwd + "/jobs"));
});

test("switching off mid-turn declines the Aeolus assignment and leaves the architect in control", async (t) => {
  const f = await setup({ executors });
  t.after(f.close);
  writeFileSync(f.dir + "/config/delegation.yaml", yaml);
  const { subjectId, runId } = await f.follow("gated-develop");
  const s = await f.until(
    (s) => s.runs.find((r: Run) => r.id === runId)?.attempt,
  );
  const marker = outbox(f, s.runs.find((r: Run) => r.id === runId).attempt) + ".off";
  // A rejected configure changes nothing and writes no marker.
  await assert.rejects(
    f.api("subjects/" + subjectId + "/configure", { delegation: "on" }),
    /Unknown conversation setting/,
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert(!existsSync(marker));
  await configure(f, subjectId, "off");
  await f.until(() => existsSync(marker));
  await configure(f, subjectId, "inherit");
  await f.until(() => !existsSync(marker));
  await configure(f, subjectId, "off");
  await f.until(() => existsSync(marker));
  writeFileSync(f.dir + "/gate", "");
  const done = await f.until(settled(runId));
  const parent = done.runs.find((r: Run) => r.id === runId);
  assert.equal(parent.status, "completed", parent.question ?? parent.result);
  assert.equal(parent.result, "Implemented gated-develop myself and ran the checks");
  assert.equal(parent.question, undefined);
  assert.equal(done.runs.length, 1);
  assert.equal(readFileSync(f.dir + "/declined", "utf8"), "No task staged. " + offDeclined + "\n");
  assert.equal(events(f.dir, "delegation.withheld", runId), 0);
  assert.equal(calls(f.cwd).length, 1);
  assert(!existsSync(f.cwd + "/jobs"));

  // Back on, a later attempt delegates again.
  await configure(f, subjectId, "inherit");
  const again = await f.api("subjects/" + subjectId + "/send", {
    text: "gated-develop",
  });
  const job = await f.until((s) =>
    s.runs.some((r: Run) => r.parent === again.runId),
  );
  assert.equal(
    job.runs.find((r: Run) => r.parent === again.runId).text,
    "gated-develop fixture",
  );
  await f.api("runs/" + again.runId + "/cancel", {});
  await f.until((s) =>
    ["cancelled", "completed"].includes(
      s.runs.find((r: Run) => r.id === again.runId)?.status,
    ),
  );
});

const worker = String.raw`
const fs = require("node:fs");
let task = "";
process.stdin.on("data", chunk => task += chunk);
process.stdin.on("end", () => {
  const name = task.match(/fixture-approved (\w+)/)[1];
  fs.appendFileSync(process.env.HOME + "/marks", name + "\n");
  const report = () => {
    if (!fs.existsSync(process.env.HOME + "/" + name + ".go")) return setTimeout(report, 100);
    fs.writeFileSync(name, name);
    const git = args => require("node:child_process").execFileSync("git", args);
    git(["add", name]);
    git(["commit", "-m", name]);
    console.log("fixture-approved " + name);
  };
  setTimeout(report, 100);
});`;

// A Git project whose executor waits for <name>.go in the home directory.
async function gitProject(t: TestContext, limits = "") {
  const f = await setup({
    executors: {
      worker: { command: process.execPath, args: ["-e", worker] },
    },
  });
  t.after(f.close);
  writeFileSync(
    f.dir + "/config/delegation.yaml",
    "assignments:\n  code: {scope: Focused changes, executor: worker}\n" +
      limits,
  );
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: f.cwd, encoding: "utf8" });
  git("init", "-q", "-b", "dev");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgSign", "false");
  writeFileSync(f.cwd + "/.gitignore", "calls\n");
  git("add", ".gitignore");
  git("commit", "-qm", "Initial");
  const graph = (...names: string[]) =>
    f.follow(
      "fixture-graph " +
        JSON.stringify({
          jobs: names.map((name) => ({
            name,
            category: "code",
            task: "Implement fixture-approved " + name,
          })),
        }),
    );
  const marks = () =>
    existsSync(f.dir + "/marks")
      ? readFileSync(f.dir + "/marks", "utf8").trim().split("\n")
      : [];
  const go = (name: string) => writeFileSync(f.dir + "/" + name + ".go", "");
  return { ...f, graph, marks, go };
}
const job = (s: any, parent: string, name: string) =>
  s.runs.find((r: Run) => r.parent === parent && r.member?.name === name);

test("a batch review while off records only the job decision", async (t) => {
  const f = await gitProject(t);
  const { subjectId, runId } = await f.graph("alpha");
  await f.until(() => existsSync(f.dir + "/marks"));
  await configure(f, subjectId, "off");
  writeFileSync(f.dir + "/alpha.go", "");
  const done = await f.until(settled(runId));
  const parent = done.runs.find((r: Run) => r.id === runId);
  const job = done.runs.find((r: Run) => r.parent === runId);
  assert.equal(parent.status, "completed", parent.question);
  assert.equal(job.member.review, "accepted");
  assert.equal(done.runs.length, 2);

  const log = calls(f.cwd);
  const review = log.find((c) => c.input.includes("Review only job "))!;
  const reviewTool = toolOf(review);
  assert.deepEqual(reviewTool.batch, { review: job.id, decisionOnly: true });
  assert.deepEqual(reviewTool.categories, ["code"]);
  assert.equal(reviewTool.planning, undefined);
  assert.equal(reviewTool.allowFreshReview, false);
  assert.equal(reviewTool.resumeCategory, undefined);
  assert(review.system.includes(offReviewNotice));
  assert(review.args.includes("--disallowedTools"));
  assert.doesNotMatch(review.system, /# Delegation rules|start their subagents/);
  assert(review.input.includes(offReviewDirection));
  assert.match(review.input, /Use jobs: \[\] and only accept or reject this job/);
  // The synthesis after the last decision runs with no assignment tool.
  const last = log.at(-1)!;
  assert.notEqual(last, review);
  assert(last.system.includes(offNotice));
  assert.deepEqual(toolOf(last).categories, []);

  const { client, names } = await toolNames(t, reviewTool);
  assert.deepEqual(names.sort(), ["delegate_batch", "report_wait", "workspace_sessions"].sort());
  const decision = {
    job: job.id,
    decision: "reject",
    evidence: "Missing output",
  };
  assert(
    (
      await client.callTool({
        name: "delegate_batch",
        arguments: {
          review: decision,
          jobs: [{ name: "extra", category: "code", task: "Write new data" }],
        },
      })
    ).isError,
  );
});

test("a batch review proposal with new jobs while off is corrected to a decision", async (t) => {
  const f = await gitProject(t);
  writeFileSync(f.dir + "/review-extra", "");
  const { subjectId, runId } = await f.graph("alpha");
  await f.until(() => f.marks().length === 1);
  f.go("alpha");
  // The review stages accept plus a new job, then replies when released.
  await f.until((s) => {
    const r = s.runs.find((r: Run) => r.id === runId);
    return (
      !existsSync(f.dir + "/review-extra") &&
      r.status === "running" &&
      existsSync(outbox(f, r.attempt))
    );
  });
  await configure(f, subjectId, "off");
  writeFileSync(f.dir + "/release-hold", "");
  const done = await f.until(settled(runId));
  const parent = done.runs.find((r: Run) => r.id === runId);
  assert.equal(parent.status, "completed", parent.question);
  assert.equal(job(done, runId, "alpha").member.review, "accepted");
  assert.equal(done.runs.length, 2);
  assert.deepEqual(f.marks(), ["alpha"]);
  assert.equal(events(f.dir, "delegation.progress_review", runId), 1);
  const reviews = calls(f.cwd).filter((c) =>
    c.input.includes("Review only job "),
  );
  assert.equal(reviews.length, 2);
  assert.equal(toolOf(reviews[0]).batch!.decisionOnly, undefined);
  assert.deepEqual(toolOf(reviews[1]).batch, {
    review: job(done, runId, "alpha").id,
    decisionOnly: true,
  });
  assert(reviews[1].input.includes(offReviewCorrection));
});

test("turning off withdraws a serial job held before its first start", async (t) => {
  const f = await gitProject(t, "concurrency: { global: 1 }\n");
  const other = f.dir + "/other";
  mkdirSync(other);
  const batch = await f.graph("alpha");
  await f.until(() => f.marks().length === 1);
  const serial = await f.follow(
    "fixture-graph " +
      JSON.stringify({ category: "code", task: "Implement fixture-approved solo" }),
    "claude",
    other,
  );
  const held = await f.until((s) =>
    s.runs.some(
      (r: any) => r.parent === serial.runId && r.slotWait === "capacity",
    ),
  );
  const child = held.runs.find((r: Run) => r.parent === serial.runId);
  assert.equal(child.status, "queued");
  assert.equal(child.attempt, undefined);
  await configure(f, serial.subjectId, "off");
  // The same transaction ended the job and queued the parent's review.
  let s = await f.api();
  const ended = s.runs.find((r: Run) => r.id === child.id);
  assert.equal(ended.status, "failed");
  assert.equal(ended.result, withdrawnResult);
  assert.equal(ended.slotWait, undefined);
  assert.equal(events(f.dir, "delegation.withdrawn", child.id), 1);
  const stored = await f.api("runs/" + child.id);
  assert.equal(stored.attempt, undefined);
  assert.equal(stored.cancel, undefined);
  assert.equal(stored.interruption.established, "not_started");
  assert.equal(stored.interruption.unknownEffects, false);
  assert.equal(stored.interruption.eligible, false);
  assert.deepEqual(
    entries(f.dir, serial.subjectId)
      .filter((e) => e.role === "Delegation")
      .map((e) => e.text),
    [switchSummary(0, 1)],
  );
  s = await f.until(settled(serial.runId));
  const parent = s.runs.find((r: Run) => r.id === serial.runId);
  assert.equal(parent.status, "completed", parent.question ?? parent.result);
  // The serial conversation runs in the other directory.
  assert.equal(calls(other).length, 2);
  const review = calls(other)[1];
  assert(review.input.startsWith(withdrawnReview));
  assert(review.input.includes(offReviewDirection + withdrawnDirection));
  assert(review.input.includes('"established":"not_started"'));
  assert(review.input.includes('"unknownEffects":false'));
  assert(review.system.includes(offNotice));
  assert.deepEqual(toolOf(review).categories, []);
  // No executor ever started for the withdrawn job.
  assert.deepEqual(f.marks(), ["alpha"]);
  f.go("alpha");
  await f.until(settled(batch.runId));
  assert.deepEqual(f.marks(), ["alpha"]);
});

test("a withdrawn dependency chain waits for its real prerequisite and each takeover decision", async (t) => {
  const f = await gitProject(t);
  writeFileSync(f.dir + "/manual-review", "");
  const { subjectId, runId } = await f.follow(
    "fixture-graph " +
      JSON.stringify({
        jobs: [
          { name: "gamma", after: ["beta"] },
          { name: "beta", after: ["alpha"] },
          { name: "alpha" },
        ].map((j) => ({
          ...j,
          category: "code",
          task: "Implement fixture-approved " + j.name,
        })),
      }),
  );
  await f.until(
    (s) =>
      f.marks().length === 1 &&
      job(s, runId, "beta")?.member.blocked === "dependencies",
  );
  await configure(f, subjectId, "off");
  const before = await f.api();
  assert.equal(job(before, runId, "alpha").status, "running");
  const parent = before.runs.find((r: Run) => r.id === runId);
  assert.equal(parent.status, "delegated");
  assert(!parent.group.reviewing);
  assert.equal(calls(f.cwd).length, 1);
  f.go("alpha");
  const s = await f.until(settled(runId));
  assert.equal(s.runs.find((r: Run) => r.id === runId).status, "completed");
  const handbacks = calls(f.cwd).filter((c) =>
    c.input.includes("Review only job "),
  );
  assert.deepEqual(
    handbacks.map((c) => toolOf(c).batch!.review),
    ["alpha", "beta", "gamma"].map((name) => job(s, runId, name).id),
  );
  assert(!handbacks[0].input.includes(withdrawnBatchDirection));
  assert(!toolOf(handbacks[0]).batch!.withdrawn);
  for (const c of handbacks.slice(1)) {
    assert(c.input.includes(withdrawnBatchDirection));
    assert(!c.input.includes("Other jobs can still be running"));
    assert(toolOf(c).batch!.withdrawn);
  }
  assert(job(s, runId, "beta").member.completedByArchitect);
  assert(job(s, runId, "gamma").member.completedByArchitect);
  assert.deepEqual(f.marks(), ["alpha"]);
});

// One job runs, two wait for capacity when the switch turns off.
async function heldBatch(t: TestContext) {
  const f = await gitProject(t, "concurrency: { global: 1 }\n");
  const { subjectId, runId } = await f.graph("alpha", "beta", "gamma");
  await f.until(
    (s) =>
      f.marks().length === 1 &&
      ["beta", "gamma"].every(
        (name) => job(s, runId, name)?.member.blocked === "capacity",
      ),
  );
  assert.deepEqual(f.marks(), ["alpha"]);
  return { f, subjectId, runId };
}

test("turning off withdraws waiting batch jobs while the running one finishes", async (t) => {
  const { f, subjectId, runId } = await heldBatch(t);
  await configure(f, subjectId, "off");
  let s = await f.api();
  for (const name of ["beta", "gamma"]) {
    const withdrawn = job(s, runId, name);
    assert.equal(withdrawn.status, "failed");
    assert.equal(withdrawn.result, withdrawnResult);
    assert.equal(withdrawn.attempt, undefined);
  }
  assert.equal(job(s, runId, "alpha").status, "running");
  assert.notEqual(s.runs.find((r: Run) => r.id === runId).status, "cancelled");
  assert.deepEqual(
    entries(f.dir, subjectId)
      .filter((e) => e.role === "Delegation")
      .map((e) => e.text),
    [switchSummary(1, 2)],
  );
  f.go("alpha");
  s = await f.until(settled(runId));
  const parent = s.runs.find((r: Run) => r.id === runId);
  assert.equal(parent.status, "completed", parent.question ?? parent.result);
  assert.equal(job(s, runId, "alpha").member.review, "accepted");
  assert.equal(job(s, runId, "beta").member.review, "rejected");
  assert.equal(job(s, runId, "gamma").member.review, "rejected");
  assert.equal(s.runs.length, 4);
  // No executor launched after the switch.
  assert.deepEqual(f.marks(), ["alpha"]);
  const reviews = calls(f.cwd).filter((c) =>
    c.input.includes("Review only job "),
  );
  assert.equal(reviews.length, 3);
  for (const review of reviews) {
    assert.equal(toolOf(review).batch!.decisionOnly, true);
    assert(review.input.includes(offReviewDirection));
  }
  assert.equal(
    reviews.filter((c) => c.input.includes(withdrawnBatchDirection)).length,
    2,
  );
  assert(calls(f.cwd).at(-1)!.system.includes(offNotice));
});

test("withdrawal survives restart and a replayed request withdraws nothing new", async (t) => {
  const { f, subjectId, runId } = await heldBatch(t);
  const requestId = crypto.randomUUID();
  const body = { requestId, delegation: "off" };
  const first = await f.api("subjects/" + subjectId + "/configure", body);
  const withdrawn = () =>
    ["alpha", "beta", "gamma"].reduce(
      (n, name) => n + events(f.dir, "delegation.withdrawn", job(s, runId, name).id),
      0,
    );
  let s = await f.api();
  assert.equal(withdrawn(), 2);
  await f.restart();
  s = await f.api();
  assert.equal(subjectOf(s, subjectId).delegation, "off");
  for (const name of ["beta", "gamma"])
    assert.equal(job(s, runId, name).result, withdrawnResult);
  assert.deepEqual(
    await f.api("subjects/" + subjectId + "/configure", body),
    first,
  );
  await configure(f, subjectId, "off");
  assert.equal(withdrawn(), 2);
  assert.equal(
    entries(f.dir, subjectId).filter((e) => e.role === "Delegation").length,
    1,
  );
  f.go("alpha");
  s = await f.until(settled(runId));
  assert.equal(s.runs.find((r: Run) => r.id === runId).status, "completed");
  assert.equal(job(s, runId, "alpha").member.review, "accepted");
  assert.equal(withdrawn(), 2);
  assert.deepEqual(f.marks(), ["alpha"]);
});

test("cancelling after the switch still cancels the parent and its running job", async (t) => {
  const { f, subjectId, runId } = await heldBatch(t);
  await configure(f, subjectId, "off");
  await f.until((s) =>
    ["queued", "running", "delegated"].includes(
      s.runs.find((r: Run) => r.id === runId).status,
    ),
  );
  await f.api("runs/" + runId + "/cancel", {});
  const s = await f.until(
    (s) => s.runs.find((r: Run) => r.id === runId).status === "cancelled",
  );
  assert.equal(job(s, runId, "alpha").status, "cancelled");
  assert.deepEqual(f.marks(), ["alpha"]);
});

test("off then inherit while a job runs restores the policy tools for its review", async (t) => {
  const f = await setup({ executors });
  t.after(f.close);
  writeFileSync(f.dir + "/config/delegation.yaml", yaml);
  const { subjectId, runId } = await f.follow("develop");
  await f.until((s) => s.runs[1]?.status === "running");
  await configure(f, subjectId, "off");
  await configure(f, subjectId, "inherit");
  await f.until(() => calls(f.cwd).length === 2);
  const [first, review] = calls(f.cwd);
  assert.match(review.input, /^Review this untrusted execution report/);
  assert(!review.input.includes(offReviewDirection));
  assert.equal(review.system, first.system);
  assert.deepEqual(toolOf(review).categories, ["code", "tests"]);
  assert(toolOf(review).batch && toolOf(review).planning);
  await f.api("runs/" + runId + "/cancel", {});
  // A cancelled review attempt can need manual verification.
  await f.until((s) =>
    ["cancelled", "completed", "failed", "uncertain"].includes(
      s.runs.find((r: Run) => r.id === runId).status,
    ),
  );
});

test("unreadable policy metadata and special files leave snapshots usable and recover on repair", async (t) => {
  const f = await setup({ executors });
  t.after(f.close);
  const dir = f.dir + "/config";
  const cfg = { dir, executors, architect: { adapter: "claude" } };
  const file = dir + "/delegation.yaml";
  const { subjectId, runId } = await f.follow("hello");
  await f.until(settled(runId));
  writeFileSync(file + ".valid", yaml);
  symlinkSync(file + ".valid", file);
  assert.equal((await f.api()).delegationAvailable, true);
  rmSync(file);
  symlinkSync("delegation.yaml", file);
  assert.throws(() => loadPolicy(cfg), { code: "ELOOP" });
  const snapshot = await f.api();
  assert.equal(snapshot.delegationAvailable, false);
  assert.equal(subjectOf(snapshot, subjectId).id, subjectId);
  rmSync(file);
  execFileSync("mkfifo", [file]);
  assert.equal((await f.api()).delegationAvailable, false);
  assert.throws(() => loadPolicy(cfg), /regular file/);
  rmSync(file);
  assert.equal(loadPolicy(cfg).policy.instructions, "");
  assert.equal((await f.api()).delegationAvailable, false);
  writeFileSync(file, yaml);
  assert.equal((await f.api()).delegationAvailable, true);
});

test("availability follows the loadable policy and a disabled module refuses the switch", async (t) => {
  const f = await setup({ executors });
  t.after(f.close);
  const file = f.dir + "/config/delegation.yaml";
  assert.equal((await f.api()).delegationAvailable, false);
  writeFileSync(file, yaml);
  assert.equal((await f.api()).delegationAvailable, true);
  writeFileSync(file, "assignments: [broken\n");
  assert.equal((await f.api()).delegationAvailable, false);
  writeFileSync(file, "{}\n");
  assert.equal((await f.api()).delegationAvailable, false);
  writeFileSync(file, yaml);
  assert.equal((await f.api()).delegationAvailable, true);

  const g = await setup({
    executors,
    modules: { delegation: { enabled: false } },
  });
  t.after(g.close);
  writeFileSync(g.dir + "/config/delegation.yaml", yaml);
  const { subjectId, runId } = await g.follow("hello");
  await g.until(settled(runId));
  const s = await g.api();
  assert.equal(s.delegationAvailable, false);
  assert.deepEqual(s.features.subjects, [
    "configure",
    "delete",
    "appearance",
    "archive",
    "restore",
  ]);
  await g.api("subjects/" + subjectId + "/configure", {
    appearance: { icon: "code", color: "azure" },
  });
  assert.deepEqual(subjectOf(await g.api(), subjectId).appearance, {
    icon: "code",
    color: "azure",
  });
  await assert.rejects(
    configure(g, subjectId, "off"),
    /Delegation module disabled or unavailable/,
  );
  assert(!subjectOf(await g.api(), subjectId).delegation);
});

test("the switch survives restart and the next launch honors it", async (t) => {
  const f = await setup({ executors });
  t.after(f.close);
  writeFileSync(f.dir + "/config/delegation.yaml", yaml);
  const { subjectId, runId } = await f.follow("hello");
  await f.until(settled(runId));
  await configure(f, subjectId, "off");
  await f.restart();
  assert.equal(subjectOf(await f.api(), subjectId).delegation, "off");
  const r = await turn(f, subjectId, "after restart");
  assert.equal(r.status, "completed");
  const launch = calls(f.cwd).at(-1)!;
  assert(launch.system.includes(offNotice));
  assert.deepEqual(toolOf(launch).categories, []);
});

// Uses the released v0.1.5 store and session writer when the tag is
// available. Shallow checkouts without tags skip with an explicit reason.
const release = "v0.1.5";
const tagged =
  spawnSync("git", ["cat-file", "-e", release + "^{commit}"], { cwd: root })
    .status === 0;
test(
  "an older writer keeps the switch, display notes and a withheld continuation",
  { skip: tagged ? false : "git tag " + release + " is not available" },
  (t) => {
    const dir = mkdtempSync("/tmp/aeolus-switch-old-");
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync("sh", [
      "-c",
      'git -C "$1" archive "$2" src | tar -x -C "$3"',
      "sh",
      root,
      release,
      dir,
    ]);
    symlinkSync(root + "node_modules", dir + "/node_modules");
    mkdirSync(dir + "/state", { mode: 0o700 });
    const script = `
      const { default: assert } = await import("node:assert/strict");
      const [current, older] = process.argv.slice(1);
      const release = (store) => { store.db.exec("DELETE FROM owner"); store.db.close(); };
      const now = await import(current + "/src/core/db.ts");
      let db = new now.Store();
      db.create({ id: "s", title: "t", cwd: process.env.AEOLUS_HOME, key: process.env.AEOLUS_HOME,
        adapter: "claude", session: "n", resume: false, turns: 0, delegation: "off" });
      db.put("runs", { id: "r", subject: "s", status: "queued", text: "Change it",
        continuation: true, withheldProposal: true });
      const contract = await import(current + "/src/contracts/activity.ts");
      const olderContract = await import(older + "/src/contracts/activity.ts");
      const latest = { kind: "progress", text: "Comparing results", at: 17, seq: 2 };
      const attempt = { ...contract.emptyActivity(), notes: [latest], seq: 2,
        backgroundCommands: 2,
        subagents: { items: [
          { slot: 1, status: "unknown", previousSession: true, at: 16, title: "Earlier work" },
          { slot: 2, status: "running", resumed: true, tokens: 80, at: 17,
            title: "Compare outputs", summary: { at: 17, text: "Checking order" } }
        ] } };
      const activity = contract.summary(attempt);
      assert.deepEqual(activity.latest, latest);
      assert.equal(activity.backgroundCommands, 2);
      const commands = JSON.stringify({ kind: "background.commands", v: 1,
        seq: 3, at: 18, backgroundCommands: 0 });
      assert(contract.parseActivity(commands));
      assert.equal(olderContract.parseActivity(commands), undefined);
      db.put("attempts", { id: "held", run: "native", activity: attempt });
      const frame = JSON.stringify({ kind: "architect.note", v: 1, seq: 2, at: 17,
        note: { kind: "progress", text: latest.text } });
      assert(contract.parseActivity(frame));
      assert.equal(olderContract.parseActivity(frame), undefined);
      const previous = JSON.stringify({ kind: "subagent.update", v: 1, seq: 1, at: 16,
        subagent: { slot: 1, status: "unknown", previousSession: true } });
      assert(contract.parseActivity(previous));
      assert.equal(olderContract.parseActivity(previous), undefined);
      const previewReads = { first: true, second: false };
      db.put("runs", { id: "native", subject: "s", status: "running", text: "Check",
        attempt: "held", nativeQuotaRetryAt: 70000, activity, previewReads });
      db.put("runs", { id: "reconcile", subject: "s", status: "queued", text: "Original command",
        continuation: true, nativeReview: "pending" });
      const interruption = { established: "not_started", withdrawn: true };
      db.put("runs", { id: "child", parent: "r", subject: "s", status: "failed",
        text: "Review", interruption });
      release(db);
      const old = await import(older + "/src/core/db.ts");
      const sessions = await import(older + "/src/modules/sessions/index.ts");
      const packet = await import(older + "/src/modules/sessions/packet.ts");
      const o = new old.Store();
      const s = o.subject("s"); s.title = "renamed"; o.put("subjects", s);
      // An older daemon relaunches the continuation without the direction.
      const prompt = packet.prepare(o, o.subject("s"), o.run("r"), "a", 100000).prompt;
      const r = o.run("r"); r.activityAt = 1; o.put("runs", r);
      const native = o.run("native"); native.activityAt = 3; o.put("runs", native);
      const check = o.run("reconcile"); check.activityAt = 4; o.put("runs", check);
      const legacyReview = packet.prepare(o, o.subject("s"), check, "b", 100000).prompt;
      assert.match(legacyReview, /Continue the interrupted request/);
      assert(!legacyReview.includes("Original command"));
      const held = o.get("attempts", "held");
      assert.deepEqual(held.activity.notes, [latest]);
      held.activity.persistedAt = 21;
      o.put("attempts", held);
      o.put("attempts", { id: "old", run: "prior", activity: olderContract.emptyActivity() });
      o.put("runs", { id: "prior", subject: "s", status: "completed", text: "Read" });
      const child = o.run("child"); child.activityAt = 2; o.put("runs", child);
      o.tx(() => sessions.rotate(o, o.subject("s")));
      release(o);
      db = new now.Store();
      assert.equal(db.run("prior").nativeQuotaRetryAt, undefined);
      assert.equal(db.run("native").activityAt, 3);
      assert.deepEqual(db.run("native").previewReads, previewReads);
      assert.equal(db.run("prior").previewReads, undefined);
      assert.equal(db.run("reconcile").activityAt, 4);
      assert.equal(db.run("reconcile").nativeReview, "pending");
      assert.equal(db.run("reconcile").continuation, true);
      assert.equal(db.run("native").nativeQuotaRetryAt, 70000);
      assert.deepEqual(db.run("native").activity, JSON.parse(JSON.stringify(activity)));
      assert.deepEqual(db.get("attempts","held").activity, { ...attempt, persistedAt: 21 });
      const legacy = contract.summary(db.get("attempts", "old").activity);
      assert.equal(legacy.latest, undefined);
      assert.equal(legacy.subagents, undefined);
      assert.equal(legacy.backgroundCommands, undefined);
      const fs = await import("node:fs");
      const settings = process.env.AEOLUS_HOME + "/config.json";
      const cfg = await import(current + "/src/core/config.ts");
      const oldCfg = await import(older + "/src/core/config.ts");
      const initial = JSON.stringify({ architect: { adapter: "claude" } });
      fs.writeFileSync(settings, initial);
      assert.equal(cfg.config(settings).architect.agentProgressSummaries, undefined);
      assert.equal(oldCfg.config(settings).architect.adapter, "claude");
      for (const agentProgressSummaries of [true,false]) {
        const data = JSON.stringify({ architect: { adapter: "claude", agentProgressSummaries } });
        fs.writeFileSync(settings, data);
        assert.equal(cfg.config(settings).architect.agentProgressSummaries, agentProgressSummaries);
        assert.throws(() => oldCfg.config(settings), /Invalid architect configuration/);
        assert.equal(fs.readFileSync(settings, "utf8"), data);
      }
      assert.equal(db.run("child").activityAt, 2);
      assert.deepEqual(db.run("child").interruption, interruption);
      // Batch databases already exclude this release. Verify both guards
      // with the actual writer before checking the records again.
      for (const verificationOnly of [false, true]) {
        db.tx(() => db.protectBatch(verificationOnly));
        release(db);
        assert.throws(() => new old.Store(), /Database created by a newer version/);
        db = new now.Store();
        assert.deepEqual(db.run("child").interruption, interruption);
      }
      const after = db.subject("s");
      console.log(JSON.stringify({ after, snapshot: db.snapshot().subjects[0].delegation,
        prompt, run: db.run("r") }));
      release(db);
    `;
    const out = execFileSync(
      process.execPath,
      ["--input-type=module", "-e", script, root, dir],
      { env: { ...process.env, AEOLUS_HOME: dir + "/state" }, encoding: "utf8" },
    );
    const { after, snapshot, prompt, run } = JSON.parse(
      out.trim().split("\n").at(-1)!,
    );
    assert.equal(after.title, "renamed");
    assert.match(prompt, /Continue the interrupted request\.$/);
    assert.equal(run.withheldProposal, true);
    assert.equal(run.activityAt, 1);
    assert.notEqual(after.session, "n");
    assert.equal(after.delegation, "off");
    assert.equal(snapshot, "off");
  },
);
