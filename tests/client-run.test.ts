import { test } from "node:test";
import assert from "node:assert/strict";
import { inChinese } from "./client-language.ts";
import {
  actions,
  actor,
  card,
  executorFacts,
  head,
  place,
  status,
  // @ts-expect-error Shared modules run directly without a compilation step.
} from "../client/run.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { date } from "../client/text.js";

const now = 1_790_000_000_000;
const run = {
  id: "r",
  subject: "s",
  attempt: "a",
  architect: "claude",
  status: "running",
  started: now - 61_000,
  text: "Check it",
};
const state = {
  runs: [run],
  subjects: [{ id: "s", title: "Checkout", adapter: "codex" }],
};
const show = (change: object, brief = false) =>
  card(state, { ...run, ...change }, brief, now);
const pairs = (lines: any[]) =>
  lines.map((l) => (l.label === undefined ? l.text : [l.label, l.text]));

test("the head names the worker and counts from the current command", () => {
  assert.deepEqual(show({}).head, {
    agent: "Claude",
    status: "Running",
    label: "Claude · Running",
    clock: { text: "1m 1s", since: run.started },
  });
  const corrected = {
    interruptTimeline: {
      attempt: "a",
      segments: [{ id: "fix", started: now - 5000 }],
    },
  };
  assert.equal(show(corrected).head.clock.since, now - 5000);
  const stale = { ...corrected, attempt: "b" };
  assert.equal(show(stale).head.clock.since, run.started);
  assert.deepEqual(show({ ended: now - 1000 }).head.clock, {
    text: "1m 0s",
    ms: 60_000,
  });
  assert.equal(show({ started: undefined }).head.clock, undefined);
  // A list can outlive the attempt it shows.
  assert.deepEqual(head(undefined, "Claude", now), {
    agent: "Claude",
    status: "Unconfirmed",
    label: "Claude · Unconfirmed",
    clock: undefined,
  });
  assert.equal(actor(state, { ...run, architect: undefined }), "codex");
  assert.equal(actor({ runs: [] }, { subject: "s" }), "Architect");
  assert.equal(actor(state, { ...run, parent: "p" }), "Executor");
  assert.equal(
    inChinese(() => show({}).head.label),
    "Claude · 运行中",
  );
});

test("a client retry ends at its deadline", () => {
  const waiting = { ...run, nativeQuotaRetryAt: now };
  assert.equal(status(waiting, now - 1), "Client quota wait");
  assert.equal(status(waiting, now), "Running");
});

test("only the live attempt of an architect waits for a client", () => {
  const retry = { nativeQuotaRetryAt: now + 1 };
  const closed = { inputClosed: true };
  const background = { ...closed, activity: { backgroundCommands: 2 } };
  const cases: [label: string, change: object, stale: object[]][] = [
    [
      "Client quota wait",
      retry,
      [{ nativeQuotaRetryAt: 1 }, { nativeQuotaRetryAt: "private" }],
    ],
    ...["canStopAndSend", "stoppingForInput", "endingForInput"].map(
      (key): [string, object, object[]] => [
        "Waiting for client exit",
        { ...closed, [key]: true },
        [{ inputClosed: false }],
      ],
    ),
    [
      "Background work",
      background,
      [
        { activity: { backgroundCommands: 1, gap: true } },
        ...[0, -1, 1.5, 17, "2"].map((backgroundCommands) => ({
          activity: { backgroundCommands },
        })),
      ],
    ],
  ];
  const replaced = [
    { attempt: null },
    { parent: "other" },
    { ended: now },
    { cancel: true },
    { status: "completed" },
  ];
  for (const [label, change, stale] of cases) {
    assert.equal(status({ ...run, ...change }, now), label);
    for (const other of [...stale, ...replaced])
      assert.notEqual(
        status({ ...run, ...change, ...other }, now),
        label,
        label + JSON.stringify(other),
      );
  }
  // A closed input says nothing about the work, nor does an offer to end it.
  for (const change of [closed, { ...closed, canEndAndSend: true }]) {
    assert.equal(status({ ...run, ...change }, now), "Running");
    const reviewing = { ...run, ...change, reviewing: true };
    assert.equal(status(reviewing, now), "Reviewing");
  }
});

test("a brief card names the reason it waits, or counts its workers", () => {
  const parallel = {
    limits: { global: 3, project: 2, account: 1 },
    running: 1,
  };
  const wait = { attempt: "a", reason: "CI checks", deadline: now + 60_000 };
  const brief = (change: object) => {
    const { lines, workers, facts, actions, children } = show(change, true);
    assert.deepEqual([facts, actions, children], [[], [], undefined]);
    return [pairs(lines), workers?.total];
  };
  assert.deepEqual(brief({ parallel, externalWait: wait }), [
    ["CI checks · " + date(now + 60_000, true)],
    undefined,
  ]);
  const stale = { ...wait, attempt: "b" };
  assert.deepEqual(brief({ parallel, externalWait: stale }), [[], undefined]);
  const quota = { status: "waiting_quota", quotaWait: { checkAt: now + 1 } };
  assert.deepEqual(brief({ parallel, ...quota }), [
    ["Next quota check · " + date(now + 1, true)],
    undefined,
  ]);
  assert.deepEqual(brief({ parallel, status: "delegated" }), [
    [],
    "Workers 1/2",
  ]);
  // An older daemon counts no workers.
  assert.deepEqual(brief({ status: "delegated" }), [[], undefined]);
});

test("a full card keeps the order of its lines", () => {
  const { lines, facts, preview } = show({
    activity: {
      completed: 3,
      failed: 1,
      gap: true,
      timing: { modelMs: 2000, toolMs: 400 },
    },
    group: { jobs: ["one", "two"] },
    quotaWait: { checkAt: now + 1 },
    externalWait: { attempt: "a", reason: "Build", deadline: now + 2 },
    supervision: {
      attempt: "a",
      quietThreshold: now + 5000,
      checkAt: now + 3,
      reason: "Still building",
    },
    blockedBy: ["other"],
    interimReply: { attempt: "a", text: "So far", truncated: true },
  });
  assert.deepEqual(pairs(facts), [["Open jobs", "2"]]);
  assert.deepEqual(pairs(lines), [
    ["Model time (partial)", "2s"],
    ["Tool time (partial)", "0s"],
    ["Beyond idle limit", "0s"],
    ["Tool calls", "4 · Failed 1"],
    "Build",
    ["Deadline", date(now + 2, true)],
    "Waiting for workspace",
    ["Next quota check", date(now + 1, true)],
    ["Next check", date(now + 3, true)],
    "Still building",
  ]);
  assert.equal(new Set(lines.map((l: any) => l.key)).size, lines.length);
  // The idle limit counts, and shows, only once it has passed.
  assert.deepEqual(lines.map((l: any) => l.after).filter(Boolean), [
    now + 5000,
  ]);
  assert.deepEqual(preview, {
    label: "Reply preview · truncated",
    text: "So far",
  });
});

test("a posted reply leaves the card without a preview", () => {
  const card = show({
    activity: { backgroundCommands: 1 },
    interimReply: { attempt: "a", id: "a:0", readId: "id", truncated: false },
  });
  assert.equal(card.preview, undefined);
  assert.equal(card.head.status, "Background work");
});

test("a preview belongs to the newest command of a live attempt", () => {
  const interimReply = { attempt: "a", text: "Earlier" };
  const line = (preview: string) => ({
    interimReply,
    interruptTimeline: {
      attempt: "a",
      segments: [
        { id: "one", started: 1 },
        { id: "two", started: 2 },
      ],
      preview: { id: preview, text: "Newest" },
    },
  });
  assert.equal(show(line("two")).preview.text, "Newest");
  assert.equal(show(line("one")).preview.text, "Earlier");
  for (const change of [
    { cancel: true },
    { status: "completed" },
    { attempt: "b" },
  ])
    assert.equal(show({ ...line("two"), ...change }).preview, undefined);
});

test("cancelling and resolving pin the attempt on screen", () => {
  assert.deepEqual(show({}).actions, [
    {
      key: "cancel",
      label: "Cancel run",
      danger: true,
      confirm: "Cancel run?",
      request: {
        path: "runs/r/cancel",
        body: { expectedAttempt: "a", expectedStatus: "running" },
      },
    },
  ]);
  const { attempt, ...queued } = { ...run, status: "queued" };
  assert.deepEqual(card(state, queued, false, now).actions[0].request.body, {
    expectedAttempt: null,
    expectedStatus: "queued",
  });
  for (const change of [
    { cancel: true },
    { parent: "p" },
    { status: "completed" },
  ])
    assert.deepEqual(show(change).actions, []);
  const lost = { status: "uncertain", parent: "p", result: "Worker lost" };
  const [action] = show(lost).actions;
  assert.equal(
    action.confirm,
    "Worker lost\nConfirm only after all related processes have stopped.\nConfirming marks the run failed and releases the workspace.",
  );
  assert.deepEqual(action.request, {
    path: "runs/r/resolve",
    body: { confirmStopped: true, expectedAttempt: "a", expectedIssue: null },
  });
  assert.equal(
    show({ ...lost, issue: "worker_lost" }).actions[0].request.body
      .expectedIssue,
    "worker_lost",
  );
});

test("a card offers what stops a job after everything else", () => {
  const parent = {
    ...run,
    id: "p",
    status: "delegated",
    group: { jobs: ["r"] },
  };
  const job = {
    ...run,
    parent: "p",
    architect: undefined,
    executor: "worker",
    canDirectJob: true,
    member: { name: "writer" },
  };
  const now = { ...state, runs: [parent, job] };
  const features = { jobs: ["amend", "redirect", "cancel"] };
  const offered = actions({ ...now, features }, job);
  assert.deepEqual(
    offered.map((a: any) => [a.key, !!a.danger]),
    [
      ["redirect", false],
      ["cancel", true],
    ],
  );
  assert.deepEqual(card({ ...now, features }, job).actions, offered);
  assert.deepEqual(actions(now, job), []);
});

test("the place of a run is the last request of its turn", () => {
  const entry = (id: string, run: string, role = "You", subject = "s") => ({
    id,
    run,
    role,
    subject,
  });
  const entries = [
    entry("first", "r"),
    entry("correction", "r"),
    entry("mirror", "r", "You", "main"),
    entry("reply", "r", "Architect"),
    entry("later", "other"),
  ];
  const at = { id: "s", entry: "correction" };
  assert.deepEqual(place({ ...state, entries }, run), at);
  assert.deepEqual(
    place({ ...state, entries }, { ...run, id: "job", parent: "r" }),
    at,
  );
  assert.deepEqual(place({ ...state, entries: [] }, run), {
    id: "s",
    entry: undefined,
  });
});

test("executor facts explain a stop and count only what was measured", () => {
  const job = {
    ...run,
    parent: "p",
    complexity: "routine",
    recoveryOf: "12345678-rest",
    executorTarget: { modelId: "sample-model", effort: "high" },
    interruption: {
      cause: "output_limit",
      unknownEffects: true,
      recovery: { action: "take_over", change: "unchanged" },
    },
    activity: {
      timing: {
        tokens: { context: 145, output: -1, reasoning: 0 },
        lastUsage: { output: 40 },
      },
    },
  };
  const facts = [
    ["Model", "sample-model"],
    ["Effort", "high · Routine"],
    ["Follows job", "12345678"],
    ["Interrupted", "Output limit · unknown effects"],
    "Architect takeover · No workspace change",
  ];
  assert.deepEqual(pairs(executorFacts(job)), facts);
  assert.deepEqual(pairs(executorFacts(job, true)), [
    ...facts,
    ["Context", "145 tokens"],
    ["Reasoning used", "0 tokens"],
    ["Last response output", "40 tokens"],
  ]);
  const gap = { ...job, activity: { ...job.activity, gap: true } };
  assert.deepEqual(pairs(executorFacts(gap, true)).slice(facts.length), [
    "Activity incomplete · gap recorded",
    ["Context", "145 tokens"],
    ["Reasoning used", "0 tokens"],
  ]);
  assert.deepEqual(pairs(executorFacts({ ...run, complexity: "standard" })), [
    ["Task complexity", "Standard"],
  ]);
  assert.deepEqual(executorFacts(run, true), []);
  assert.match(
    inChinese(() => executorFacts(job)[4].text),
    /架构师接手/,
  );
});
