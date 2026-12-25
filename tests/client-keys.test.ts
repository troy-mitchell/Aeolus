import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// @ts-expect-error Shared modules run directly without a compilation step.
import * as web from "../client/keys.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { language, translations } from "../client/text.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { transcript } from "../client/transcript.js";

translations(JSON.parse(readFileSync("ui/zh-CN.json", "utf8")));
after(() => language("en"));

type Row = { name: string; key: string; label: string };
const listed = (single: boolean): Row[] =>
  web.shortcuts(single).flatMap(({ rows }: { rows: Row[] }) => rows);
/** What a press asks for outside of a field, with the single keys on. */
const asked = (key: string, change: object = {}, now: object = {}) =>
  web.asked({ key, ...change }, { typing: false, single: true, ...now });
const field = { typing: true };

test("every key in the list does what the list says", () => {
  const all = listed(true);
  assert.equal(all.length, 14);
  for (const { name, key } of all) {
    const ctrlKey = key.startsWith("Ctrl+");
    const letter = key.replace("Ctrl+", "");
    const press = letter.length === 1 ? letter.toLowerCase() : letter;
    const typing = ["leave", "queue", "interrupt", "answer"].includes(name);
    assert.equal(asked(press, { ctrlKey }, { typing }), name, key);
  }
  // Two actions never share a key.
  assert.equal(new Set(all.map(({ key }) => key)).size, all.length);
});

test("without the single keys only those with Ctrl are left", () => {
  assert.deepEqual(
    listed(false).map(({ name }) => name),
    ["search", "queue", "interrupt", "answer"],
  );
  for (const { name, key } of listed(true)) {
    const ctrl = key.startsWith("Ctrl+");
    assert.equal(web.shortcut(name, true), key);
    assert.equal(web.shortcut(name, false), ctrl ? key : undefined);
    if (ctrl) continue;
    for (const typing of [false, true])
      assert.equal(asked(key, {}, { typing, single: false }), undefined, key);
  }
  const press = { ctrlKey: true };
  assert.equal(asked("k", press, { single: false }), "search");
  assert.equal(asked("Enter", press, { ...field, single: false }), "answer");
});

test("a field keeps every key but Escape and those with Ctrl", () => {
  for (const key of [..."jkzinue?", "Enter", "Tab", "ArrowUp", " "])
    assert.equal(asked(key, {}, field), undefined, key);
  assert.equal(asked("Escape", {}, field), "leave");
  // Outside of a field Escape goes back, which is not decided here.
  assert.equal(asked("Escape"), undefined);
  for (const key of ["Enter", "e", "x"])
    assert.equal(asked(key, { ctrlKey: true }), undefined, key);
});

test("a modifier makes another key of it", () => {
  for (const key of [..."jkzinue", "Enter"]) {
    for (const held of ["altKey", "metaKey", "ctrlKey", "shiftKey"])
      if (key !== "k" || held === "altKey" || held === "shiftKey")
        assert.equal(asked(key, { [held]: true }), undefined, held + key);
    // Shift writes a capital, and Caps Lock does so without Shift.
    assert.equal(asked(key.toUpperCase(), { shiftKey: true }), undefined);
  }
  assert.equal(asked("J"), "next");
  assert.equal(asked("K"), "previous");
  // The question mark needs Shift on most layouts and none on others.
  assert.equal(asked("?"), "keys");
  assert.equal(asked("?", { shiftKey: true }), "keys");
  assert.equal(asked("?", { ctrlKey: true }), undefined);
  // AltGr counts as Ctrl and Alt on Windows.
  assert.equal(asked("e", { ctrlKey: true, altKey: true }, field), undefined);
  // Command searches, sends and leaves the rest to the browser.
  const command = { metaKey: true };
  assert.equal(asked("k", command), "search");
  assert.equal(asked("k", command, field), "search");
  assert.equal(asked("Enter", command, field), "answer");
  for (const key of ["e", "x"])
    assert.equal(asked(key, command, field), undefined, "Command+" + key);
});

test("a list with the focus has the arrow keys and Escape as well", () => {
  const listed = { listed: true };
  for (const [key, name] of [
    ["ArrowDown", "next"],
    ["ArrowUp", "previous"],
  ]) {
    // The switch is for keys that write something.
    for (const single of [true, false])
      assert.equal(asked(key, {}, { ...listed, single }), name);
    for (const held of ["shiftKey", "altKey", "ctrlKey", "metaKey"])
      assert.equal(asked(key, { [held]: true }, listed), undefined, held);
    assert.equal(asked(key, { isComposing: true }, listed), undefined);
    // Anywhere else they scroll or move the cursor.
    assert.equal(asked(key), undefined);
    assert.equal(asked(key, {}, field), undefined);
  }
  assert.equal(asked("j", {}, listed), "next");
  assert.equal(asked("j", {}, { ...listed, single: false }), undefined);
  assert.equal(asked("Escape", {}, listed), "leave");
  assert.equal(asked("Escape", {}, { ...listed, single: false }), undefined);
  for (const key of ["ArrowLeft", "ArrowRight", "Home", " "])
    assert.equal(asked(key, {}, listed), undefined, key);
});

test("the list of projects ends at both ends", () => {
  const rows = ["main", "inbox", "a", "settings"].map((id) => ({ id }));
  const beside = (id?: string) => [
    web.neighbor(rows, id, false),
    web.neighbor(rows, id, true),
  ];
  assert.deepEqual(beside("main"), [undefined, "inbox"]);
  assert.deepEqual(beside("inbox"), ["main", "a"]);
  assert.deepEqual(beside("settings"), ["a", undefined]);
  // Without a row that has the focus there is none beside it.
  assert.deepEqual(beside("gone"), [undefined, undefined]);
  assert.deepEqual(beside(), [undefined, undefined]);
});

test("the focus stays with a project whose row is gone, else close to it", () => {
  const all = (...ids: string[]) =>
    ids.map((id) => {
      const [project] = /[a-d]$/.exec(id) ?? [];
      return { id, project };
    });
  const before = all("main", "inbox", "run a", "run b", "c", "settings");
  const heirs = (id: string, ...now: string[]) =>
    web.heirs(before, all(...now), id);
  // A task ends and its answer waits in the inbox, which is further up.
  assert.equal(
    heirs("run a", "main", "inbox", "answer a", "run b", "c", "settings")[0],
    "answer a",
  );
  // Without the project it is the next row, then the one before it.
  assert.deepEqual(heirs("run b", "main", "inbox", "run a", "c", "settings"), [
    "c",
    "settings",
    "run a",
    "inbox",
    "main",
  ]);
  assert.deepEqual(heirs("c", "main", "inbox"), ["inbox", "main"]);
  // Rows without a project have nothing in common.
  assert.deepEqual(heirs("settings", "main", "c"), ["c", "main"]);
  // A button that was no row has no heir here.
  assert.deepEqual(heirs("other", "main"), []);
});

test("an input method and a layout without Latin letters give no key", () => {
  for (const { key } of listed(true)) {
    const ctrlKey = key.startsWith("Ctrl+");
    const press = key.replace("Ctrl+", "");
    for (const typing of [false, true]) {
      for (const change of [{ isComposing: true }, { keyCode: 229 }])
        assert.equal(
          asked(press, { ctrlKey, ...change }, { typing }),
          undefined,
        );
    }
  }
  assert.equal(asked("Process", { keyCode: 229 }), undefined);
  // The same places on a Russian layout, then full-width letters.
  for (const key of "олящтгуｊｋ？") assert.equal(asked(key), undefined, key);
  assert.equal(asked("л", { ctrlKey: true }), undefined);
  // What is no letter works on every layout.
  assert.equal(asked("Enter"), "open");
  assert.equal(asked("?", { shiftKey: true }), "keys");
});

/** A console with turns whose rows are `folded` or not. */
function state(change: object = {}): any {
  return {
    mainstage: true,
    features: { send: ["queue", "interrupt"] },
    profiles: [],
    subjects: [{ id: "p", title: "Parser", cwd: "/work/atlas/" }],
    runs: [],
    inbox: [],
    inputs: [],
    exchanges: [],
    entries: [],
    ...change,
  };
}
const said = (id: string, change: object = {}) => ({
  id,
  subject: "p",
  run: "r-" + id.split("-")[1],
  role: id.startsWith("ask") ? "You" : "Architect",
  ...(!id.startsWith("ask") && { architect: "claude" }),
  text: `Text of ${id}`,
  at: 60000,
  ...change,
});
const running = (id: string) => ({
  id,
  subject: "p",
  architect: "claude",
  attempt: "attempt-" + id,
  status: "running",
  started: 1000,
  text: "Working",
});
type Stop = { key: string; at: number; lines: number };

/**
 * The console with a turn of a project, another one at work, which are both
 * folded, and a question of its own, which is not.
 */
function console(): any {
  return state({
    entries: [
      said("ask-1"),
      said("reply-1"),
      said("ask-2"),
      said("ask-3", { subject: "main" }),
    ],
    exchanges: [
      { id: "r-3", status: "done", kind: "status", text: "Q", answer: "A" },
    ],
    runs: [running("r-2")],
    timeline: [
      { target: 0, entries: [0, 1] },
      { target: 2, entries: [2], run: 0 },
      { exchange: 0, entries: [] },
    ],
  });
}
/** Its rows, and another view of them after a turn was folded or unfolded. */
function drawn(all: any) {
  const view = transcript();
  const it = {
    rows: view.view(all, "main").rows as any[],
    at: (key: string) => it.rows.findIndex((row) => row.key === key),
    toggle(...keys: string[]) {
      for (const key of keys) view.toggle(it.rows[it.at(key)].entry.turn);
      it.rows = view.view(all, "main").rows;
    },
  };
  return it;
}

test("a folded turn is one stop with two lines", () => {
  const it = drawn(console());
  assert.deepEqual(
    it.rows.map(({ kind, key }) => [kind, key]),
    [
      ["message", "ask-1"],
      ["folded", "reply-1"],
      ["message", "ask-2"],
      ["folded", "progress:r-2"],
      ["message", "ask-3"],
      ["message", "answer:r-3"],
    ],
  );
  assert.deepEqual(web.stops(it.rows), [
    { key: "ask-1", at: 0, lines: 2 },
    { key: "ask-2", at: 2, lines: 2 },
    { key: "ask-3", at: 4, lines: 1 },
    { key: "answer:r-3", at: 5, lines: 1 },
  ]);
  assert.equal(web.head(it.rows, it.at("progress:r-2")).key, "ask-2");
  // Unfolded, each message and the card of the work are stops of their own.
  it.toggle("ask-1", "ask-2", "ask-3");
  const stops = web.stops(it.rows);
  assert.deepEqual(
    stops.map(({ key }: Stop) => key),
    ["ask-1", "reply-1", "ask-2", "progress:r-2", "ask-3"],
  );
  assert.equal(stops.at(-1).lines, 2);
  // Every row of a turn leads to its first one.
  for (const [key, first] of [
    ["ask-1", "ask-1"],
    ["reply-1", "ask-1"],
    ["progress:r-2", "ask-2"],
    ["answer:r-3", "ask-3"],
  ])
    assert.equal(web.head(it.rows, it.at(key)).key, first);
});

test("the preview of a reply belongs to the turn at work", () => {
  const all = console();
  all.runs[0].interimReply = {
    readId: "preview",
    attempt: "attempt-r-2",
    text: "Half of it is done.",
    truncated: false,
    at: 2000,
  };
  const it = drawn(all);
  it.toggle("ask-2");
  const at = it.at("preview");
  assert(at > it.at("ask-2") && at < it.at("progress:r-2"));
  assert.equal(web.around(web.stops(it.rows), at).key, "preview");
  assert.equal(web.head(it.rows, at).key, "ask-2");
});

test("what only says something about a turn is no stop", () => {
  // Rows as the transcript draws them, each with what the rule reads.
  const card = { kind: "progress", key: "card", within: "t" };
  const rows = [
    { kind: "previous", key: "interrupted", within: "t" },
    { kind: "message", key: "ask", entry: { turn: "t" } },
    { kind: "work", key: "work", within: "t" },
    card,
    { ...card, key: "over", outcome: {} },
    { kind: "news", key: "news" },
    { kind: "message", key: "reply", entry: { turn: "t2" } },
    // Without its request a folded turn has one line.
    { kind: "folded", key: "alone", turn: { key: "t3" } },
  ];
  assert.deepEqual(web.stops(rows), [
    { key: "ask", at: 1, lines: 1 },
    { key: "card", at: 3, lines: 1 },
    { key: "reply", at: 6, lines: 1 },
    { key: "alone", at: 7, lines: 1 },
  ]);
  assert.deepEqual(web.stops([]), []);
  // The line above new messages belongs to the turn below it, and nothing
  // folds where the first row is no message.
  assert.equal(web.head(rows, 5).key, "reply");
  assert.equal(web.head(rows, 7).key, "alone");
  assert.equal(web.head(rows, 3), undefined);
  assert.equal(web.head(rows, -1), undefined);
  assert.equal(
    web.head([{ kind: "message", key: "a", entry: {} }], 0),
    undefined,
  );
});

test("a step counts from the focus, else from the upper edge", () => {
  const all: Stop[] = [
    { key: "a", at: 0, lines: 1 },
    { key: "b", at: 1, lines: 2 },
    { key: "c", at: 4, lines: 1 },
  ];
  const to = (from: object, forward: boolean) =>
    web.beside(all, from, forward)?.key;
  // From the focus it is the one beside it, wherever the screen is.
  assert.deepEqual(
    [0, 1, 2, 4].map((at) => [to({ at }, false), to({ at }, true)]),
    [
      [undefined, "b"],
      ["a", "c"],
      ["a", "c"],
      ["b", undefined],
    ],
  );
  // The edge can cut a row, stand at its beginning or have it below.
  for (const [offset, back, on] of [
    [-300, "b", "c"],
    [-2, "b", "c"],
    [-0.6, "a", "b"],
    [0, "a", "b"],
    [40, "a", "b"],
  ])
    assert.deepEqual(
      [to({ at: 1, offset }, false), to({ at: 1, offset }, true)],
      [back, on],
      String(offset),
    );
  // A row that is no stop lies between two.
  assert.equal(to({ at: 3, offset: -5 }, true), "c");
  assert.equal(to({ at: 3, offset: -5 }, false), "b");
  // Who sees the end has passed all of them.
  assert.equal(to({ at: 1, offset: -5, end: true }, false), "c");
  assert.equal(web.beside([], { at: -1, offset: 0 }, true), undefined);
  assert.equal(web.around(all, 2)?.key, "b");
  assert.equal(web.around(all, 3), undefined);
});

test("Enter opens what a press opens", () => {
  const it = drawn(console());
  const opens = (key: string) => web.opens("main", it.rows, it.at(key));
  // A folded turn opens its project, at the reply if it has one.
  assert.deepEqual(opens("ask-1"), { place: { id: "p", entry: "reply-1" } });
  assert.deepEqual(opens("reply-1"), opens("ask-1"));
  assert.deepEqual(opens("ask-2"), { place: { id: "p", entry: undefined } });
  // The console's own question leads nowhere, and folded it unfolds.
  assert.equal(opens("ask-3"), undefined);
  assert.equal(opens("answer:r-3"), undefined);
  it.toggle("ask-1", "ask-2", "ask-3");
  assert.equal(opens("ask-3").unfold.key, "ask-3");
  assert.deepEqual(opens("ask-1"), { place: { id: "p", entry: "ask-1" } });
  assert.deepEqual(opens("reply-1"), { place: { id: "p", entry: "reply-1" } });
  assert.deepEqual(opens("progress:r-2"), {
    turn: { run: "r-2", attempt: "attempt-r-2" },
  });
  // In the project itself the message is where it belongs.
  const { rows } = transcript().view(console(), "p");
  assert.deepEqual(
    rows.map((row: any, at: number) => [row.key, web.opens("p", rows, at)]),
    [
      ["ask-1", undefined],
      ["reply-1", undefined],
      ["ask-2", undefined],
      ["progress:r-2", { turn: { run: "r-2", attempt: "attempt-r-2" } }],
    ],
  );
});

test("a stop is named without the text that follows it", () => {
  const all = console();
  const it = drawn(all);
  const name = (key: string) => web.named(all, it.rows[it.at(key)]);
  // The two lines of a folded turn are all there is of it.
  assert.match(name("ask-1"), /^You.*\. Text of ask-1$/);
  assert.match(name("reply-1"), /Claude.*Text of reply-1/);
  it.toggle("ask-1", "ask-2");
  assert.match(name("ask-1"), /^You/);
  assert.match(name("reply-1"), /^Claude/);
  for (const key of ["ask-1", "reply-1"])
    assert(!name(key).includes("Text of"), name(key));
  assert.match(name("progress:r-2"), /Claude.*Running/);
  assert.equal(name("gone"), "");
});

test("the guide lists the same keys in both languages of the client", () => {
  const guide = readFileSync("docs/guide/web.md", "utf8")
    .split("## Keyboard shortcuts\n")[1]
    .split("\n## ")[0];
  const rows = [...guide.matchAll(/^\| `([^`]+)` +\| (.+?) +\|$/gm)].map(
    ([, key, label]) => ({ key, label }),
  );
  assert.deepEqual(
    rows,
    listed(true).map(({ key, label }) => ({ key, label })),
  );
  language("zh-CN");
  try {
    for (const { label } of listed(true))
      assert.match(label, /\p{Script=Han}/u);
  } finally {
    language("en");
  }
});
