import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Shared modules run directly without a compilation step.
import { commands } from "../client/commands.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { stored } from "../client/stored.js";

const subjects = ["one", "two", "one-b"].map((id) => ({ id }));
const inbox = [
  { id: "note-1", subject: "one" },
  { id: "note-2", subject: "two" },
];
const runs = [
  { id: "run-1", subject: "one" },
  { id: "run-2", subject: "two" },
];
const before = { subjects, inbox, runs, deleted: [] as object[] };
const gone = (...ids: string[]) => ({
  subjects: subjects.filter((s) => !ids.includes(s.id)),
  inbox: inbox.filter((i) => !ids.includes(i.subject)),
  runs: runs.filter((r) => !ids.includes(r.subject)),
  deleted: ids.map((id, at) => ({ id, at })),
});
/** One device. What it stored survives in `data`. */
function device(data = new Map<string, string>()) {
  const area = {
    get: (key: string) => data.get(key) ?? null,
    set: (key: string, value: string) => void data.set(key, value),
    remove: (key: string) => void data.delete(key),
    keys: () => [...data.keys()],
  };
  return { data, store: stored(area) };
}
const written = (id: string, n: number) => [
  "aeolus.draft." + id,
  "aeolus.retry.subjects/" + id + "/send",
  "aeolus.retry.subjects/" + id + "/delete",
  `aeolus.answer.note-${n}.q`,
  `aeolus.job.run-${n}.redirect`,
  `aeolus.retry.inbox/note-${n}/answer`,
  `aeolus.retry.runs/run-${n}/cancel`,
];
const others = [
  "aeolus.draft.main",
  "aeolus.draft.one-b",
  "aeolus.retry.mainstage/send",
  "aeolus.project",
];

test("a deleted conversation leaves no text on any device", () => {
  const { data, store } = device();
  store.follow(before);
  for (const key of [...written("one", 1), ...written("two", 2), ...others])
    store.set(key, "text");
  store.follow(before);
  store.follow(gone("one"));
  assert.deepEqual(
    [...data.keys()].filter((key) => !key.startsWith("aeolus.owner.")).sort(),
    [...written("two", 2), ...others].sort(),
  );
  assert(![...data].flat().some((text) => /one$|note-1|run-1/.test(text)));
  // Another device was off. Its first snapshot has neither run nor question.
  const late = device();
  late.store.follow(before);
  for (const key of [...written("one", 1), ...others]) late.store.set(key, "t");
  const again = device(late.data);
  again.store.follow(gone("one", "two"));
  assert.deepEqual([...again.data.keys()].sort(), [...others].sort());
});

test("text of an earlier version is found while its run is still known", () => {
  const { data, store } = device(
    new Map(written("one", 1).map((key) => [key, "text"])),
  );
  store.follow(before);
  store.follow(gone("one"));
  assert.equal(data.size, 0);
});

test("a detached conversation keeps its text", () => {
  const { data, store } = device();
  store.follow(before);
  for (const key of written("one", 1)) store.set(key, "text");
  store.follow({ ...gone("one"), deleted: undefined });
  store.follow({ ...gone("one"), deleted: [{ id: "two", at: 1 }] });
  for (const key of written("one", 1)) assert.equal(store.get(key), "text");
  assert.equal(data.size, 11);
});

test("nothing is written after the end, and a sent text leaves no record", async () => {
  const { data, store } = device();
  store.follow(before);
  for (const key of written("one", 1)) {
    store.set(key, "text");
    store.remove(key);
  }
  assert.equal(data.size, 0);
  store.set("aeolus.answer.note-1.q", "text");
  store.follow(gone("one"));
  for (const key of written("one", 1).slice(0, 4)) store.set(key, "late");
  assert.equal(data.size, 0);
  // A send that was on its way when another client deleted it.
  store.follow({ ...before, deleted: [] });
  const answer = Promise.withResolvers<object>();
  const { submit } = commands({
    api: () => answer.promise,
    update: async () => {},
    store,
    newId: () => "id",
  });
  const send = submit("subjects/two/send", { text: "private" });
  await new Promise((done) => setImmediate(done));
  assert.equal(data.size, 1);
  store.follow(gone("two"));
  assert.equal(data.size, 0);
  answer.reject(Error("socket closed"));
  await send;
  assert.equal(data.size, 0);
});
