import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Browser modules run directly without a compilation step.
import * as web from "../client/model.js";
// @ts-expect-error Browser modules run directly without a compilation step.
import { coalesce, merge } from "../client/snapshot.js";
// @ts-expect-error Browser modules run directly without a compilation step.
import { readable } from "../client/reading.js";
test("console uses request order and exact original IDs for direct, routed and mirrored rows", () => {
  const first = { role: "You", id: "u", run: "r", subject: "p", text: "same" };
  const compiled = {
    ...first,
    id: "task",
    subject: "q",
    run: "r2",
    text: "compiled",
  };
  const reply = {
    ...compiled,
    role: "Architect",
    id: "answer",
    text: "answer",
  };
  const state = {
    entries: [
      first,
      { ...first, id: "prompt", subject: "main", run: "exchange" },
      compiled,
      {
        ...compiled,
        subject: "main",
        id: "ack",
        role: "Console",
        run: "exchange",
        text: "sent",
      },
      reply,
      { ...reply, subject: "main", role: "You" },
      { ...first, role: "Architect", id: "late", text: "late" },
    ],
    exchanges: [
      { id: "exchange", subject: "q", text: "original", status: "done" },
    ],
    runs: [
      { id: "r", subject: "p", status: "running" },
      { id: "r2", subject: "q", status: "queued" },
    ],
    timeline: [
      { target: 0, entries: [0, 6], run: 0 },
      { exchange: 0, target: 2, entries: [3, 5], run: 1 },
    ],
  };
  const before = structuredClone(state);
  const rows = web.messages(state, "main");
  assert.deepEqual(
    rows.map((e: any) => e.id),
    ["u", "late", "progress:r", "prompt", "ack", "answer", "progress:r2"],
  );
  assert.deepEqual(
    rows.map((e: any) => e.folded),
    [true, true, true, false, false, false, false],
  );
  assert.equal(rows[3].text, "original");
  assert.equal(rows[3].source, "task");
  assert.equal(rows[4].source, "task");
  assert.equal(rows[5].mirror, true);
  assert.equal(rows[5].source, "answer");
  assert.equal(rows[5].link, "q");
  const notice = { kind: "unread", id: "answer", subject: "q", source: "r2" };
  assert.equal(readable(state, rows[5], notice), true);
  for (const change of [
    { source: "other" },
    { kind: "review" },
    { needs: true },
    { muted: true },
    { subject: "p" },
  ])
    assert.equal(readable(state, rows[5], { ...notice, ...change }), false);
  const stale = structuredClone(state);
  stale.entries[5].text = "stale";
  assert.equal(readable(stale, web.messages(stale, "main")[5], notice), false);
  assert.equal(rows[1].source, "late");
  const toggles = new Set([rows[0].turn, rows[3].turn]);
  const changed = web.messages(state, "main", toggles);
  assert.equal(readable(state, changed[5], notice), false);
  assert.deepEqual(
    changed.map((e: any) => e.folded),
    [false, false, false, true, true, true, true],
  );
  assert.deepEqual(web.messages(state, "q", toggles), [
    compiled,
    reply,
    { id: "progress:r2", progress: state.runs[1] },
  ]);
  assert.deepEqual(state, before);
  // Indices are snapshot-local, fold choices survive pruning.
  const after = web.messages(
    {
      ...state,
      entries: state.entries.slice(1),
      timeline: [{ exchange: 0, target: 1, entries: [2, 4], run: 1 }],
    },
    "main",
    toggles,
  );
  assert.equal(after[0].folded, true);
  assert.equal(after[2].source, "answer");
});

test("only a completed direct answer with the same text can acknowledge the console notice", () => {
  const state = {
    exchanges: [
      { id: "exchange", kind: "direct", answer: "yes", status: "done" },
    ],
  };
  const e = { subject: "main", run: "exchange", id: "answer", text: "yes" };
  const notice = {
    subject: "main",
    source: "exchange",
    id: "answer",
    kind: "unread",
  };
  assert.equal(readable(state, e, notice), true);
  for (const change of [
    { pendingAnswer: true },
    { id: "other" },
    { text: "stale" },
    { subject: "project" },
  ])
    assert.equal(readable(state, { ...e, ...change }, notice), false);
  state.exchanges[0].status = "running";
  assert.equal(readable(state, e, notice), false);
});

test("a receipt replaces the native acknowledgement and orphan runs add no console cards", () => {
  const state = {
    entries: [{ id: "prompt", subject: "main", run: "x", role: "You" }],
    exchanges: [
      {
        id: "x",
        subject: "p",
        text: "ask",
        inputId: "n",
        answer: "Dispatched",
      },
    ],
    runs: [{ id: "orphan", subject: "p", status: "running" }],
    timeline: [{ exchange: 0, entries: [] }],
  };
  const rows = web.messages(state, "main");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].inputId, "n");
  assert.equal(rows[0].id, "prompt");
  assert.deepEqual(web.messages({ ...state, timeline: [] }, "main"), []);
});

test("a project waiting only on admission does not count as running", () => {
  const p = { id: "p", subject: "s", child: "c", status: "delegated" };
  const c = { id: "c", parent: "p", subject: "s", status: "queued" };
  const waiting = { ...c, slotWait: "capacity" };
  assert.deepEqual(web.working({ runs: [p, waiting] }), []);
  assert.deepEqual(
    web.working({ runs: [p, { ...c, blockedBy: ["recovering"] }] }),
    [],
  );
  assert.deepEqual(
    web.working({ runs: [p, { ...waiting, status: "running" }] }),
    [p],
  );
  const batch = { ...p, group: { jobs: ["c", "other"] } };
  const blocked = { ...c, member: { blocked: "account" } };
  assert.deepEqual(web.working({ runs: [batch, blocked] }), []);
  assert.deepEqual(
    web.working({
      runs: [batch, blocked, { ...c, id: "other", status: "running" }],
    }),
    [batch],
  );
});

test("text references are local to a full snapshot and never survive as links in deltas", () => {
  const rows = {
    entries: [
      { id: "a", text: "3" },
      { id: "b", text: 0 },
    ],
    runs: [{ id: "r", text: 0, result: 0 }],
    exchanges: [{ id: "x", answer: 0, text: "literal" }],
  };
  const wire = { revision: "first", state: rows, entryTextRefs: 1 };
  const initial = merge(null, wire);
  assert.equal(initial.state.entries[1].text, "3");
  assert.equal(initial.state.runs[0].result, "3");
  assert.equal(initial.state.exchanges[0].answer, "3");
  const changed = merge(initial, {
    base: "first",
    revision: "second",
    patch: { entries: { length: 1, edits: [[0, { id: "c", text: "new" }]] } },
  });
  assert.equal(changed.state.runs[0].text, "3");
  assert.equal(changed.state.entries[0].text, "new");
  for (const text of [-1, 2, 1, 0.5]) {
    const state = { ...rows, runs: [{ text }] };
    assert.throws(() => merge(null, { ...wire, state }), /reference/);
  }
  assert.equal(merge(null, { state: rows }).state.entries[1].text, 0);
});
test("browser reconciles changes and deletions against the exact revision", () => {
  const old = {
    revision: "one",
    state: { entries: [{ id: 1 }, { id: 2 }], runs: [] },
  };
  const delta = {
    base: "one",
    revision: "two",
    state: { throughSeq: 2 },
    patch: { entries: { length: 1, edits: [[0, { id: 2 }]] } },
  };
  const next = merge(old, delta);
  assert.deepEqual(next.state.entries, [{ id: 2 }]);
  assert.equal(old.state.entries.length, 2);
  assert.throws(() => merge(next, delta), /Stale/);
  assert.equal(merge(next, old), old);
});
test("a corrected live card moves once, with a fresh clock and a separate held turn", () => {
  const run = {
    id: "parent",
    subject: "p",
    attempt: "a",
    status: "running",
    started: 10,
    interruptTimeline: {
      attempt: "a",
      segments: [{ id: "fix", started: 50, superseded: true }],
    },
  };
  const prompt = {
    role: "You",
    run: "parent",
    subject: "p",
    id: "original",
    text: "start",
  };
  const state = {
    entries: [
      prompt,
      { ...prompt, id: "next", inputId: "fix" },
      { ...prompt, id: "held", inputId: "held" },
    ],
    inputs: [{ id: "held", status: "held" }],
    runs: [run],
    exchanges: [],
    timeline: [
      { target: 0, entries: [0], previous: { run: 0, segment: 0 } },
      { target: 1, entries: [1], run: 0 },
      { target: 2, entries: [2] },
    ],
  };
  for (const id of ["main", "p"]) {
    const rows = web.messages(state, id);
    assert.deepEqual(
      rows.map((e: any) => e.id),
      [
        "original",
        "previous:parent:parent",
        "next",
        "progress:parent:fix",
        "held",
      ],
    );
    assert.equal(rows[1].previous.elapsed, 40);
    assert.equal(rows[1].previous.superseded, true);
    assert.equal(web.command(rows[3].progress).started, 50);
    assert.equal(rows[3].progress.id, "parent");
  }
  // A later interrupt may start before a previously queued follow-up.
  const [original, correction, queued] = state.entries;
  state.entries = [original, queued, correction];
  assert.deepEqual(
    web.messages(state, "p").map((e: any) => e.id),
    [
      "original",
      "previous:parent:parent",
      "next",
      "progress:parent:fix",
      "held",
    ],
  );
  run.attempt = "new";
  assert.equal(web.command(run).started, 10);
  // An open card asks about a run that the snapshot no longer holds.
  assert.equal(web.command(undefined), undefined);
  assert.deepEqual(
    web.messages(state, "p").map((e: any) => e.id),
    ["original", "next", "progress:parent", "held"],
  );
});
test("console joins out of order replies by exchange, preserves background entries and project routes", () => {
  const state = {
    entries: [
      { role: "You", run: "a", subject: "main" },
      { role: "You", run: "b", subject: "main" },
      { role: "Console", run: "b", text: "second", subject: "main" },
      { role: "Console", run: "a", text: "first", subject: "main" },
      { role: "App", run: "c", text: "notice", subject: "main" },
      { subject: "p", text: "internal" },
    ],
    exchanges: [
      { id: "a", text: "1", subject: "p" },
      { id: "b", text: "2" },
    ],
  };
  const rows = web.messages(state, "main");
  assert.deepEqual(
    rows.map((e: any) => e.text),
    ["1", "first", "2", "second", "notice"],
  );
  assert.equal(rows[1].link, "p");
  assert.equal(web.messages(state, "p").length, 1);
});
test("queue and redirect pin their distinct attempts and disappear when unavailable", () => {
  const run = {
    id: "r",
    status: "delegated",
    attempt: "a",
    queueAfterReview: true,
    directionTarget: { job: "job", attempt: "child" },
  };
  const state = { features: { send: ["queue", "interrupt"] } };
  assert.deepEqual(web.modes(state, run), ["queue", "interrupt"]);
  assert.deepEqual(web.sendBody("go", "interrupt", run), {
    text: "go",
    mode: "redirect",
    expectedRun: "r",
    expectedAttempt: "a",
    expectedJob: "job",
    expectedJobAttempt: "child",
  });
  assert.equal(web.sendBody("go", "queue", run).mode, "queue");
  // Never redirect a job without naming it. The daemon refuses the rest.
  assert.equal(
    web.sendBody("go", "interrupt", { ...run, directionTarget: null }).mode,
    "interrupt",
  );
  assert.deepEqual(web.modes({}, run), []);
  assert.deepEqual(web.modes(state, { ...run, cancel: true }), []);
  assert.deepEqual(web.modes(state, { ...run, directionTarget: null }), [
    "queue",
  ]);
});
test("independent counts, elapsed time and usage retain presentation semantics", () => {
  const state = {
    runs: [
      { status: "running" },
      { status: "running", parent: "r" },
      { status: "waiting", subject: "another" },
    ],
    inbox: [{ needs: true }, { needs: true, muted: true }, { needs: false }],
  };
  assert.deepEqual(
    web.attention(state).map((a: unknown[]) => a.length),
    [1, 1, 1],
  );
  assert.equal(web.duration(90061000), "1d 1h 1m 1s");
  const amount = {
    remaining: 0.001,
    unit: "USD",
    total: 20,
    type: "subscription",
  };
  assert.equal(web.remaining(amount), 0);
  assert.equal(web.remaining({ ...amount, type: "balance" }), 0.001);
  assert.equal(web.remaining({}), undefined);
});
test("a creation receipt waits for the post-command snapshot even during a background read", async () => {
  const old = Promise.withResolvers<string>(),
    fresh = Promise.withResolvers<string>();
  let reads = 0,
    opened = false;
  const update = coalesce(async () =>
    ++reads === 1 ? old.promise : fresh.promise,
  );
  const background = update();
  const afterCreate = update();
  const socket = update();
  assert.equal(reads, 1);
  assert.equal(afterCreate, socket);
  const opening = afterCreate.then((name: string) => {
    assert.equal(name, "project");
    opened = true;
  });
  old.resolve("console");
  await background;
  assert.equal(reads, 2);
  assert.equal(opened, false);
  fresh.resolve("project");
  await opening;
  assert.ok(opened);
});
test("an unresolved child keeps its decision visible without counting the parent as running", () => {
  const state = {
    runs: [
      { subject: "p", id: "r", status: "delegated" },
      { subject: "p", id: "j", parent: "r", status: "uncertain" },
    ],
    inbox: [{ needs: true, subject: "p" }],
  };
  assert.deepEqual(
    web.attention(state).map((g: unknown[]) => g.length),
    [1, 0, 0],
  );
});

test("time rows distinguish active tool time, quota holds and overlapping quiet intervals", () => {
  const run = {
    status: "running",
    attempt: "x",
    activity: {
      timing: { modelMs: 2000, toolMs: 400 },
      current: {},
      lastActivityAt: 100,
    },
    supervision: { attempt: "x", quietThreshold: 5000, excessMs: 3000 },
    quotaWaitMs: 1000,
  };
  const rows = web.timeRows(run);
  assert.deepEqual(
    rows.map((x: any) => [x.label, x.ms, x.since]),
    [
      ["Model time", 2000, undefined],
      ["Tool time", 400, 100],
      ["Quota wait", 1000, undefined],
      ["Beyond idle limit", 3000, 5000],
    ],
  );
  const ended = web.timeRows({ ...run, ended: 6000, status: "completed" });
  assert.equal(ended.at(-1).ms, 4000);
  assert(ended.every((x: any) => !x.since));
  assert.equal(
    web.timeRows({ status: "waiting_quota", quotaWait: { since: 20 } })[0]
      .since,
    20,
  );
  assert.deepEqual(
    web.timeRows({
      status: "waiting_quota",
      quotaWait: { since: 20, selector: "pending" },
    }),
    [],
  );
  assert.deepEqual(web.timeRows({}), []);
});

test("batch cards retain sibling order, guarded controls and live attention with a waiting sibling", () => {
  const parent = {
    id: "p",
    subject: "s",
    status: "delegated",
    attempt: "review",
    group: { jobs: ["b", "a", "c"] },
  };
  const a = {
    id: "a",
    subject: "s",
    parent: "p",
    member: { revision: 2 },
    status: "queued",
    canAmend: true,
  };
  const b = {
    ...a,
    id: "b",
    status: "running",
    attempt: "worker",
    canAmend: false,
    canDirectJob: true,
  };
  const c = { ...a, id: "c", status: "waiting_quota", canAmend: false };
  const state = {
    features: { jobs: ["amend", "cancel", "redirect"] },
    runs: [parent, a, b, c, { ...b, id: "x", subject: "another" }],
  };
  assert.deepEqual(web.jobs(state, parent), [b, a, c]);
  assert.deepEqual(web.working(state), [parent]);
  assert.deepEqual(web.jobAction(state, b, "redirect", "Keep ABI"), [
    "subjects/s/send",
    {
      expectedRun: "p",
      expectedAttempt: "review",
      mode: "redirect",
      expectedJob: "b",
      expectedJobAttempt: "worker",
      text: "Keep ABI",
    },
  ]);
  assert.deepEqual(web.jobAction(state, a, "amend", "Keep ABI"), [
    "runs/a/amend",
    {
      expectedParent: "p",
      expectedRevision: 2,
      expectedStatus: "queued",
      expectedAttempt: null,
      text: "Keep ABI",
    },
  ]);
  assert.equal(web.jobAction(state, b, "amend", "edit"), undefined);
  assert.equal(web.jobAction(state, c, "cancel")[0], "runs/c/cancel");
  assert.equal(
    web.jobAction({ ...state, features: {} }, a, "cancel"),
    undefined,
  );
  assert.equal(
    web.jobAction(state, { ...a, member: { review: "pending" } }, "cancel"),
    undefined,
  );
  assert.deepEqual(
    web.jobs(state, { ...parent, group: undefined, child: "c" }),
    [c],
  );
  const reviewing = {
    ...parent,
    status: "running",
    child: "a",
    group: { ...parent.group, reviewing: "a" },
  };
  const reviewState = { ...state, runs: [reviewing, a, b, c] };
  assert.deepEqual(
    web.jobAction(reviewState, b, "redirect", "Keep ABI"),
    web.jobAction(state, b, "redirect", "Keep ABI"),
  );
  assert.equal(
    web.sendBody("ordinary", "interrupt", reviewing).mode,
    "interrupt",
  );
  assert.equal(
    web.jobAction(
      { ...state, runs: [{ ...reviewing, status: "waiting" }, a, b, c] },
      b,
      "redirect",
      "late",
    ),
    undefined,
  );
  parent.group.jobs = ["c"];
  assert.equal(web.jobAction(state, b, "redirect", "late"), undefined);
  assert.deepEqual(web.working(state), []);
});
test("closed clients require an explicit stop offer tied to the displayed writer", () => {
  const state = { features: { send: ["queue", "interrupt"] } };
  const closed = {
    id: "r",
    attempt: "a",
    status: "running",
    inputClosed: true,
    canInterrupt: true,
  };
  assert.deepEqual(web.modes(state, closed), ["queue"]);
  const offered = { ...closed, canStopAndSend: true };
  assert.deepEqual(web.modes(state, offered), ["stopAndSend", "queue"]);
  assert.deepEqual(web.sendBody("correction", "stopAndSend", offered), {
    text: "correction",
    mode: "stopAndSend",
    expectedRun: "r",
    expectedAttempt: "a",
  });
  assert.deepEqual(web.modes(state, { ...offered, stoppingForInput: true }), [
    "queue",
  ]);
  assert.deepEqual(web.modes(state, { ...offered, cancel: true }), []);
  assert.deepEqual(web.modes({}, offered), []);
});
test("ending a closed turn is offered only without a proven stop and releases only the first held message", () => {
  const run = {
    id: "r",
    subject: "p",
    attempt: "a",
    status: "running",
    inputClosed: true,
    canEndAndSend: true,
  };
  const state = {
    features: { send: ["queue", "interrupt"] },
    inputs: [
      { id: "sent", status: "completed" },
      { id: "one", status: "held" },
      { id: "two", status: "held" },
    ],
    entries: ["sent", "one", "two"].map((id) => ({
      id,
      inputId: id,
      run: "r",
      subject: "p",
    })),
  };
  assert.deepEqual(web.modes(state, run), ["endAndSend", "queue"]);
  assert.deepEqual(web.modes(state, { ...run, canStopAndSend: true }), [
    "stopAndSend",
    "queue",
  ]);
  assert.equal(web.releasable(state, run), "one");
  assert.equal(web.releasable({ ...state, inputs: [] }, run), undefined);
  assert.equal(web.waitingForClientExit(run), false);
  const bound = {
    mode: "endAndSend",
    expectedRun: "r",
    expectedAttempt: "a",
  };
  assert.deepEqual(web.sendBody("next", "endAndSend", run), {
    text: "next",
    ...bound,
  });
  assert.deepEqual(
    JSON.parse(JSON.stringify(web.sendBody(undefined, "endAndSend", run))),
    bound,
  );
  for (const change of [
    { endingForInput: true },
    { stoppingForInput: true },
    { cancel: true },
    { inputClosed: false },
    { canEndAndSend: undefined },
    { status: "delegated" },
    { attempt: undefined },
  ]) {
    const stale = { ...run, ...change };
    assert(!web.modes(state, stale).includes("endAndSend"));
    assert.equal(web.releasable(state, stale), undefined);
  }
  assert.deepEqual(web.modes({ ...state, features: {} }, run), []);
  assert.equal(web.releasable({ ...state, features: {} }, run), undefined);
  assert(web.waitingForClientExit({ ...run, endingForInput: true }));
});
test("workspace groups keep notices independent from working sessions and exclude blocked jobs from running", () => {
  const subjects = [
    "shared",
    "question",
    "muted",
    "waiting",
    "blocked",
    "idle",
  ].map((id) => ({ id, title: id, cwd: "/same" }));
  const runs = [
    {
      id: "root",
      subject: "shared",
      status: "delegated",
      group: { jobs: ["worker", "next"] },
    },
    { id: "worker", subject: "shared", parent: "root", status: "running" },
    {
      id: "next",
      subject: "shared",
      parent: "root",
      status: "queued",
      slotWait: "account",
    },
    { id: "wait", subject: "waiting", status: "waiting_quota" },
    { id: "question", subject: "question", status: "waiting" },
    { id: "lock", subject: "blocked", status: "queued", blockedBy: ["root"] },
  ];
  const inbox = [
    { id: "reply", subject: "shared", kind: "unread" },
    { id: "decision", subject: "question", needs: true, questionId: "id" },
    { id: "muted", subject: "muted", needs: true, muted: true },
  ];
  const state = { subjects, inbox, runs };
  const unchanged = structuredClone(state);
  const groups = web.workspaceGroups(state);
  assert.deepEqual(groups.inbox, [inbox[1], inbox[0]]);
  assert.deepEqual(groups.running, [runs[0]]);
  assert.deepEqual(groups.waiting, [runs[5], runs[4], runs[3]]);
  assert.deepEqual(groups.idle, [subjects[5], subjects[2]]);
  assert.deepEqual(state, unchanged);
});
