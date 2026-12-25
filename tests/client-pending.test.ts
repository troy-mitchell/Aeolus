import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Shared modules run directly without a compilation step.
import { attention } from "../client/model.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { lasting, opening } from "../client/position.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { transcript } from "../client/transcript.js";

const parser = { id: "p", title: "Parser", cwd: "/work/p", adapter: "claude" };
const running = {
  id: "r",
  subject: "p",
  attempt: "a",
  status: "running",
  text: "Start",
};
const you = (id: string, more: object = {}) => ({
  id,
  subject: "p",
  role: "You",
  text: id,
  at: 1,
  run: "r",
  ...more,
});
function snapshot(change: object = {}): any {
  return {
    mainstage: true,
    features: { send: ["queue", "interrupt"] },
    profiles: [],
    subjects: [parser],
    runs: [],
    inbox: [],
    inputs: [],
    exchanges: [],
    entries: [],
    timeline: [],
    ...change,
  };
}
const message = (id: string, change: any = {}) => ({
  id,
  path: "subjects/p/send",
  at: 5,
  status: "sending",
  ...change,
  body: { text: "text " + id, ...change.body },
});
const sent = (...messages: object[]) => ({ messages, arrived: [] as object[] });
const came = (id: string, entry: string) => ({
  messages: [],
  arrived: [{ id, entry }],
});
const view = (state: any, sent?: object, id = "p", reader?: object) =>
  transcript().view(state, id, undefined, reader, sent);
/** What a row is and how far it got. */
const say = (rows: any[]) =>
  rows.map((row) =>
    row.kind === "message"
      ? [row.key, row.receipt]
      : row.kind === "work"
        ? [row.key, row.status]
        : [row.key],
  );
const inputs = (...all: [string, string][]) =>
  all.map(([id, status]) => ({ id, status }));

test("a message that starts a turn stands with a block of its card's height", () => {
  // In the console, below what it is doing already.
  const asked = {
    entries: [you("e", { subject: "main", run: "x" })],
    exchanges: [{ id: "x", text: "e", status: "running" }],
    timeline: [{ exchange: 0, entries: [] }],
  };
  const { rows } = view(snapshot(asked), sent(message("m")), "main");
  assert.deepEqual(say(rows), [
    ["e", undefined],
    ["work:x", "running"],
    ["pending:m", undefined],
    ["work:m", "sending"],
  ]);
  const [, , own, work] = rows;
  assert.deepEqual([own.mine, own.text, own.name], [true, "text m", "You"]);
  // As the daemon's own row, with the mark that folds it and the room above.
  assert.deepEqual([own.turn.label, own.unplaced], ["Fold turn", true]);
  assert.ok(own.still && work.still);
  assert.deepEqual([work.agent, work.at], [undefined, undefined]);

  // In a project without a turn. The block names who gets it.
  const idle = view(snapshot(), sent(message("m"), message("n"))).rows;
  assert.deepEqual(say(idle), [
    ["pending:m", undefined],
    ["pending:n", "Sending…"],
    ["work:m", "sending"],
  ]);
  assert.equal(idle[2].agent, "Claude");
});

test("a message to a running turn stands where its entry will be", () => {
  const card = "progress:r";
  const held = you("h", { inputId: "h" });
  const state = snapshot({
    runs: [running],
    entries: [you("e"), held],
    inputs: inputs(["h", "held"]),
  });
  const place = (change: object) =>
    say(view(state, sent(message("m", change))).rows);
  const waiting = ["h", "Waiting for this turn to finish"];
  const own = ["pending:m", "Sending…"];
  assert.deepEqual(place({}), [["e", undefined], own, [card], waiting]);
  assert.deepEqual(place({ body: { mode: "interrupt" } }), [
    ["e", undefined],
    own,
    [card],
    waiting,
  ]);
  assert.deepEqual(place({ body: { mode: "queue" } }), [
    ["e", undefined],
    [card],
    waiting,
    own,
  ]);
  // The turn ends for these two, so they go first.
  for (const mode of ["stopAndSend", "endAndSend"])
    assert.deepEqual(place({ body: { mode } }), [
      ["e", undefined],
      [card],
      own,
      waiting,
    ]);
  // Below the last correction, and a held one while a review is open.
  const later = (change: object) =>
    say(
      view(
        { ...state, runs: [{ ...running, ...change }], entries: [you("e")] },
        sent(message("m")),
      ).rows,
    ).map(([key]) => key);
  assert.deepEqual(later({ queueAfterReview: true }), ["e", card, "pending:m"]);
  // No button here ends the turn for a message that the daemon does not have.
  const closed = { ...running, inputClosed: true, canEndAndSend: true };
  const last = view(
    { ...state, runs: [closed], entries: [you("e")], inputs: [] },
    sent(message("m", { body: { mode: "queue" } })),
  ).rows.at(-1);
  assert.deepEqual([last.key, last.actions], ["pending:m", []]);
});

test("a message without a line of its own later takes no room for one", () => {
  const state = snapshot({ runs: [running], entries: [you("e")] });
  const own = (change: object, more: object = {}) =>
    view({ ...state, ...more }, sent(message("m", change))).rows.find(
      (row: any) => row.key === "pending:m",
    );
  assert.equal(own({}).plain, undefined);
  assert.equal(own({ body: { mode: "redirect" } }).plain, true);
  const inbox = [
    { id: "n", source: "inspection:a", subject: "p", questionId: "q" },
  ];
  const path = "inbox/n/answer";
  assert.equal(own({ path }, { inbox }).plain, true);
  // The buttons need the room.
  assert.equal(
    own({ path, status: "unconfirmed" }, { inbox }).plain,
    undefined,
  );
});

test("an answer stands below its question, which asks no more", () => {
  const state = snapshot({
    runs: [{ ...running, status: "waiting" }],
    entries: [
      you("e"),
      you("n", { role: "Architect", text: "Which one?" }),
      you("later"),
    ],
    inbox: [
      {
        id: "n",
        source: "r",
        subject: "p",
        kind: "question",
        questionId: "q",
        needs: true,
        text: "Which one?",
      },
    ],
  });
  const before = view(state).rows;
  assert.equal(before[1].actions[0].key, "answer");
  const answer = message("m", { path: "inbox/n/answer" });
  const { rows } = view(state, sent(answer));
  assert.deepEqual(
    rows.map((row: any) => row.key),
    ["e", "n", "pending:m", "later", "progress:r"],
  );
  assert.deepEqual(rows[1].actions, []);
  // Everywhere else it is still open.
  assert.equal(attention(state)[0].length, 1);

  // Another kind of question only holds the message back.
  const wait = {
    ...state,
    inbox: [{ ...state.inbox[0], source: "architect-wait:a" }],
  };
  assert.equal(view(wait, sent(answer)).rows.at(-1).key, "pending:m");
});

test("an unconfirmed message offers both ways, and what waits says why", () => {
  const stuck = message("m", { status: "unconfirmed" });
  const actions = (row: any) =>
    row.actions.map(({ key, label, pending }: any) => [key, label, pending]);
  const queued = message("n", { status: "behind" });
  for (const [state, id] of [
    [snapshot(), "main"],
    [snapshot(), "p"],
    [snapshot({ runs: [running], entries: [you("e")] }), "p"],
  ] as const) {
    const { rows } = view(state, sent(stuck, queued), id);
    const own = rows.filter((row: any) => row.key?.startsWith("pending:"));
    assert.deepEqual(
      own.map((row: any) => row.key),
      ["pending:m", "pending:n"],
    );
    assert.equal(own[0].receipt, "Not confirmed");
    assert.deepEqual(actions(own[0]), [
      ["again", "Send again", "m"],
      ["edit", "Edit", "m"],
    ]);
    assert.deepEqual(actions(own[1]), [["edit", "Edit", "n"]]);
    // Nobody knows whether the first one has started anything.
    assert.equal(
      rows.some((row: any) => row.key === "work:m"),
      false,
    );
    const block = rows.find((row: any) => row.key === "work:n");
    if (id === "main") assert.equal(block.status, "behind");
    else assert.equal(own[1].receipt, "Waiting for the message above");
  }
  // This one has never left, and says so.
  const [, waits] = view(
    snapshot({
      runs: [{ ...running, status: "queued", blockedBy: ["q"] }],
      entries: [you("e")],
    }),
    sent(message("m", { status: "waiting" })),
  ).rows;
  const said = "Not sent yet. It leaves this device when the task begins.";
  assert.deepEqual([waits.key, waits.receipt], ["pending:m", said]);
  assert.ok(waits.label.endsWith(said));
  assert.deepEqual(actions(waits), [["edit", "Edit", "m"]]);
  // A held one stands below everything else.
  const { rows } = view(
    snapshot({ runs: [running], entries: [you("e")] }),
    sent({ ...stuck, body: { text: "m", mode: "queue" } }, queued),
  );
  assert.deepEqual(say(rows), [
    ["e", undefined],
    ["pending:n", "Waiting for the message below"],
    ["progress:r"],
    ["pending:m", "Not confirmed"],
  ]);
});

test("the daemon's entry takes the place of the message and of its block", () => {
  const console = snapshot({
    entries: [you("e", { subject: "main", run: "x" })],
    exchanges: [{ id: "x", text: "e", status: "queued" }],
    timeline: [{ exchange: 0, entries: [] }],
  });
  const pairs = (state: any, id = "p") =>
    view(state, came("m", "e"), id).rows.map((row: any) => [
      row.key,
      row.stands,
      row.still,
    ]);
  assert.deepEqual(pairs(console, "main"), [
    ["e", "pending:m", undefined],
    ["work:x", "work:m", undefined],
  ]);
  // It was passed on before anyone saw it.
  const passed = {
    ...console,
    runs: [{ ...running, id: "r" }],
    exchanges: [
      {
        id: "x",
        text: "e",
        status: "done",
        kind: "dispatch",
        run: "r",
        subject: "p",
      },
    ],
    timeline: [{ exchange: 0, run: 0, entries: [] }],
  };
  assert.deepEqual(pairs(passed, "main"), [
    ["e", "pending:m", undefined],
    ["progress:r", "work:m", undefined],
  ]);
  const run = { ...running, status: "queued", attempt: undefined };
  assert.deepEqual(pairs(snapshot({ runs: [run], entries: [you("e")] })), [
    ["e", "pending:m", undefined],
    ["progress:r", "work:m", undefined],
  ]);
  // The card stands below the next message, and is still that of the first.
  const two = snapshot({
    runs: [run],
    entries: [you("e"), you("f", { inputId: "i" })],
    inputs: inputs(["i", "sending"]),
  });
  assert.deepEqual(pairs(two), [
    ["e", "pending:m", undefined],
    ["f", undefined, undefined],
    ["progress:r", "work:m", undefined],
  ]);
  const both = {
    messages: [],
    arrived: [...came("m", "e").arrived, ...came("n", "f").arrived],
  };
  assert.deepEqual(
    view(two, both).rows.map((row: any) => row.stands),
    ["pending:m", "pending:n", "work:m"],
  );
  // In the console each has its own block.
  const next = {
    ...console,
    entries: [...console.entries, you("f", { subject: "main", run: "y" })],
    exchanges: [...console.exchanges, { id: "y", text: "f", status: "queued" }],
    timeline: [...console.timeline, { exchange: 1, entries: [] }],
  };
  assert.deepEqual(
    view(next, both, "main").rows.map((row: any) => row.stands),
    ["pending:m", "work:m", "pending:n", "work:n"],
  );
  // The entry can be gone already.
  assert.deepEqual(pairs(snapshot()), []);
});

test("a turn that was folded on the way stays folded", () => {
  const pages = transcript();
  const none = snapshot();
  const read = (state: any, sent: object) =>
    pages.view(state, "main", undefined, undefined, sent).rows;
  const before = read(none, sent(message("m")));
  pages.toggle(before[0].entry.turn);
  const folded = read(none, sent(message("m")));
  assert.deepEqual(say(folded), [["pending:m", "Sending…"]]);
  assert.equal(folded[0].folded, true);
  const state = snapshot({
    entries: [you("e", { subject: "main", run: "x" })],
    exchanges: [{ id: "x", text: "e", status: "queued" }],
    timeline: [{ exchange: 0, entries: [] }],
  });
  for (let i = 0; i < 2; i++) {
    const [row] = read(state, came("m", "e"));
    assert.deepEqual([row.key, row.folded], ["e", true]);
  }
});

test("a message on its way is no news, no place and no unread reply", () => {
  const state = snapshot({ runs: [running], entries: [you("e")] });
  const reader = { last: "e", seen: new Set() };
  const { rows, news, last } = view(state, sent(message("m")), "p", reader);
  assert.deepEqual([news, last], [[], "e"]);
  const row = rows.find((row: any) => row.key === "pending:m");
  assert.equal(lasting(row.entry), false);
  assert.equal(row.unread, undefined);
  // Where the conversation opens again and what counts knows nothing of it.
  assert.equal(opening(state, "p").last, "e");
  assert.deepEqual(
    attention(state).map((all: any[]) => all.length),
    [0, 0, 1],
  );
  // The first message of a conversation ends its greeting.
  assert.ok(view(snapshot()).empty);
  assert.equal(view(snapshot(), sent(message("m"))).empty, undefined);
});
