import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LINE,
  opening,
  placesKey,
  positions,
  unseen,
  // @ts-expect-error Shared modules run directly without a compilation step.
} from "../client/position.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { messages } from "../client/model.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { transcript } from "../client/transcript.js";

const reply = (id: string, change: object = {}) => ({
  id,
  subject: "p",
  role: "Architect",
  architect: "claude",
  text: "Text of " + id,
  ...change,
});
const ask = (id: string, change: object = {}) => ({
  id,
  subject: "p",
  role: "You",
  text: "Request " + id,
  ...change,
});
function snapshot(entries: object[], change: object = {}): any {
  return {
    mainstage: true,
    profiles: [],
    subjects: [{ id: "p", title: "Parser", cwd: "/work/atlas" }],
    runs: [],
    inbox: [],
    inputs: [],
    exchanges: [],
    entries: entries.map((e, i) => ({ at: 1000 + i, ...e })),
    ...change,
  };
}
const unread = (id: string, change: object = {}) => ({
  id,
  source: "run",
  subject: "p",
  kind: "unread",
  text: "",
  ...change,
});
const left = (change: object = {}): any => ({
  id: "b",
  offset: -120,
  part: 0.25,
  last: "c",
  end: false,
  at: 5,
  ...change,
});
const top = (id: string) => ({ id, offset: 0, part: 0 });
const abc = [ask("a"), reply("b"), reply("c")];

test("the first visit begins at the first unread reply, else at the end", () => {
  const open = (inbox: object[]) => opening(snapshot(abc, { inbox }), "p").at;
  assert.equal(open([]), undefined);
  assert.deepEqual(open([unread("c"), unread("b")]), top("b"));
  // A decision has its own place, and a muted or foreign notice is none.
  for (const change of [
    { needs: true, kind: "question" },
    { muted: true },
    { kind: "review" },
    { subject: "q" },
    { id: "gone" },
  ])
    assert.equal(
      open([unread("b", change)]),
      undefined,
      JSON.stringify(change),
    );
  const { last, line, first } = opening(
    snapshot(abc, { inbox: [unread("b")] }),
    "p",
  );
  assert.deepEqual([last, line, first], ["c", undefined, undefined]);
  assert.deepEqual(opening(snapshot([]), "p"), {
    at: undefined,
    last: undefined,
  });
});

test("without anything new the place stays, and the end stays the end", () => {
  const state = snapshot(abc, { inbox: [unread("c")] });
  const { at, ...rest } = opening(state, "p", left());
  assert.deepEqual(at, { id: "b", offset: -120, part: 0.25 });
  assert.deepEqual(rest, { last: "c", line: undefined, first: undefined });
  assert.equal(opening(state, "p", left({ end: true })).at, undefined);
});

test("new messages open below a line, or wait below the place", () => {
  const state = snapshot([...abc, reply("d"), reply("e")]);
  const end = opening(state, "p", left({ end: true }));
  assert.deepEqual(end, { at: top(LINE), last: "c", line: "d", first: "d" });
  const up = opening(state, "p", left());
  assert.deepEqual(up.at, { id: "b", offset: -120, part: 0.25 });
  assert.deepEqual([up.line, up.first], ["d", "d"]);
  // A request from elsewhere is no news, but the line stands above it.
  const asked = opening(
    snapshot([...abc, ask("d"), reply("e")]),
    "p",
    left({ end: true }),
  );
  assert.deepEqual([asked.line, asked.first], ["d", "e"]);
  const only = opening(snapshot([...abc, ask("d")]), "p", left({ end: true }));
  assert.deepEqual([only.at, only.line], [undefined, undefined]);
});

test("a card that changes is no news", () => {
  const run = {
    id: "r",
    subject: "p",
    architect: "claude",
    attempt: "one",
    status: "running",
    text: "",
  };
  const entries = [ask("a", { run: "r" })];
  const before = left({ id: "a", last: "a", end: true });
  for (const change of [
    {},
    { activity: { current: { at: 1, label: "Reading" } } },
    { status: "waiting_quota" },
    { status: "completed" },
  ]) {
    const state = snapshot(entries, { runs: [{ ...run, ...change }] });
    const { at, line } = opening(state, "p", before);
    assert.deepEqual([at, line], [undefined, undefined]);
  }
  // The preview of a reply is none either. It becomes one once it is posted.
  const preview = {
    attempt: "one",
    text: "Half of it",
    readId: "b",
    truncated: false,
    at: 1,
  };
  const live = snapshot(entries, {
    runs: [{ ...run, interimReply: preview }],
  });
  const reader = { last: "a", seen: new Set() };
  const view = transcript().view(live, "p", undefined, reader);
  assert(view.rows.some((row: any) => row.key === "b"));
  assert.deepEqual([view.news, view.last], [[], "a"]);
  const posted = snapshot([...entries, reply("b", { run: "r" })]);
  assert.deepEqual(transcript().view(posted, "p", undefined, reader).news, [
    { id: "b", row: "b" },
  ]);
});

test("what the console is doing with a message is no news and no place", () => {
  const entries = [
    { ...ask("one"), subject: "main", run: "one", at: 1 },
    { ...ask("two"), subject: "main", run: "two", at: 2 },
  ];
  const state = snapshot(entries, {
    exchanges: [
      { id: "one", text: "one", status: "running" },
      { id: "two", text: "two", status: "queued" },
    ],
    timeline: [
      { exchange: 0, entries: [] },
      { exchange: 1, entries: [] },
    ],
  });
  const before = left({ id: "one", last: "one", end: true });
  const { at, line } = opening(state, "main", before);
  assert.deepEqual([at, line], [undefined, undefined]);
  assert.equal(opening(state, "main").last, "two");
  const reader = { last: "one", seen: new Set() };
  const view = transcript().view(state, "main", undefined, reader);
  assert.equal(view.rows.filter((r: any) => r.kind === "work").length, 2);
  assert.deepEqual([view.news, view.last], [[], "two"]);
});

test("a message that is gone leaves the last one, then a first visit", () => {
  const state = snapshot([...abc, reply("d")], { inbox: [unread("b")] });
  const gone = opening(state, "p", left({ id: "gone" }));
  assert.deepEqual([gone.at, gone.line], [top("c"), "d"]);
  // The end needs no message of its own.
  const end = opening(state, "p", left({ id: "gone", end: true }));
  assert.deepEqual(end.at, top(LINE));
  const both = opening(state, "p", left({ id: "gone", last: "gone" }));
  assert.deepEqual(both, { at: top("b"), last: "d" });
  // Without the last one nobody knows what is new.
  const place = opening(state, "p", left({ last: "gone" }));
  assert.deepEqual(
    [place.at.id, place.last, place.line],
    ["b", "d", undefined],
  );
  const end2 = opening(state, "p", left({ last: "gone", end: true }));
  assert.deepEqual(end2.at, top("b"));
});

test("a late reply of an earlier console turn is new", () => {
  const entries = [
    { ...ask("one"), subject: "main", run: "one", at: 1 },
    { ...ask("two"), subject: "main", run: "two", at: 2 },
    { ...reply("fast"), subject: "main", run: "two", at: 3 },
    { ...reply("slow"), subject: "main", run: "one", at: 4 },
  ];
  const exchange = (id: string) => ({ id, text: id, status: "done" });
  const state = snapshot(entries, {
    exchanges: [exchange("one"), exchange("two")],
    timeline: [
      { exchange: 0, entries: [3] },
      { exchange: 1, entries: [2] },
    ],
  });
  const ids = messages(state, "main").map((e: any) => e.id);
  assert.deepEqual(ids, ["one", "slow", "two", "fast"]);
  const { last, line, first } = opening(
    state,
    "main",
    left({ id: "one", last: "fast", end: true }),
  );
  assert.deepEqual([last, line, first], ["fast", "slow", "slow"]);
  // It is the last one that a reader at the end has seen.
  const rows = messages(state, "main");
  assert.equal(unseen(rows, { last: "slow", seen: new Set() }).last, "slow");
  assert.equal(unseen(rows, { last: "slow", seen: new Set() }).news.size, 0);
});

test("what was not seen stays new for the next visit", () => {
  const rows = messages(
    snapshot([...abc, reply("d"), reply("e"), reply("f")]),
    "p",
  );
  const look = (...seen: string[]) => {
    const { news, last } = unseen(rows, { last: "c", seen: new Set(seen) });
    return [[...news], last];
  };
  assert.deepEqual(look(), [["d", "e", "f"], "c"]);
  assert.deepEqual(look("d"), [["e", "f"], "d"]);
  // Whoever jumped over a message finds it again.
  assert.deepEqual(look("e"), [["d", "f"], "c"]);
  assert.deepEqual(look("d", "e", "f"), [[], "f"]);
  // A conversation that was empty has only new messages.
  const empty = unseen(rows, { seen: new Set() });
  assert.deepEqual(
    [[...empty.news], empty.last],
    [["b", "c", "d", "e", "f"], "a"],
  );
});

test("the page reaches back to the place and to the first new message", () => {
  const state = snapshot(Array.from({ length: 300 }, (_, i) => reply("e" + i)));
  const pages = transcript();
  assert.equal(pages.reach(state, "p", "gone"), undefined);
  assert.equal(pages.reach(state, "p", "e100"), "e100");
  const reader = { last: "e199", line: "e200", seen: new Set(["e200"]) };
  const { rows, news, last } = pages.view(state, "p", undefined, reader);
  const keys = rows.map((row: any) => row.key);
  // A page above the place, which can begin below something else.
  assert.equal(keys[0], "e64");
  assert.deepEqual(keys.slice(135, 138), ["e199", LINE, "e200"]);
  assert.equal(rows[136].text, "New since your last visit");
  assert.deepEqual([news.length, news[0]], [99, { id: "e201", row: "e201" }]);
  assert.equal(last, "e200");
});

test("a folded turn is new as a whole and unfolds only for its reader", () => {
  const entries = [ask("a"), reply("b"), ask("c"), reply("d"), reply("e")];
  const state = snapshot(entries, {
    timeline: [
      { target: 0, entries: [0, 1] },
      { target: 2, entries: [2, 3, 4] },
    ],
  });
  const pages = transcript();
  const reader = { last: "c", line: "d", seen: new Set() };
  assert.equal(pages.reach(state, "main", "d", true), "c");
  const folded = pages.view(state, "main", undefined, reader);
  assert.deepEqual(
    folded.rows.map((row: any) => row.key),
    ["a", "b", LINE, "c", "e"],
  );
  assert.deepEqual(folded.news, [
    { id: "d", row: "c" },
    { id: "e", row: "c" },
  ]);
  // Its request is there in either form.
  assert.equal(pages.reach(state, "main", "c"), "c");
  assert.equal(pages.view(state, "main").rows.length, 4);
  // The reader left inside a reply, so its turn was unfolded.
  assert.equal(pages.reach(state, "main", "d"), "d");
  const open = pages.view(state, "main", undefined, reader);
  assert.deepEqual(
    open.rows.map((row: any) => row.key),
    ["a", "b", "c", LINE, "d", "e"],
  );
  assert.deepEqual(open.news[1], { id: "e", row: "e" });
});

function memory() {
  const values = new Map<string, string>();
  return {
    values,
    writes: 0,
    get: (key: string) => values.get(key) ?? null,
    set(key: string, value: string) {
      this.writes++;
      values.set(key, value);
    },
  };
}

test("positions survive in one value, the newest hundred of them", () => {
  const store = memory();
  let now = 0;
  const places = positions(store, () => ++now);
  const ids = Array.from({ length: 120 }, (_, i) => "p" + i);
  const place = { id: "b", offset: 3.5, part: 0, last: "c", end: false };
  for (const id of ids) places.set(id, place);
  assert.deepEqual([...store.values.keys()], [placesKey]);
  const again = positions(store, () => ++now);
  assert.equal(again.get("p19"), undefined);
  assert.deepEqual(again.get("p20"), { ...place, at: 21 });
  // A visit makes it one of the newest.
  again.set("p20", place);
  again.set("main", place);
  assert.equal(again.get("p21"), undefined);
  assert(again.get("p20") && again.get("p22") && again.get("main"));
  assert.equal(
    Object.keys(JSON.parse(store.values.get(placesKey)!)).length,
    100,
  );
});

test("a damaged, foreign or endless value is no position", () => {
  const good = { id: "b", offset: 0, part: 0, last: "c", end: true, at: 1 };
  const read = (text: string) => {
    const store = memory();
    store.values.set(placesKey, text);
    return positions(store, () => 2);
  };
  for (const text of ["", "{", "null", "[]", "7", '"text"', "[1]"])
    assert.equal(read(text).get("p"), undefined, text);
  for (const [name, value] of Object.entries({
    id: ["", 5, null, "x".repeat(401)],
    last: [undefined, {}],
    offset: ["0", null, 1e9],
    part: [-0.1, 1.1, "1"],
    end: [1, undefined],
    at: [-1, null, "now"],
  }))
    for (const wrong of value) {
      const text = JSON.stringify({
        p: { ...good, [name]: wrong },
        main: good,
      });
      assert.equal(read(text).get("p"), undefined, name + " " + wrong);
      assert.deepEqual(read(text).get("main"), good);
    }
  const long = JSON.stringify({ p: good, note: "x".repeat(200_000) });
  assert.equal(read(long).get("p"), undefined);
  // It is replaced by the next one.
  const store = memory();
  store.values.set(placesKey, "{");
  const places = positions(store, () => 2);
  const { at, ...place } = good;
  places.set("p", place);
  assert.deepEqual(places.get("p"), { ...place, at: 2 });
  assert.equal(at, 1);
});

test("a store that fails costs the position and nothing else", () => {
  const places = positions(
    {
      get() {
        throw Error("Storage is off");
      },
      set() {
        throw Error("Storage is full");
      },
    },
    () => 1,
  );
  assert.equal(places.get("p"), undefined);
  places.set("p", left());
});
