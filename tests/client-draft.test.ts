import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Shared modules run directly without a compilation step.
import { drafting } from "../client/draft.js";

const KEY = "aeolus.draft.p";
const running = {
  id: "r",
  subject: "p",
  attempt: "a",
  status: "running",
  canInterrupt: true,
};
const question = {
  id: "n",
  subject: "p",
  kind: "question",
  questionId: "q",
  needs: true,
};
function conversation() {
  let state: any = {
    mainstage: true,
    features: { send: ["queue", "interrupt"] },
    subjects: [{ id: "p", title: "Parser", cwd: "/work/p", adapter: "claude" }],
    runs: [running],
    inbox: [],
  };
  const data = new Map<string, string>();
  const writes: string[] = [];
  let watcher: (() => void) | undefined;
  const store = {
    get: (key: string) => data.get(key) ?? null,
    set(key: string, value: string) {
      writes.push(JSON.parse(value).text);
      data.set(key, value);
    },
    remove(key: string) {
      writes.push("");
      data.delete(key);
    },
    watch(_key: string, change: () => void) {
      watcher = change;
      return () => (watcher = undefined);
    },
  };
  const said: string[] = [];
  const asked: string[] = [];
  const sent: { body: any; answer: (receipt?: object) => void }[] = [];
  const outlets = {
    say: (note: string) => said.push(note),
    ask: (one: { id: string }) => asked.push(one.id),
    submit: ({ body }: { body: object }) =>
      new Promise((answer) => sent.push({ body, answer })),
  };
  const draft = drafting(store, "p", () => state);
  return {
    draft,
    data,
    writes,
    said,
    asked,
    sent,
    outlets,
    stored: () => JSON.parse(data.get(KEY) ?? "null"),
    watched: () => !!watcher,
    /** Another tab writes. */
    other(text: string) {
      if (text) data.set(KEY, JSON.stringify({ text, address: "" }));
      else data.delete(KEY);
      watcher?.();
    },
    update: (change: object) => (state = { ...state, ...change }),
  };
}

test("two composers show one draft and only one record is written", () => {
  const { draft, stored, writes } = conversation();
  const seen: string[][] = [[], []];
  const [first, second] = seen.map((list) =>
    draft.subscribe(() => list.push(draft.get().text)),
  );
  draft.change("H");
  draft.change("Hello");
  assert.deepEqual(seen, [
    ["H", "Hello"],
    ["H", "Hello"],
  ]);
  assert.deepEqual(writes, ["H", "Hello"]);
  // One of them goes. Neither that nor another reader writes anything.
  first();
  draft.change("Hello again");
  assert.equal(seen[0].length, 2);
  second();
  assert.equal(draft.get().text, "Hello again");
  const third = draft.subscribe(() => {});
  assert.equal(draft.get().text, "Hello again");
  third();
  assert.deepEqual(writes, ["H", "Hello", "Hello again"]);
  assert.equal(stored().text, "Hello again");
});

test("a draft is the same object until something changes", () => {
  const { draft, other } = conversation();
  assert.equal(draft.get(), draft.get());
  const off = draft.subscribe(() => {});
  draft.change("text");
  const now = draft.get();
  assert.equal(draft.get(), now);
  off();
  assert.equal(draft.get(), now);
  // Nobody listened when another tab wrote.
  other("newer");
  assert.equal(draft.get().text, "newer");
});

test("a composer follows another tab only while it is there", () => {
  const { draft, other, watched } = conversation();
  assert.equal(watched(), false);
  let told = 0;
  const [first, second] = [0, 1].map(() => draft.subscribe(() => told++));
  assert.equal(watched(), true);
  other("from the other tab");
  assert.deepEqual([draft.get().text, told], ["from the other tab", 2]);
  first();
  assert.equal(watched(), true);
  second();
  assert.equal(watched(), false);
});

test("a message is sent once, whichever composer shows its way", async () => {
  const { draft, outlets, sent, stored } = conversation();
  draft.subscribe(() => {});
  draft.change("Use the old layout");
  const [queue] = [
    {
      key: "queue",
      label: "Queue",
      pins: { mode: "queue", expectedRunId: "r", expectedAttempt: "a" },
    },
  ];
  const first = draft.send(undefined, outlets);
  assert.equal(draft.get().sending, "send");
  // The floating composer went and the full one is there in the same moment.
  const others = [draft.send(queue, outlets), draft.send(undefined, outlets)];
  assert.equal(sent.length, 1);
  assert.deepEqual(await Promise.all(others), [false, false]);
  assert.deepEqual(sent[0].body, { text: "Use the old layout" });
  // Until the daemon has confirmed it the text stays.
  assert.equal(stored().text, "Use the old layout");
  sent[0].answer({ id: "accepted" });
  assert.equal(await first, true);
  assert.deepEqual(draft.get(), { text: "", sending: undefined });
  assert.equal(stored(), null);
});

test("text typed during a send stays, and so does an unconfirmed one", async () => {
  const { draft, outlets, sent, stored } = conversation();
  draft.subscribe(() => {});
  draft.change("first");
  let sending = draft.send(undefined, outlets);
  draft.change("first and more");
  sent[0].answer({ id: "accepted" });
  assert.equal(await sending, false);
  assert.equal(draft.get().text, "first and more");
  sending = draft.send(undefined, outlets);
  sent[1].answer();
  assert.equal(await sending, false);
  assert.deepEqual(draft.get(), { text: "first and more", sending: undefined });
  assert.equal(stored().text, "first and more");
  // It can be sent again.
  sending = draft.send(undefined, outlets);
  sent[2].answer({ id: "accepted" });
  assert.equal(await sending, true);
});

test("a press sends only the text that is shown", async () => {
  const { draft, outlets, sent, data, said, asked, update } = conversation();
  draft.subscribe(() => {});
  assert.equal(await draft.send(undefined, outlets), false);
  draft.change("mine");
  // The record changed without a word to this tab.
  data.set(KEY, JSON.stringify({ text: "theirs", address: "" }));
  assert.equal(await draft.send(undefined, outlets), false);
  assert.deepEqual([sent.length, said.length], [0, 0]);

  draft.change("");
  update({ inbox: [{ ...question, form: { questions: [] } }] });
  draft.change("yes");
  assert.equal(await draft.send(undefined, outlets), false);
  assert.deepEqual(asked, ["n"]);
  // The question is another one by now.
  update({ inbox: [{ ...question, questionId: "q2" }] });
  assert.equal(await draft.send(undefined, outlets), false);
  assert.deepEqual(said, [
    "Pending question changed. Clear the draft and try again.",
  ]);
  assert.equal(sent.length, 0);
});
