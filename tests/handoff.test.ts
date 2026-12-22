import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { setup, calls } from "./fixture.ts";

async function start(
  t: TestContext,
  autoHandoff = true,
  allowed: boolean | null = true,
) {
  const fixture = await setup({
    architect: {
      adapter: "claude",
      model: "original",
      autoHandoff,
      efforts: { claude: "high", codex: "xhigh" },
    },
  });
  t.after(fixture.close);
  const { dir, follow, until } = fixture;
  const stub = readFileSync("tests/fixtures/codex.cjs", "utf8").replace(
    "ordinaryUsageAllowed: true",
    "ordinaryUsageAllowed: " + allowed,
  );
  writeFileSync(dir + "/codex", "#!/usr/bin/env node\n" + stub, {
    mode: 0o700,
  });
  const create = follow;
  const done = (id: string, status = "completed") =>
    until((s) => s.runs.some((r: any) => r.id === id && r.status === status));
  return { ...fixture, create, done };
}
test("confirmed exhaustion keeps the subject and run, then resumes the new architect", async (t) => {
  const { api, create, done, cwd, dir, restart } = await start(t);
  const original = await create("prior instruction");
  await done(original.runId);
  const path = "subjects/" + original.subjectId + "/send";
  const body = { requestId: "one", text: "limited" };
  const run = await api(path, body);
  const snapshot = await done(run.runId);
  assert.equal(snapshot.subjects.length, 1);
  assert.equal(snapshot.subjects[0].adapter, "codex");
  assert.equal(snapshot.subjects[0].model, null);
  assert.equal(snapshot.runs.length, 2);
  assert.equal(snapshot.runs[1].handoff.from, "claude");
  assert.notEqual(snapshot.runs[1].attempt, snapshot.runs[1].handoff.attempt);
  assert.equal(
    snapshot.entries.filter((e: any) => e.role === "Architect handoff").length,
    1,
  );
  const metrics = await api("metrics/handoff");
  const row = metrics.find((v: any) => v.attempt === snapshot.runs[1].attempt);
  assert.equal(row.from, "claude");
  assert.equal(row.to, "codex");
  assert.equal(row.status, "confirmed");
  assert(row.promptEstimate > 0 && row.elapsedMs >= 0);
  assert(!JSON.stringify(metrics).includes("prior instruction"));
  const prompt = readFileSync(cwd + "/codex-inputs", "utf8");
  assert.match(prompt, /prior instruction/);
  assert.match(prompt, /limited/);
  assert.match(prompt, /previous client's native subagents/);
  assert.doesNotMatch(prompt, /SendMessage/);
  assert.equal(calls(cwd).length, 2);
  for (const { args } of calls(cwd))
    assert.equal(args[args.indexOf("--effort") + 1], "high");
  const config = dir + "/config/config.json";
  const next = JSON.parse(readFileSync(config, "utf8"));
  next.architect.efforts.codex = "medium";
  writeFileSync(config, JSON.stringify(next));
  await restart();
  assert.deepEqual(await api("metrics/handoff"), metrics);
  assert.deepEqual(await api(path, body), run);
  await done((await api(path, { text: "continue" })).runId);
  assert.match(readFileSync(cwd + "/codex-calls", "utf8"), /thread\/resume/);
  assert.equal(
    readFileSync(cwd + "/codex-efforts", "utf8"),
    '"xhigh"\n"medium"\n',
  );
});
test("answers survive the handoff and cached exhaustion skips the blocked adapter", async (t) => {
  const { create, done, api, cwd } = await start(t);
  const original = await create("ask");
  const waiting = await done(original.runId, "waiting");
  await api("runs/" + original.runId + "/answer", {
    text: "denied",
    questionId: waiting.runs[0].questionId,
  });
  await done(original.runId);
  const prompt = readFileSync(cwd + "/codex-inputs", "utf8");
  assert.match(prompt, /which\?/);
  assert.match(prompt, /denied/);
  const next = await create("fresh");
  const snap = await done(next.runId);
  assert.equal(snap.subjects[1].adapter, "codex");
  assert.equal(calls(cwd).length, 2);
});
test("a Codex usage cap probes idle Claude even without prior events, unlike transient throttling", async (t) => {
  const { create, done, cwd } = await start(t);

  const transient = await create("transient", "codex");
  const failed = await done(transient.runId, "failed");
  assert.equal(failed.runs.at(-1).handoff, undefined);
  const limited = await create("codex-limit", "codex");
  const result = await done(limited.runId);
  assert.equal(result.subjects.at(-1).adapter, "claude");
  assert(calls(cwd).at(-1).args.includes("original"));
  assert.match(calls(cwd).at(-1).input, /codex-limit/);
});
test("never ping-pong between exhausted providers", async (t) => {
  const { create, done, cwd } = await start(t);
  const request = await create("double-limit");
  const snap = await done(request.runId, "waiting_quota");
  assert.equal(snap.runs[0].handoff.to, "codex");
  assert.equal(calls(cwd).length, 1);
  assert.equal(
    readFileSync(cwd + "/codex-calls", "utf8")
      .trim()
      .split("\n").length,
    1,
  );
});
for (const [label, enabled, input, availability] of [
  ["disabled", false, "limited", true],
  ["ordinary error text", true, "network", true],
  ["no verified target", true, "limited", null],
  ["both exhausted", true, "limited", false],
] as const)
  test("no cross-provider attempt for " + label, async (t) => {
    const { create, done, cwd } = await start(t, enabled, availability);
    const request = await create(input);
    const snapshot = await done(
      request.runId,
      availability !== true ? "waiting_quota" : "failed",
    );
    assert.equal(snapshot.subjects[0].adapter, "claude");
    if (availability === null)
      assert.equal(snapshot.runs[0].quotaWait.availability, "unknown");
    assert(!existsSync(cwd + "/codex-calls"));
  });

test("a consumed answer is recorded once when the other architect has no quota", async (t) => {
  const { api, create, done } = await start(t, true, false);
  const run = await create("ask");
  const waiting = await done(run.runId, "waiting");
  await api("runs/" + run.runId + "/answer", {
    text: "denied",
    questionId: waiting.runs[0].questionId,
  });
  const snapshot = await done(run.runId, "waiting_quota");
  assert.deepEqual(
    snapshot.entries
      .filter((e: any) => e.text === "denied")
      .map((e: any) => e.role),
    ["You"],
  );
  assert.equal(snapshot.runs[0].handoffPending, true);
});

test("a single enabled architect never probes or transfers to a disabled replacement", async (t) => {
  const { follow, api, dir, cwd, until, close } = await setup({
    architect: { adapter: "claude", enabled: ["claude"], autoHandoff: true },
  });
  t.after(close);
  writeFileSync(
    dir + "/codex",
    '#!/usr/bin/env node\nrequire("node:fs").writeFileSync(process.env.HOME+"/unexpected","")',
    { mode: 0o700 },
  );
  const { runId } = await follow("limited");
  const snap = await until((s) =>
    s.runs.some((r: any) => r.id === runId && r.status === "waiting_quota"),
  );
  assert(snap.runs[0].quotaWait.checkAt > snap.runs[0].quotaWait.since);
  assert.equal(snap.subjects[0].adapter, "claude");
  assert(!existsSync(dir + "/unexpected"));
});

test("a consumed clarification survives handoff without deciding or replaying the answer", async (t) => {
  const { api, create, done, cwd, restart } = await start(t);
  const { runId } = await create("ask");
  const first = await done(runId, "waiting");
  const path = "runs/" + runId + "/answer";
  const questionId = first.runs[0].questionId;
  await api(path, { text: "quota-discussion", mode: "clarify", questionId });
  const waiting = await done(runId, "waiting");
  assert.equal(waiting.subjects[0].adapter, "codex");
  assert.notEqual(waiting.runs[0].questionId, questionId);
  assert.equal(waiting.runs[0].question, "which?");
  const input = readFileSync(cwd + "/codex-inputs", "utf8");
  assert.match(input, /Continue the interrupted discussion/);
  assert.doesNotMatch(input, /After the quota interruption|SendMessage/);
  assert.match(input, /not a decision or approval/);
  assert.equal(input.split("quota-discussion").length, 2);
  assert.equal(
    waiting.entries.filter(
      (e: any) => e.role === "You" && e.text === "quota-discussion",
    ).length,
    1,
  );
  await restart();
  await assert.rejects(api(path, { questionId, text: "stale" }));
  await api(path, { questionId: waiting.runs[0].questionId, text: "Proceed" });
  await done(runId);
  assert.equal(calls(cwd).length, 2);
});

test("a model credit refusal without a result hands off the unanswered question once", async (t) => {
  const { create, done, api, cwd, restart } = await start(t);
  const run = await create("ask");
  const waiting = await done(run.runId, "waiting");
  await api("runs/" + run.runId + "/answer", {
    text: "credit-denied",
    questionId: waiting.runs[0].questionId,
  });
  const s = await done(run.runId);
  assert.equal(s.subjects[0].adapter, "codex");
  const input = readFileSync(cwd + "/codex-inputs", "utf8");
  assert.match(input, /which\?/);
  assert.equal(input.split("credit-denied").length, 2);
  assert.doesNotMatch(input, /Private API failure/);
  assert.equal(
    s.entries.filter(
      (e: any) =>
        e.subject === run.subjectId &&
        e.text.includes("requires usage credits"),
    ).length,
    1,
  );
  assert.ok(
    s.entries.some(
      (x: any) =>
        x.role === "Architect handoff" &&
        x.text.includes("original requires usage credits"),
    ),
  );
  assert.equal(calls(cwd).length, 2);
  await restart();
  const q = (await api("quota")).claude;
  assert.equal(q.state, "available");
  assert.equal(q.creditLimits[0].model, "original");
  assert.deepEqual(
    q.windows.map((w: any) => w.minutes),
    [300, 10080],
  );
  const next = await create("fresh");
  await done(next.runId);
  assert.equal(calls(cwd).length, 2);
});
test("a credit refusal before the usage event retains the question with handoff disabled", async (t) => {
  const { create, done, api, cwd } = await start(t, false);
  const run = await create("ask");
  const s = await done(run.runId, "waiting");
  await api("runs/" + run.runId + "/answer", {
    text: "credit-reverse",
    questionId: s.runs[0].questionId,
  });
  const end = await done(run.runId, "waiting");
  assert.match(end.runs[0].question, /which/);
  assert.ok(
    end.entries.some((x: any) => x.text.includes("requires usage credits")),
  );
  assert.equal(calls(cwd).length, 2);
});
for (const input of ["credit-ambiguous", "credit-only"])
  test(
    "a model limit cannot replay unconfirmed delivery: " + input,
    async (t) => {
      const { create, done, cwd } = await start(t);
      const r = await create(input);
      const s = await done(r.runId, "uncertain");
      assert.equal(s.subjects[0].adapter, "claude");
      assert.equal(calls(cwd).length, 1);
      assert.ok(!existsSync(cwd + "/codex-inputs"));
    },
  );

test("a parked credit refusal stays scoped to the previous model across an upgrade", async (t) => {
  const { create, done, api, restart, dir, cwd } = await start(t, true, false);
  const first = await create("first");
  await done(first.runId);
  const path = "subjects/" + first.subjectId + "/send";
  const run = await api(path, { text: "credit-denied" });
  const waiting = await done(run.runId, "waiting_quota");
  const session = waiting.subjects[0].session;
  const file = dir + "/config/config.json";
  const cfg = JSON.parse(readFileSync(file, "utf8"));
  delete cfg.architect.model;
  cfg.architect.models = { claude: "upgraded" };
  writeFileSync(file, JSON.stringify(cfg));
  const bin = dir + "/claude";
  writeFileSync(
    bin,
    readFileSync(bin, "utf8").replace(
      'if(["credit-denied",',
      'if(!process.argv.includes("upgraded") && ["credit-denied",',
    ),
  );
  await restart();
  const quota = await api("quota");
  assert.equal(quota.claude.creditLimits[0].model, "original");
  const resumed = await done(run.runId);
  assert.equal(resumed.subjects[0].session, session);
  assert.equal(resumed.subjects[0].model, "upgraded");
  const attempts = calls(cwd);
  assert.equal(attempts.length, 3);
  assert(attempts[2].args.includes("upgraded"));
  assert.equal(
    attempts[2].args[attempts[2].args.indexOf("--resume") + 1],
    session,
  );
  assert(!existsSync(cwd + "/codex-inputs"));
});

test("model credit waits explain the block once and remain cancellable", async (t) => {
  const { create, done, api, restart, cwd } = await start(t, true, false);
  const run = await create("credit-denied");
  await done(run.runId, "waiting_quota");
  await restart();
  const snap = await done(run.runId, "waiting_quota");
  const entries = snap.entries.filter(
    (e: any) => e.subject === run.subjectId && e.role === "Quota",
  );
  assert.equal(entries.length, 1);
  assert.match(entries[0].text, /original requires usage credits/);
  await api("runs/" + run.runId + "/cancel", {});
  await done(run.runId, "cancelled");
  assert.equal(calls(cwd).length, 1);
});

for (const input of ["window-day", "window-week", "window-open"])
  test("subscription refusal without a final result: " + input, async (t) => {
    const { create, done, cwd } = await start(t);
    const r = await create(input);
    const uncertain = input === "window-open";
    const end = await done(r.runId, uncertain ? "uncertain" : "completed");
    assert.equal(calls(cwd).length, 1);
    assert.equal(end.subjects[0].adapter, uncertain ? "claude" : "codex");
    assert.equal(existsSync(cwd + "/codex-inputs"), !uncertain);
    if (!uncertain) {
      const prompt = readFileSync(cwd + "/codex-inputs", "utf8");
      assert.doesNotMatch(prompt, /Private API failure/);
      assert.match(prompt, /window-/);
      if (input === "window-day") assert.match(prompt, /Write/);
    }
  });

test("a cancelled API error settles without transferring on HTTP 429 alone", async (t) => {
  const { create, done, cwd } = await start(t);
  const { runId } = await create("api-throttle");
  const end = await done(runId, "failed");
  assert.match(end.runs[0].result, /429/);
  assert.equal(end.runs[0].handoff, undefined);
  assert.equal(calls(cwd).length, 1);
  assert(!existsSync(cwd + "/codex-inputs"));
});
