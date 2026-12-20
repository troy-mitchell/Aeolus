import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Browser modules run directly without a compilation step.
import * as web from "../web/model.js";
test("a project waiting only on admission does not count as running", () => {
  const p = { id: "p", subject: "s", child: "c", status: "delegated" };
  const c = { id: "c", parent: "p", subject: "s", status: "queued" };
  const waiting = { ...c, slotWait: "capacity" };
  assert.deepEqual(web.working({ runs: [p, waiting] }), []);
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
  const next = web.merge(old, delta);
  assert.deepEqual(next.state.entries, [{ id: 2 }]);
  assert.equal(old.state.entries.length, 2);
  assert.throws(() => web.merge(next, delta), /Stale/);
  assert.equal(web.merge(next, old), old);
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
  const update = web.coalesce(async () =>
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
