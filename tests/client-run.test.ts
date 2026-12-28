import { test } from "node:test";
import assert from "node:assert/strict";
import { inChinese } from "./client-language.ts";
import {
  actions,
  actor,
  executorFacts,
  head,
  mark,
  place,
  preview,
  reason,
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
const top = (change: object) => head({ ...run, ...change }, "Claude", now);
const pairs = (lines: any[]) =>
  lines.map((l) => (l.label === undefined ? l.text : [l.label, l.text]));

test("the head names the worker and counts from the current command", () => {
  assert.deepEqual(top({}), {
    mark: "running",
    agent: "Claude",
    word: "Running",
    label: "Claude · Running",
    clock: { text: "1m 1s", since: run.started },
  });
  const corrected = {
    interruptTimeline: {
      attempt: "a",
      segments: [{ id: "fix", started: now - 5000 }],
    },
  };
  assert.equal(top(corrected).clock.since, now - 5000);
  const stale = { ...corrected, attempt: "b" };
  assert.equal(top(stale).clock.since, run.started);
  assert.deepEqual(top({ ended: now - 1000 }).clock, {
    text: "1m 0s",
    ms: 60_000,
  });
  assert.equal(top({ started: undefined }).clock, undefined);
  // A list can outlive the attempt it shows.
  assert.deepEqual(head(undefined, "Claude", now), {
    mark: "unknown",
    agent: "Claude",
    word: "Unconfirmed",
    label: "Claude · Unconfirmed",
    clock: undefined,
  });
  assert.equal(actor(state, { ...run, architect: undefined }), "codex");
  assert.equal(actor({ runs: [] }, { subject: "s" }), "Architect");
  assert.equal(actor(state, { ...run, parent: "p" }), "Executor");
  assert.equal(
    inChinese(() => top({}).label),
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

test("a wait names its reason once, beside a short word for the state", () => {
  const wait = (change: object, others: object[] = []) => {
    const waiting = { ...run, attempt: undefined, ...change };
    const all = { ...state, runs: [waiting, ...others] };
    const { mark, word, label } = head(waiting, "Claude", now);
    assert.equal(label, "Claude · " + status(waiting, now));
    return [mark, word, reason(all, waiting, now)];
  };
  const queued = { status: "queued" };
  const quota = { status: "waiting_quota" };
  const blocked = (blocked: string) => ({
    parent: "p",
    member: { name: "tests", blocked },
  });
  const cases: [change: object, word: string, reason?: string][] = [
    [queued, "Queued", undefined],
    [{ ...queued, blockedReason: "session" }, "Queued", "Waiting for session"],
    [
      { ...queued, blockedReason: "uncertain" },
      "Queued",
      "Waiting for worker recovery",
    ],
    [{ ...queued, slotWait: "account" }, "Queued", "Waiting for account slot"],
    [{ ...queued, slotWait: "capacity" }, "Queued", "Waiting for worker slot"],
    [{ ...queued, reviewing: true }, "Queued", "Review queued"],
    ...[
      ["dependencies", "Waiting for prerequisites"],
      ["resources", "Waiting for shared resource"],
      ["capacity", "Waiting for worker slot"],
      ["account", "Waiting for account slot"],
      ["review", "Waiting for review"],
      ["workspace", "Waiting for workspace"],
    ].map(([key, reason]): [object, string, string] => [
      { ...queued, ...blocked(key) },
      "Queued",
      reason,
    ]),
    [quota, "Waiting", "Waiting for quota"],
    [
      { ...quota, quotaWait: { checkAt: now + 60_000 } },
      "Waiting",
      "Waiting for quota · Next quota check " + date(now + 60_000, true),
    ],
    [
      { ...quota, parent: "p", quotaWait: { selector: "pending" } },
      "Waiting",
      "Selecting executor",
    ],
    [{ ...quota, parent: "p" }, "Waiting", "Waiting for executor"],
    [
      { ...quota, quotaWait: { availability: "setup" } },
      "Waiting",
      "Check architect sign-in and configuration",
    ],
    [
      { ...quota, quotaWait: { availability: "unknown" } },
      "Waiting",
      "Waiting for architect availability",
    ],
    [{ status: "waiting" }, "Waiting", "Waiting for reply"],
  ];
  for (const [change, word, reason] of cases)
    assert.deepEqual(wait(change), ["waiting", word, reason]);
  // The conversations in the way, each once and only those that are known.
  const other = (id: string) => ({ id, subject: "s", status: "running" });
  assert.deepEqual(
    wait({ ...queued, blockedBy: ["a", "b", "gone"] }, [
      other("a"),
      other("b"),
    ]),
    ["waiting", "Queued", "Waiting for workspace · Checkout"],
  );
  assert.deepEqual(wait({ ...queued, blockedBy: ["gone"] }), [
    "waiting",
    "Queued",
    "Waiting for workspace",
  ]);
});

test("a turn with an attempt can stand still, and says for what", () => {
  const wait = (change: object) => {
    const waiting = { ...run, ...change };
    return [mark(waiting, now), reason(state, waiting, now)];
  };
  const external = { attempt: "a", reason: "CI checks", deadline: now + 1 };
  assert.deepEqual(wait({ externalWait: external }), [
    "waiting",
    "CI checks · " + date(now + 1, true),
  ]);
  assert.equal(top({ externalWait: external }).word, "Waiting");
  const running = ["running", undefined];
  assert.deepEqual(
    wait({ externalWait: { ...external, attempt: "b" } }),
    running,
  );
  const retry = {
    nativeQuotaRetryAt: now + 60_000,
    nativeQuotaWindowMinutes: 300,
  };
  assert.deepEqual(wait(retry), [
    "waiting",
    "Client retry at " + date(now + 60_000, true) + " · 5h",
  ]);
  assert.deepEqual(wait({ ...retry, cancel: true }), running);
  // A batch stands still only while none of its jobs works.
  const batch = (parallel: object) =>
    wait({
      status: "delegated",
      parallel: { limits: { global: 3, project: 2 }, ...parallel },
    });
  assert.deepEqual(batch({ running: 0, queued: 1, quota: 1, peak: 2 }), [
    "waiting",
    "Workers 0/2 · Queued 1 · Waiting for quota 1",
  ]);
  assert.deepEqual(batch({ running: 1, quota: 1 }), running);
  assert.deepEqual(batch({ running: 0 }), running);
  // An older daemon counts no workers.
  assert.deepEqual(wait({ status: "delegated" }), running);
});

test("every state has a sign of its own, and an end says why it failed", () => {
  const end = (status: string, result?: string) => {
    const ended = { ...run, status, result, ended: now };
    return [mark(ended, now), reason(state, ended, now)];
  };
  const text = "\nThe client exited.\nExit code 1";
  assert.deepEqual(end("failed", text), ["failed", "The client exited."]);
  assert.deepEqual(end("failed"), ["failed", undefined]);
  assert.deepEqual(end("uncertain", text), ["alert", "The client exited."]);
  // Its state says that the client goes on, until it has ended.
  const alone = {
    ...run,
    status: "uncertain",
    result: text,
    clientAlive: true,
  };
  assert.equal(status(alone, now), "Still running, connection lost");
  assert.equal(reason(state, alone, now), undefined);
  assert.deepEqual(end("completed", text), ["done", undefined]);
  assert.deepEqual(end("cancelled", text), ["stopped", undefined]);
  assert.equal(end("later")[0], "unknown");
});

test("a posted reply leaves the card without a preview", () => {
  const posted = {
    ...run,
    activity: { backgroundCommands: 1 },
    interimReply: { attempt: "a", id: "a:0", readId: "id", truncated: false },
  };
  assert.equal(preview(posted), undefined);
  assert.equal(status(posted, now), "Background work");
  assert.equal(
    preview({ ...posted, interimReply: { attempt: "a", text: "Here" } })?.text,
    "Here",
  );
});

test("a preview belongs to the newest command of a live attempt", () => {
  const interimReply = { attempt: "a", text: "Earlier" };
  const text = (change: object) => preview({ ...run, ...change })?.text;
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
  assert.equal(text(line("two")), "Newest");
  assert.equal(text(line("one")), "Earlier");
  for (const change of [
    { cancel: true },
    { status: "completed" },
    { attempt: "b" },
  ])
    assert.equal(text({ ...line("two"), ...change }), undefined);
  assert.equal(
    preview({ ...run, interimReply: { ...interimReply, truncated: true } })
      .label,
    "Reply preview · truncated",
  );
});

test("stopping and resolving pin the attempt on screen", () => {
  const show = (change: object) => ({
    actions: actions(state, { ...run, ...change }),
  });
  assert.deepEqual(show({}).actions, [
    {
      key: "cancel",
      label: "Stop task",
      danger: true,
      // The question names the task, and its request tells two of them apart.
      confirm: { title: "Stop task “Checkout”?", text: "Check it" },
      request: {
        path: "runs/r/cancel",
        body: { expectedAttempt: "a", expectedStatus: "running" },
      },
    },
  ]);
  const { attempt, ...queued } = { ...run, status: "queued" };
  assert.deepEqual(actions(state, queued)[0].request.body, {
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
  assert.equal(
    show({ ...lost, clientAlive: true }).actions[0].confirm.split("\n")[1],
    "The client is still running. Wait until it ends or stop it.",
  );
});

test("what stops a job is offered after everything else", () => {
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
  assert.deepEqual(pairs(executorFacts(job)), [
    ...facts,
    ["Context", "145 tokens"],
    ["Reasoning used", "0 tokens"],
    ["Last response output", "40 tokens"],
  ]);
  const gap = { ...job, activity: { ...job.activity, gap: true } };
  assert.deepEqual(pairs(executorFacts(gap)).slice(facts.length), [
    "Activity incomplete · gap recorded",
    ["Context", "145 tokens"],
    ["Reasoning used", "0 tokens"],
  ]);
  assert.deepEqual(pairs(executorFacts({ ...run, complexity: "standard" })), [
    ["Task complexity", "Standard"],
  ]);
  assert.deepEqual(executorFacts(run), []);
  assert.match(
    inChinese(() => executorFacts(job)[4].text),
    /架构师接手/,
  );
});
