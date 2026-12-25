import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Shared modules run directly without a compilation step.
import { commands } from "../client/commands.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { area, erase, mirrored } from "../client/kept.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { placesKey, positions } from "../client/position.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { stored } from "../client/stored.js";

/** What a browser stores, with its keys as properties like the real one. */
class Stored {
  [key: string]: any;
  getItem(key: string) {
    return Object.hasOwn(this, key) ? this[key] : null;
  }
  setItem(key: string, value: string) {
    this[key] = value;
  }
  removeItem(key: string) {
    delete this[key];
  }
}
const key = "aeolus.draft.main";
const place = { id: "a", offset: 0, part: 0, last: "a", end: false };

/** Tabs of one browser. Each has storage of its own beside the shared one. */
function browser(keeps = true) {
  const shared = new Stored();
  return {
    shared,
    tab(own = new Stored()) {
      const drafts = mirrored(
        area(() => own),
        area(() => shared),
        () => keeps,
        [placesKey],
      );
      return { own, ...drafts };
    },
  };
}

test("a browser that refuses to store costs no value before the page ends", () => {
  const blocked = area(() => {
    throw Error("The operation is insecure");
  });
  assert.equal(blocked.get(key), null);
  assert.deepEqual(blocked.keys(), []);
  blocked.set(key, "Kept by the page");
  assert.equal(blocked.get(key), "Kept by the page");
  assert.deepEqual(blocked.keys(), [key]);
  blocked.remove(key);
  assert.equal(blocked.get(key), null);

  // Without room for the new text the older one must not come back.
  const stored = new Stored();
  const full = area(() => stored);
  full.set(key, "Old");
  const { setItem } = stored;
  stored.setItem = () => {
    throw Error("Quota exceeded");
  };
  full.set(key, "New");
  assert.equal(full.get(key), "New");
  assert.equal(stored.getItem(key), null);
  stored.setItem = setItem;
  full.set(key, "Newer");
  assert.equal(stored.getItem(key), "Newer");
  assert.equal(area(() => stored).get(key), "Newer");
});

test("a draft outlives its tab and follows the one that writes it", () => {
  const { shared, tab } = browser();
  const first = tab();
  first.set(key, "Half");
  assert.equal(first.own.getItem(key), "Half");
  const second = tab();
  assert.equal(second.get(key), "Half");
  assert.equal(second.own.getItem(key), null, "shown and not taken");
  assert(second.shows(key) && !first.shows(key));
  first.set(key, "Half a request");
  assert.equal(second.get(key), "Half a request");
  // Sent or cleared, it is gone from both.
  first.remove(key);
  assert.equal(second.get(key), null);
  assert.equal(shared.getItem(key), null);
  first.set(key, "Another");
  second.remove(key);
  assert.equal(shared.getItem(key), null);
  assert.equal(tab().get(key), null);
});

test("a text that another tab wrote itself is not touched", () => {
  const { shared, tab } = browser();
  const first = tab(),
    second = tab();
  first.set(key, "From the first");
  second.set(key, "From the second");
  assert.equal(first.get(key), "From the first");
  first.remove(key);
  assert.equal(second.get(key), "From the second");
  assert.equal(shared.getItem(key), "From the second");
  // The tab loads again and still has it.
  assert.equal(tab(second.own).get(key), "From the second");
});

test("a tab with the token alone shares nothing", () => {
  const { shared, tab } = browser(false);
  shared.setItem(key, "Of the remembered browser");
  const drafts = tab();
  assert.equal(drafts.get(key), null);
  assert(!drafts.shows(key));
  drafts.set(key, "Mine");
  drafts.remove(key);
  drafts.set(key, "Mine again");
  drafts.drop(key);
  assert.deepEqual(drafts.keys(), []);
  assert.equal(shared.getItem(key), "Of the remembered browser");
});

test("an unconfirmed send keeps its ID in every tab", async () => {
  const { tab } = browser();
  const requests: { requestId: string }[] = [];
  let ids = 0,
    lost = true;
  const client = (store: object) =>
    commands({
      api: async (_: string, body: any) => {
        requests.push(body);
        if (lost) throw Error("No answer");
        return {};
      },
      update: async () => {},
      store,
      newId: () => "id-" + ++ids,
    });
  const [first, second] = [tab(), tab()];
  const body = { text: "Check the parser" };
  await client(first).submit("mainstage/send", body);
  lost = false;
  assert(await client(second).submit("mainstage/send", body));
  // The first tab does not know the answer and may repeat it.
  await client(first).submit("mainstage/send", body);
  assert.deepEqual(
    requests.map((r) => r.requestId),
    ["id-1", "id-1", "id-1"],
  );
  assert.equal(tab().get("aeolus.retry.mainstage/send"), null);
});

const deleted = (...ids: string[]) => ids.map((id) => ({ id, at: 1 }));
const known = {
  subjects: [{ id: "parser" }, { id: "notes" }],
  inbox: [{ id: "ask", subject: "notes" }],
  runs: [],
};

test("a deleted conversation leaves nothing in any tab, a detached one all", () => {
  const { shared, tab } = browser();
  const [first, second] = [tab(), tab()];
  const [one, two] = [stored(first), stored(second)];
  one.follow(known);
  two.follow(known);
  const note = "aeolus.draft.notes",
    answer = "aeolus.answer.ask.q";
  one.set(answer, "Private");
  one.set(note, "Private");
  one.set("aeolus.draft.parser", "Kept");
  positions(one, () => 1).set("notes", place);
  positions(two, () => 2).set("parser", place);
  // A second text for the same conversation belongs to the other tab.
  two.set(note, "Also private");
  const detached = { subjects: [], inbox: [], runs: [] };
  one.follow(detached);
  two.follow(detached);
  assert.equal(one.get(note), "Private");
  assert.equal(two.get(answer), "Private");
  assert.deepEqual(Object.keys(JSON.parse(shared.getItem(placesKey))).sort(), [
    "notes",
    "parser",
  ]);

  const state = { ...detached, deleted: deleted("notes") };
  one.follow(state);
  const left = { "aeolus.draft.parser": "Kept" };
  assert.deepEqual({ ...first.own }, left);
  const { [placesKey]: places, ...rest } = shared;
  assert.deepEqual(rest, left);
  assert.deepEqual(Object.keys(JSON.parse(places)), ["parser"]);
  // The other tab drops its own text with its own snapshot.
  assert.equal(two.get(note), "Also private");
  two.follow(state);
  assert.deepEqual({ ...second.own }, {});
  assert.deepEqual(Object.keys(shared).sort(), [
    "aeolus.draft.parser",
    placesKey,
  ]);
});

test("an archived conversation returns with its draft and its place in every tab", () => {
  const { shared, tab } = browser();
  let now = 0;
  const own = [tab(), tab()];
  const tabs = own.map((t) => stored(t));
  const places = tabs.map((store) => positions(store, () => ++now));
  const note = "aeolus.draft.notes";
  for (const store of tabs) store.follow(known);
  tabs[0].set(note, "Of the first");
  tabs[1].set(note, "Of the second");
  places[0].set("notes", place);
  const resting = {
    ...known,
    subjects: [{ id: "parser" }],
    inbox: [],
    runs: [],
    deleted: [],
    archived: [{ id: "notes", title: "Notes", at: 1, lastActivity: 1 }],
  };
  // One tab knows it already. The screen of the other one closes later and
  // writes where its reader was.
  tabs[0].follow(resting);
  const left = { ...place, id: "b", offset: -40 };
  places[1].set("notes", left);
  tabs[1].follow(resting);
  // Both go on elsewhere, and a new tab opens meanwhile.
  for (const [i, p] of places.entries())
    p.set("parser", { ...place, id: i + "" });
  const late = stored(tab());
  late.follow(resting);
  for (const store of [...tabs, late]) store.follow(known);
  assert.deepEqual(
    [...tabs, late].map((store) => store.get(note)),
    ["Of the first", "Of the second", "Of the second"],
  );
  for (const p of [...places, positions(late, () => 0)]) {
    const { at, ...found } = p.get("notes");
    assert.deepEqual(found, left);
  }
  assert.equal(shared.getItem(note), "Of the second");
});

test("a text keeps the record of its conversation in every tab", () => {
  const { shared, tab } = browser();
  const answer = "aeolus.answer.ask.q",
    owner = "aeolus.owner." + answer;
  const [one, two] = [stored(tab()), stored(tab())];
  one.follow(known);
  two.follow(known);
  one.set(answer, "From the first");
  // Clearing the copy ends its record, and typing on brings both back.
  two.remove(answer);
  assert.deepEqual(Object.keys(shared), []);
  one.set(answer, "From the first again");
  assert.equal(shared.getItem(owner), "notes");
  // The copy is now the other tab's own text.
  two.set(answer, "From the second");
  one.remove(answer);
  assert.equal(shared.getItem(answer), "From the second");
  assert.equal(shared.getItem(owner), "notes");
  // Everyone closes. A later tab knows neither the question nor the text.
  const late = stored(tab());
  late.follow({
    subjects: [],
    inbox: [],
    runs: [],
    deleted: deleted("notes"),
  });
  assert.deepEqual(Object.keys(shared), []);
});

test("the tabs of a browser continue one set of reading positions", () => {
  const { shared, tab } = browser();
  let now = 0;
  const [one, two] = [tab(), tab()];
  const [first, second] = [one, two].map((t) => positions(t, () => ++now));
  first.set("parser", place);
  second.set("notes", place);
  first.set("main", place);
  second.set("parser", { ...place, id: "z" });
  assert.equal(first.get("parser").id, "z");
  assert.deepEqual(Object.keys(JSON.parse(shared.getItem(placesKey))).sort(), [
    "main",
    "notes",
    "parser",
  ]);
  assert.deepEqual({ ...one.own }, {});
  // With the token alone they end with the tab.
  const alone = browser(false);
  const t = alone.tab();
  positions(t, () => 1).set("parser", place);
  assert.deepEqual(Object.keys(t.own), [placesKey]);
  assert.deepEqual(Object.keys(alone.shared), []);
});

test("signing out leaves the preferences and nothing else", () => {
  const stored = new Stored();
  const preferences = ["theme", "language", "keys", "left", "right"].map(
    (name) => "aeolus." + name,
  );
  for (const name of [
    ...preferences,
    "other",
    key,
    "aeolus.device",
    "aeolus.places",
    "aeolus.retry.mainstage/send",
    "aeolus.answer.a.b",
    "aeolus.unknown",
  ])
    stored.setItem(name, "x");
  erase(area(() => stored));
  assert.deepEqual(
    Object.keys(stored).sort(),
    [...preferences, "other"].sort(),
  );
});
