import { test } from "node:test";
import assert from "node:assert/strict";
import { inChinese } from "./client-language.ts";
import {
  activityHistory,
  details,
  sameAttempt,
  // @ts-expect-error Shared modules run directly without a compilation step.
} from "../client/activity.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { date } from "../client/text.js";

const now = 1_790_000_000_000;
const run = {
  id: "r",
  subject: "s",
  attempt: "a",
  architect: "claude",
  status: "running",
  started: now - 1000,
  text: "Check it",
  activity: { completed: 0, failed: 0 },
};
const state = (latest?: object) => ({
  subjects: [{ id: "s", title: "Checkout" }],
  runs: latest ? [latest] : [],
  entries: [{ id: "asked", subject: "s", run: "r", role: "You" }],
});
const reply = (data = {}) => ({ run: "r", attempt: "a", tail: [], ...data });
const replaced = "Activity no longer matches this attempt";

test("details describe one attempt or say that it was replaced", () => {
  const job = {
    ...run,
    parent: "p",
    executor: "worker",
    category: "checks",
    result: "Done",
    serialReason: "revision",
    parallel: { limits: { global: 3, project: 2, account: 1 }, running: 0 },
    isolation: { branch: "aeolus/x", base: "0123456789abcdef" },
    member: { name: "writer", evidence: "Tests pass" },
    executorTarget: { modelId: "sample-model" },
  };
  const view = details(state(job), job, now);
  assert.deepEqual(
    [view.title, view.head.label, view.status, view.text],
    ["Checkout", "worker · Running", "Running", "Check it"],
  );
  assert.deepEqual(
    view.facts.map((l: any) => [l.label, l.text]),
    [
      [undefined, "Workers 0/2"],
      ["Model", "sample-model"],
      ["Limits (global/project/account)", "3/2/1"],
      ["Serial", "Focused revision"],
      ["Isolated worktree", "aeolus/x · 0123456789ab"],
      ["Run", "r"],
    ],
  );
  assert.deepEqual([view.job, view.category], ["writer", "checks"]);
  assert.deepEqual(view.evidence, {
    label: "Review evidence",
    text: "Tests pass",
  });
  assert.equal(view.result, "Done");
  const open = details(state(run), run, now);
  assert.equal(open.head.agent, "Claude");
  assert.equal(open.notice, undefined);
  // It offers what the card leaves out and leads to the conversation.
  assert.deepEqual(
    open.actions.map((a: any) => a.key),
    ["cancel"],
  );
  assert.deepEqual(open.place, { id: "s", entry: "asked" });

  // The list may show an attempt that ended a moment ago.
  const corrected = {
    ...run,
    interruptTimeline: { attempt: "a", segments: [{ id: "fix", started: 1 }] },
  };
  for (const latest of [undefined, { ...run, attempt: "b" }, corrected])
    assert.deepEqual(details(state(latest), run, now), {
      title: "Checkout",
      notice: replaced,
    });
  assert.equal(sameAttempt(run, corrected), true);
  assert.equal(sameAttempt(run, { ...run, subject: "x" }), false);
  assert.equal(sameAttempt(run, { ...run, parent: "x" }), false);
  assert.equal(sameAttempt(undefined, undefined), false);
});

test("readings show only the reported work of this turn", () => {
  const timing = {
    tokens: { context: 18000, cacheRead: 17000, reasoning: 2, output: 4042 },
    lastUsage: { output: 11 },
  };
  const totals = { completed: 9, failed: 1, timing };
  const measured = (changes: object) => {
    const next = { ...run, activity: totals, ...changes };
    return details(state(next), next, now).readings;
  };
  assert.deepEqual(measured({}), {
    clock: { since: run.started },
    calls: "10",
    tokens: "4,042",
  });
  assert.deepEqual(measured({ status: "completed", ended: now }).clock, {
    ms: 1000,
  });
  assert.equal(measured({ status: "failed" }).clock, undefined);
  assert.equal(measured({ activity: run.activity }).calls, "0");
  for (const activity of [
    undefined,
    { completed: 2, timing: { lastUsage: { output: 11 } } },
    { ...totals, gap: true },
    { completed: -5, failed: 1, timing: { tokens: { output: NaN } } },
  ]) {
    const value = measured({ activity });
    assert.equal(value.calls, undefined);
    assert.equal(value.tokens, undefined);
  }
  const started = now - 100;
  const redirected = measured({
    interruptTimeline: {
      attempt: "a",
      segments: [{ id: "replacement", started }],
    },
  });
  assert.deepEqual(redirected, {
    clock: { since: started },
    calls: undefined,
    tokens: undefined,
  });
});

test("the details have every fact that a card leaves out, in one order", () => {
  const busy = {
    ...run,
    status: "delegated",
    parallel: {
      limits: { global: 3, project: 2, account: 1 },
      running: 0,
      quota: 1,
      peak: 2,
    },
    activity: { gap: true, timing: { modelMs: 2000, toolMs: 400 } },
    group: { jobs: ["one", "two"] },
    supervision: {
      attempt: "a",
      quietThreshold: now - 5000,
      excessMs: 0,
      checkAt: now + 3,
      reason: "Still building",
    },
  };
  const job = (id: string, change: object) => ({
    ...run,
    id,
    parent: "r",
    status: "waiting_quota",
    ...change,
  });
  const holder = { resource: "board", name: "writer", job: "12345678-rest" };
  const one = job("one", {
    resourceHolders: [holder],
    member: { name: "one" },
  });
  const all = { ...state(busy), runs: [busy, one, job("two", {})] };
  const facts = (run: any) =>
    details(all, run, now).facts.map((l: any) => [l.label, l.text]);
  assert.deepEqual(facts(busy), [
    ["Model time (partial)", "2s"],
    ["Tool time (partial)", "0s"],
    [undefined, "Workers 0/2 · Peak 2 · Waiting for quota 1"],
    ["Open jobs", "2"],
    ["Next check", date(now + 3, true)],
    [undefined, "Still building"],
    ["Limits (global/project/account)", "3/2/1"],
    ["Run", "r"],
  ]);
  const view = details(all, busy, now);
  assert.equal(new Set(view.facts.map((l: any) => l.key)).size, 8);
  assert.deepEqual(
    [view.head.mark, view.reason, view.jobs.rows.length, view.jobs.more],
    ["waiting", "Workers 0/2 · Waiting for quota 1", 2, undefined],
  );
  assert.deepEqual(facts(one), [
    ["Blocked by", "board · writer · 12345678"],
    ["Run", "one"],
  ]);
  // The idle limit counts, and shows, only once it has passed.
  const early = {
    ...run,
    supervision: { attempt: "a", quietThreshold: now + 5000 },
  };
  const [limit] = details(state(early), early, now).facts;
  assert.deepEqual([limit.key, limit.after], ["Beyond idle limit", now + 5000]);
  // A failure is told by its result. Only a wait has a line of its own.
  const failed = { ...run, status: "failed", result: "Exit code 1" };
  const end = details(state(failed), failed, now);
  assert.deepEqual([end.reason, end.result], [undefined, "Exit code 1"]);
});

test("history pairs tool calls and shows the newest first", () => {
  const history = activityHistory(run);
  history.observe(run);
  assert.equal(history.begin(), "runs/r/activity");
  const started = { seq: 2, kind: "tool.started", tool: "Read", at: now };
  history.settle(
    reply({
      tail: [
        started,
        {
          ...started,
          seq: 3,
          kind: "tool.ended",
          startedSeq: 2,
          outcome: "succeeded",
        },
        { ...started, seq: 6, tool: "subagent" },
        {
          seq: 8,
          kind: "tool.ended",
          label: "Editing file",
          outcome: "failed",
        },
        { seq: 9, kind: "tool.ended", tool: "bash", error: "timeout", at: -1 },
        null,
      ],
      notes: [
        { seq: 7, kind: "internal", text: "hidden" },
        { seq: 4, kind: "progress", text: "**Testing** it", at: now - 9000 },
        { kind: "progress", text: "Without a place" },
      ],
    }),
    run,
  );
  const { events, note, tools } = history.view();
  assert.deepEqual(
    events.map((e: any) => e.kind),
    ["other", "failed", "subagent", "progress", "completed"],
  );
  assert.deepEqual(
    events.map((e: any) => [e.key, e.text, e.state]),
    [
      ["tool:9", "bash", "timeout"],
      ["tool:8", "Editing file", "Failed"],
      ["tool:6", "Subagent call", "Started"],
      ["update:4", "Progress · Testing it", undefined],
      ["tool:3", "Read", "Completed"],
    ],
  );
  const testing = { type: "strong", children: ["Testing"] };
  assert.deepEqual(events[3].nodes, ["Progress · ", testing, " it"]);
  assert.match(events[4].time, /^\d\d:\d\d:\d\d$/);
  assert.notEqual(events[4].date, "");
  // An unusable time is left out, the event stays.
  assert.deepEqual([events[0].time, events[0].date], ["", ""]);
  assert.equal(note, undefined);
  assert.deepEqual(
    [tools.label, tools.text],
    ["Tool calls", "Completed 0 · Failed 0"],
  );
});

test("history reports gaps, silence and an attempt that ended mid-call", () => {
  const read = (data: object, latest: object = run) => {
    const history = activityHistory(latest);
    history.observe(latest);
    history.begin();
    history.settle(reply(data), latest);
    return history.view();
  };
  const started = { seq: 1, kind: "tool.started", tool: "Read" };
  const partial = "Activity history truncated or incomplete";
  assert.equal(read({}).note, "No activity");
  assert.equal(read({ tail: [{ seq: 1, kind: "gap" }] }).note, partial);
  assert.equal(read({ notesTruncated: true }).note, partial);
  assert.equal(read({ summary: { gap: true } }).note, partial);
  assert.equal(read({ tail: [started] }).events.length, 1);
  assert.deepEqual(read({ tail: [started] }, { ...run, status: "failed" }), {
    tools: {
      key: "tools",
      label: "Tool calls",
      text: "Completed 0 · Failed 0",
    },
    note: "No activity",
    events: [],
  });
  const helped = {
    ...run,
    activity: { ...run.activity, subagents: { items: [{ slot: 1 }] } },
  };
  assert.equal(read({}, helped).note, undefined);
  // An executor's notes are private to its report.
  const notes = [{ seq: 1, kind: "progress", text: "Private" }];
  assert.deepEqual(read({ notes }, { ...run, parent: "p" }).events, []);
  // An older daemon keeps the totals only in the history.
  const { activity, ...bare } = run;
  assert.equal(
    read({ summary: { completed: 4 } }, bare).tools.text,
    "Completed 4 · Failed 0",
  );
  assert.equal(
    inChinese(() => read({}).note),
    "暂无活动",
  );
});

test("a newer observation discards the response and asks again", () => {
  const history = activityHistory(run);
  assert.equal(history.begin(), undefined);
  history.observe(run);
  assert(history.begin());
  assert.equal(history.begin(), undefined, "one request at a time");
  const next = { ...run, activity: { completed: 1, failed: 0 } };
  history.observe(next);
  assert.equal(history.view().tools.text, "Completed 1 · Failed 0");
  assert.equal(history.begin(), undefined);
  history.settle(reply({ tail: [{ seq: 1, tool: "stale" }] }), next);
  assert.deepEqual(history.view().events, []);
  assert.equal(history.view().note, undefined);
  assert(history.begin());
  history.settle(reply({ tail: [{ seq: 1, tool: "fresh" }] }), next);
  const { events } = history.view();
  assert.equal(events[0].text, "fresh");
  // Token counts of a subagent do not change the history.
  history.observe({
    ...next,
    activity: { ...next.activity, subagents: { items: [] } },
  });
  assert.equal(history.begin(), undefined);
  assert.equal(history.view().events, events);
});

test("a failed or foreign response is unavailable until something happens", () => {
  for (const data of [
    undefined,
    reply({ run: "other", tail: [{ seq: 1, tool: "private" }] }),
    reply({ attempt: "b" }),
    reply({ tail: undefined }),
  ]) {
    const history = activityHistory(run);
    history.observe(run);
    history.begin();
    history.settle(data, run);
    assert.equal(history.view().note, "Activity details unavailable");
    assert.deepEqual(history.view().events, []);
    assert.equal(history.begin(), undefined);
    history.observe({ ...run, status: "completed" });
    assert(history.begin());
  }
});

test("only a request that failed is repeated after a reconnect", () => {
  const history = activityHistory(run);
  history.observe(run);
  history.again();
  assert(history.begin());
  history.again();
  assert.equal(history.begin(), undefined, "one request at a time");
  history.settle(undefined, run);
  history.again();
  assert(history.begin());
  history.settle(reply({ tail: [{ seq: 1, tool: "Read" }] }), run);
  assert.equal(history.view().events.length, 1);
  history.again();
  assert.equal(history.begin(), undefined);
});

test("a replaced attempt retires its history for good", () => {
  const other = { ...run, attempt: "b" };
  const history = activityHistory(run);
  history.observe(run);
  history.begin();
  history.observe(other);
  assert.deepEqual(history.view(), { notice: replaced, events: [] });
  history.settle(reply({ tail: [{ seq: 1, tool: "old" }] }), other);
  history.observe(run);
  assert.equal(history.begin(), undefined);
  assert.deepEqual(history.view(), { notice: replaced, events: [] });
  // The snapshot can also change while the response is on its way.
  const late = activityHistory(run);
  late.observe(run);
  late.begin();
  late.settle(reply(), undefined);
  assert.equal(late.view().notice, replaced);
});
