import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PAUSE,
  RETRIES,
  readable,
  receipts,
  settled,
  // @ts-expect-error Browser modules run directly without a compilation step.
} from "../client/reading.js";

// A reader 700 pixels tall over messages measured in CSS pixels. Time only
// moves when a test advances it.
const height = 700;
function reader() {
  const reads = receipts();
  let now = 1000;
  const observe = (...rows: any[]) =>
    reads.observe(
      rows.map(([id, top, total]) => ({
        id,
        first: Math.max(0, top),
        end: Math.min(total, top + height),
        total,
      })),
      true,
      now,
    );
  return {
    reads,
    observe,
    wait: (ms: number) => (now += ms),
    // Move there and let the client run its own follow-up check.
    rest(...rows: any[]): string[] {
      const { read, wait } = observe(...rows);
      if (wait === undefined) return read;
      now += wait;
      return [...read, ...observe(...rows).read];
    },
    interrupt(ms = 0) {
      reads.observe([], false, now);
      now += ms;
    },
  };
}
const total = 3000;
const end = total - height;

test("an address is settled once no snapshot part waits for its receipt", () => {
  const preview = { attempt: "a", readId: "live", text: "Answer" };
  const run = { id: "r", subject: "s", status: "running", attempt: "a" };
  const at = (id: string, inbox: object[] = [], change: object = {}) =>
    settled({ inbox, runs: [{ ...run, ...change }] }, id);
  assert.equal(at("n"), true);
  assert.equal(at("n", [{ id: "n" }]), false);
  assert.equal(at("n", [{ id: "other" }]), true);
  assert.equal(at("w", [], { quietReview: { id: "w" } }), false);
  assert.equal(at("live", [], { interimReply: preview }), false);
  assert.equal(
    at("live", [], { interimReply: { ...preview, read: true } }),
    true,
  );
});

test("live reads require the same complete preview in the snapshot and the painted row", () => {
  const reads = receipts();
  const preview = {
    attempt: "a",
    readId: "id",
    text: "Answer",
    truncated: false,
  };
  const run = {
    id: "r",
    subject: "s",
    status: "running",
    attempt: "a",
    interimReply: preview,
  };
  const row = {
    preview: true,
    text: "Answer",
    id: "id",
    run: "r",
    subject: "s",
  };
  const targets = (r: object, e: object, inbox: object[] = []) =>
    reads.targets({ inbox, runs: [r] }, () => e);
  assert.deepEqual(targets(run, row), ["id"]);
  for (const delta of [
    { id: "unrelated" },
    { run: "old" },
    { subject: "different" },
    { text: "Partial" },
    { preview: false },
    { pendingAnswer: true },
    { folded: true },
  ])
    assert.deepEqual(targets(run, { ...row, ...delta }), []);
  for (const delta of [
    { status: "uncertain" },
    { parent: "another" },
    { cancel: true },
    { attempt: "b" },
    { interimReply: { ...preview, read: true } },
    { interimReply: { ...preview, truncated: true } },
    { interimReply: { ...preview, truncated: undefined } },
    { interimReply: { ...preview, readId: undefined } },
  ])
    assert.deepEqual(targets({ ...run, ...delta }, row), []);
  reads.visit("id");
  const notice = { id: "id", kind: "unread", subject: "s", source: "r" };
  assert.deepEqual(
    targets(run, row, [{ ...notice, kind: "question", needs: true }]),
    [],
  );
  const done = { ...run, status: "completed" };
  assert.deepEqual(targets(done, row, [notice]), []);
  assert.deepEqual(targets(done, { ...row, preview: undefined }, [notice]), [
    "id",
  ]);
});

test("a posted reply without a notice is read through its own entry", () => {
  const reads = receipts();
  const posted = { attempt: "a", id: "a:1", readId: "id", truncated: false };
  const run = {
    id: "r",
    subject: "s",
    status: "running",
    attempt: "a",
    interimReply: posted,
  };
  const row = { id: "id", run: "r", subject: "s", text: "Answer" };
  const targets = (r: object, e?: object, inbox: object[] = []) =>
    reads.targets({ inbox, runs: [r] }, () => e);
  assert.deepEqual(targets(run, row), ["id"]);
  assert.equal(settled({ inbox: [], runs: [run] }, "id"), false);
  // An answer to a command has a notice as well. One receipt covers both.
  const notice = { id: "id", kind: "unread", subject: "s", source: "r" };
  assert.deepEqual(targets(run, row, [notice]), ["id"]);
  for (const delta of [
    { id: "unrelated" },
    { run: "old" },
    { subject: "main" },
    { pendingAnswer: true },
    { folded: true },
  ])
    assert.deepEqual(targets(run, { ...row, ...delta }), []);
  assert.deepEqual(targets(run), []);
  for (const delta of [
    { status: "completed" },
    { parent: "another" },
    { cancel: true },
    { attempt: "b" },
    { interimReply: { ...posted, read: true } },
    { interimReply: { ...posted, readId: undefined } },
  ])
    assert.deepEqual(targets({ ...run, ...delta }, row), []);
  const read = { ...run, interimReply: { ...posted, read: true } };
  assert.equal(settled({ inbox: [], runs: [read] }, "id"), true);
});

test("a new live reply restarts the pause even for identical text and height", () => {
  const r = reader();
  r.observe(["first", 0, 100]);
  r.wait(PAUSE);
  assert.deepEqual(r.observe(["second", 0, 100]), { read: [], wait: PAUSE });
  r.wait(PAUSE);
  assert.deepEqual(r.observe(["second", 0, 100]).read, ["second"]);
  assert.deepEqual(r.rest(["second", 0, 100]), []);
});

test("a long reply counts once every row was shown and the end holds still", () => {
  const r = reader();
  for (const top of [0, 600, 1200, 1800])
    assert.deepEqual(r.rest(["long", top, total]), []);
  assert.deepEqual(r.observe(["long", end, total]), { read: [], wait: PAUSE });
  r.wait(PAUSE - 1);
  assert.deepEqual(r.observe(["long", end, total]), { read: [], wait: 1 });
  r.wait(1);
  assert.deepEqual(r.observe(["long", end, total]).read, ["long"]);
  r.wait(PAUSE);
  assert.deepEqual(r.observe(["long", end, total]), {
    read: [],
    wait: undefined,
  });
});

test("a jump to the end or a clipped tail leaves a long reply unread", () => {
  const r = reader();
  assert.deepEqual(r.rest(["long", end, total]), []);
  assert.deepEqual(r.rest(["long", 0, total]), []);
  assert.deepEqual(r.rest(["long", end, total]), []);
  // Rows seen before the jump stay seen while the message is displayed.
  for (const top of [600, 1200, 1800]) r.rest(["long", top, total]);
  assert.deepEqual(r.rest(["long", end, total]), ["long"]);
});

test("rows crossed by an animated jump are not shown", () => {
  const r = reader();
  r.rest(["long", 0, total]);
  // Consecutive frames overlap, as they do when a browser animates End.
  for (let top = 0; top < end; top += 250) {
    r.wait(16);
    assert.deepEqual(r.observe(["long", top, total]).read, []);
  }
  assert.deepEqual(r.rest(["long", end, total]), []);
  // The same frames at a readable speed cover the message without a stop.
  r.rest(["long", 0, total]);
  for (let top = 0; top < end; top += 16) {
    r.wait(16);
    assert.deepEqual(r.observe(["long", top, total]).read, []);
  }
  assert.deepEqual(r.rest(["long", end, total]), ["long"]);
});

test("scrolling back and forth keeps coverage until the message leaves the reader", () => {
  const r = reader();
  for (const top of [0, 600, 1200, 600, 0, 1200, 1800])
    assert.deepEqual(r.rest(["long", top, total]), []);
  assert.deepEqual(r.rest(["long", end, total]), ["long"]);
  for (const top of [0, 600, 1200, 1800]) r.rest(["other", top, total]);
  assert.deepEqual(r.rest(), []);
  assert.deepEqual(r.rest(["other", end, total]), []);
});

test("a new message height restarts coverage and a new reader height does not", () => {
  const r = reader();
  for (const top of [0, 600, 1200, 1800]) r.rest(["long", top, total]);
  assert.deepEqual(r.rest(["long", 3400 - height, 3400]), []);
  for (const top of [0, 600, 1200, 1800, 2400]) r.rest(["long", top, 3400]);
  const view = { id: "long", total: 3400, end: 3400 };
  const at = (first: number, now: number) =>
    r.reads.observe([{ ...view, first }], true, now).read;
  // A keyboard covers part of the reader without moving the message.
  assert.deepEqual(at(3000, 1e6), []);
  assert.deepEqual(at(3000, 1e6 + PAUSE), ["long"]);
});

test("two replies are read independently and a short one needs the same pause", () => {
  const r = reader();
  assert.deepEqual(r.rest(["short", 0, 120], ["long", 0, total]), ["short"]);
  for (const top of [600, 1200, 1800]) r.rest(["long", top, total]);
  assert.deepEqual(r.rest(["long", end, total], ["next", 0, 80]), [
    "long",
    "next",
  ]);
  r.observe(["passed", 0, 80]);
  r.wait(PAUSE - 1);
  r.observe();
  r.wait(PAUSE);
  assert.deepEqual(r.observe(["passed", 0, 80]).read, []);
});

test("a covered, blurred or offline reader only pauses reading", () => {
  const r = reader();
  for (const top of [0, 600, 1200, 1800]) r.rest(["long", top, total]);
  r.observe(["long", end, total]);
  r.wait(PAUSE - 1);
  r.interrupt(5000);
  assert.deepEqual(r.observe(["long", end, total]), { read: [], wait: PAUSE });
  r.wait(PAUSE);
  assert.deepEqual(r.observe(["long", end, total]).read, ["long"]);
  // Scrolling behind the interruption still leaves a gap.
  for (const top of [0, 600]) r.rest(["other", top, total]);
  r.interrupt(5000);
  assert.deepEqual(r.rest(["other", end, total]), []);
});

test("an inbox visit needs one uninterrupted pause on screen", () => {
  const r = reader();
  r.reads.visit("long");
  assert.deepEqual(r.observe(["other", 0, total]).read, []);
  r.wait(PAUSE);
  r.observe(["long", 0, total]);
  r.wait(PAUSE - 1);
  r.interrupt(5000);
  assert.deepEqual(r.observe(["long", 0, total]).read, []);
  r.wait(PAUSE - 1);
  assert.deepEqual(r.observe(["long", 40, total]).read, []);
  r.wait(1);
  // Reading on during the pause keeps the visit.
  assert.deepEqual(r.observe(["long", 80, total]).read, ["long"]);
  r.reads.visit("gone");
  r.reads.leave();
  assert.deepEqual(r.rest(["gone", 0, total]), []);
});

test("each reply is written once and a write lost out of sight waits for nothing", () => {
  const r = reader();
  assert.deepEqual(r.rest(["a", 0, 80]), ["a"]);
  assert.deepEqual(r.rest(["a", 0, 80]), []);
  // The response can also be lost after the reader has already gone.
  r.interrupt();
  assert.deepEqual(r.rest(["a", 0, 80]), []);
  r.interrupt();
  r.reads.failed("a");
  assert.deepEqual(r.rest(["a", 0, 80]), ["a"]);
});

test("a failed write goes again a few times on screen and a refusal waits for another display", () => {
  for (const visited of [false, true]) {
    const r = reader();
    if (visited) r.reads.visit("a");
    const row = ["a", 0, 80];
    assert.deepEqual(r.rest(row), ["a"]);
    for (let n = 0; n < RETRIES; n++) {
      r.reads.failed("a");
      const wait = 1000 * 2 ** n;
      assert.deepEqual(r.observe(row), { read: [], wait });
      r.wait(wait - 1);
      assert.deepEqual(r.observe(row), { read: [], wait: 1 });
      r.wait(1);
      assert.deepEqual(r.observe(row).read, ["a"]);
    }
    // Then it waits for another display, or another visit.
    r.reads.failed("a");
    r.wait(60000);
    const left = r.observe(row);
    assert.deepEqual([left.read, left.wait], [[], undefined]);
    if (visited) r.reads.visit("a");
    else r.interrupt();
    assert.deepEqual(r.rest(row), ["a"]);
    r.reads.failed("a", true);
    r.wait(60000);
    assert.deepEqual(r.rest(row), []);
    if (visited) r.reads.visit("a");
    else r.interrupt();
    assert.deepEqual(r.rest(row), ["a"]);
  }
});

test("a console reply of a plain exchange counts and a decision never", () => {
  const e = {
    id: "u",
    subject: "main",
    run: "x",
    role: "Console",
    text: "Reply",
  };
  const notice = { id: "u", subject: "main", source: "x", kind: "unread" };
  const at = (kind: string, change: object = {}, visited = false) =>
    readable(
      {
        exchanges: [
          { id: "x", kind, status: "done", text: "Ask", answer: "Reply" },
        ],
      },
      e,
      { ...notice, ...change },
      visited,
    );
  for (const visited of [false, true]) {
    for (const kind of ["direct", "managed", "clarify"])
      assert.equal(at(kind, {}, visited), true, kind);
    for (const kind of ["ask", "choose", "confirm", "dispatch"])
      assert.equal(at(kind, {}, visited), false, kind);
    for (const kind of ["managed", "clarify"])
      for (const change of [
        { kind: "question", questionId: "x", needs: true },
        { kind: "confirmation", questionId: "x", needs: true },
      ])
        assert.equal(at(kind, change, visited), false, kind);
    // A failure report needs the visit.
    assert.equal(at("failed", { kind: "review" }, visited), visited);
  }
});

test("a report without a turn is read only by a visit", () => {
  const e = {
    id: "n",
    subject: "main",
    role: "Console",
    text: "Cleanup failed",
  };
  const review = { id: "n", subject: "main", source: "s", kind: "review" };
  const state = { exchanges: [], inbox: [review] };
  assert.equal(readable(state, e, review), false);
  assert.equal(readable(state, e, review, true), true);
  for (const change of [
    { kind: "unread" },
    { requiresResolution: true },
    { subject: "s" },
    { id: "other" },
  ])
    assert.equal(readable(state, e, { ...review, ...change }, true), false);
  assert.equal(readable(state, { ...e, subject: "s" }, review, true), false);
  const project = { ...review, subject: "s" };
  assert.equal(readable(state, { ...e, subject: "s" }, project, true), false);
});

test("a failure needs a visit while folded rows and decisions never count", () => {
  const e = { id: "n", subject: "p", run: "r", role: "Aeolus", text: "Failed" };
  const review = { id: "n", subject: "p", source: "r", kind: "review" };
  const state = { exchanges: [], inbox: [review] };
  assert.equal(readable(state, e, review), false);
  assert.equal(readable(state, e, review, true), true);
  for (const visited of [false, true]) {
    for (const change of [
      { needs: true },
      { requiresResolution: true },
      { muted: true },
      { kind: "question", questionId: "q" },
      { kind: "confirmation", questionId: "q" },
      { source: "other" },
      { subject: "other" },
    ])
      assert(!readable(state, e, { ...review, ...change }, visited));
    for (const change of [
      { folded: true },
      { pendingAnswer: true },
      { run: undefined },
    ])
      assert(!readable(state, { ...e, ...change }, review, visited));
  }
  const reads = receipts();
  const targets = () => reads.targets(state, (id: string) => id === "n" && e);
  assert.deepEqual(targets(), []);
  reads.visit("n");
  assert.deepEqual(targets(), ["n"]);
  reads.visit(undefined);
  assert.deepEqual(targets(), []);
  state.inbox[0] = { ...review, kind: "unread" };
  assert.deepEqual(targets(), ["n"]);
});
