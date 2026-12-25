import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Shared modules run directly without a compilation step.
import { commands } from "../client/commands.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { drafts, locate } from "../client/draft.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { mirrored } from "../client/kept.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { stored } from "../client/stored.js";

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
  source: "r",
  subject: "p",
  kind: "question",
  questionId: "q",
  needs: true,
};
const queue = {
  key: "queue",
  label: "Queue",
  pins: {
    text: undefined,
    mode: "queue",
    expectedRun: "r",
    expectedAttempt: "a",
  },
};
const parser = { id: "p", title: "Parser", cwd: "/work/p", adapter: "claude" };
const settle = () => new Promise((resolve) => setImmediate(resolve));

function memory(data = new Map<string, string>()) {
  return {
    data,
    get: (key: string) => data.get(key) ?? null,
    set: (key: string, value: string) => void data.set(key, value),
    remove: (key: string) => void data.delete(key),
    keys: () => [...data.keys()],
  };
}
let ids = 0;

/**
 * A tab of a browser, or a phone, with one conversation on the screen. `disk`
 * is what it finds there. The daemon answers only when a test says so.
 */
function conversation({ disk = memory(), local = memory() } = {}) {
  let state: any = {
    mainstage: true,
    features: { send: ["queue", "interrupt"] },
    subjects: [parser],
    runs: [running],
    entries: [],
    inputs: [],
    exchanges: [],
    inbox: [],
  };
  let online = true;
  let watcher: (() => void) | undefined;
  const writes: [string, string][] = [];
  const area = mirrored(disk, local, () => true);
  const store = stored({
    ...area,
    set(key: string, value: string) {
      writes.push([key.split(".")[1], JSON.parse(value).text ?? ""]);
      area.set(key, value);
    },
    remove(key: string) {
      writes.push([key.split(".")[1], ""]);
      area.remove(key);
    },
    watch(_key: string, change: () => void) {
      watcher = change;
      return () => (watcher = undefined);
    },
  });
  const said: string[] = [];
  const asked: string[] = [];
  const posts: any[] = [];
  let read = () => Promise.resolve<unknown>(undefined);
  const own = commands({
    api: (path: string, { requestId, ...body }: any) =>
      new Promise((answer, fail) =>
        posts.push({
          id: requestId,
          path,
          body,
          answer,
          refuse: (message: string) =>
            fail(Object.assign(Error(message), { rejected: true })),
          lose: (kind = "unreachable") =>
            fail(Object.assign(Error(kind), { kind })),
        }),
      ),
    update: () => read(),
    store,
    newId: () => "id-" + ++ids,
  });
  const all = drafts({
    store,
    commands: own,
    state: () => state,
    online: () => online,
    now: () => 1000,
    say: (note: string) => said.push(note),
    changed() {},
  });
  all.load();
  const draft = all.of("p");
  const outlets = {
    ask: (one: { id: string }) => asked.push(one.id),
    agree: async (_question: unknown) => true,
  };
  /** A message of the user, as the daemon stores it. */
  const entry = (id: string, more: object) => ({
    id,
    subject: "p",
    role: "You",
    text: "text",
    at: 1,
    run: "r",
    ...more,
  });
  return {
    all,
    own,
    draft,
    disk,
    local,
    writes,
    said,
    asked,
    posts,
    outlets,
    entry,
    stored: () => JSON.parse(area.get(KEY) ?? "null"),
    messages: () =>
      area.keys().filter((key: string) => key.startsWith("aeolus.message.")),
    watched: () => !!watcher,
    /** Another tab writes. */
    other(text: string) {
      disk.data.delete(KEY);
      if (text) local.set(KEY, JSON.stringify({ text, address: "" }));
      else local.remove(KEY);
      watcher?.();
    },
    update: (change: object) => (state = { ...state, ...change }),
    /** What the next reads do. */
    reads: (next: () => Promise<unknown>) => (read = next),
    connected: (now: boolean) => (online = now),
    type(text: string) {
      draft.change(text);
      return draft.send(undefined, outlets);
    },
    /** A new state, as a snapshot brings it. */
    snapshot(change: object, receipts?: object) {
      const next = { ...state, ...change };
      store.follow(next);
      all.follow(next, receipts);
      // Both are drawn together.
      const drawn = all.sent(next).p?.messages ?? [];
      state = next;
      const now = all.sent().p?.messages ?? [];
      assert.deepEqual(drawn, now, "the messages fit their state");
      all.next();
    },
    shows: () =>
      (draft.sent()?.messages ?? []).map((one: any) => [
        one.body.text,
        one.status,
      ]),
    arrived: () => draft.sent()?.arrived ?? [],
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
  const texts = () => writes.map(([, text]) => text);
  assert.deepEqual(texts(), ["H", "Hello"]);
  // One of them goes. Neither that nor another reader writes anything.
  first();
  draft.change("Hello again");
  assert.equal(seen[0].length, 2);
  second();
  assert.equal(draft.get().text, "Hello again");
  const third = draft.subscribe(() => {});
  assert.equal(draft.get().text, "Hello again");
  third();
  assert.deepEqual(texts(), ["H", "Hello", "Hello again"]);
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

test("a press empties the field at once and no text is ever without a record", async () => {
  const { draft, posts, stored, writes, messages, shows, type } =
    conversation();
  draft.subscribe(() => {});
  const sent = type("Use the old layout");
  // All of it happens in the press itself.
  assert.equal(draft.get().text, "");
  assert.equal(stored(), null);
  assert.deepEqual(shows(), [["Use the old layout", "sending"]]);
  assert.deepEqual(posts[0].body, { text: "Use the old layout" });
  const texts = writes.filter(([name]) => name !== "owner");
  assert.deepEqual(texts, [
    ["draft", "Use the old layout"],
    ["message", ""],
    ["draft", ""],
    // It leaves.
    ["message", ""],
  ]);
  assert.equal(messages().length, 1);
  assert.equal(await sent, true);
  // An empty field has nothing to send.
  assert.equal(await type("  "), false);
  assert.equal(posts.length, 1);
});

test("a message settles by its receipt, whichever arrives first", async () => {
  // The answer, then the snapshot.
  let now = conversation();
  void now.type("yes");
  now.posts[0].answer({ runId: "r", subjectId: "p", inputId: "i2" });
  now.reads(() => new Promise(() => {}));
  await settle();
  // Another client has sent the same words.
  now.snapshot({ entries: [now.entry("e1", { inputId: "i1", text: "yes" })] });
  assert.deepEqual(now.shows(), [["yes", "sending"]]);
  const both = [
    now.entry("e1", { inputId: "i1", text: "yes" }),
    now.entry("e2", { inputId: "i2", text: "yes" }),
  ];
  now.snapshot({ entries: both });
  assert.deepEqual(now.shows(), []);
  assert.deepEqual(now.arrived(), [{ id: now.posts[0].id, entry: "e2" }]);
  assert.deepEqual(now.messages(), []);
  // Only that one state has them as new.
  now.snapshot({});
  assert.equal(now.draft.sent(), undefined);

  // The snapshot, which has the receipt, then the answer.
  now = conversation();
  void now.type("yes");
  const { id } = now.posts[0];
  assert.deepEqual(now.all.requests(), [id]);
  now.snapshot(
    { entries: both },
    { [id]: { runId: "r", subjectId: "p", inputId: "i2" } },
  );
  assert.deepEqual(now.arrived(), [{ id, entry: "e2" }]);
  assert.deepEqual([now.shows(), now.messages()], [[], []]);
  now.posts[0].answer({ runId: "r", subjectId: "p", inputId: "i2" });
  await settle();
  assert.deepEqual([now.shows(), now.said], [[], []]);
});

test("the entry of each kind of message is found by its receipt alone", () => {
  const entries = [
    { id: "a", subject: "main", role: "You", run: "x" },
    { id: "b", subject: "main", role: "Console", run: "x" },
    { id: "c", subject: "p", role: "You", run: "r" },
    { id: "d", subject: "p", role: "You", run: "r", inputId: "i" },
    { id: "e", subject: "p", role: "You", run: "r", answerTo: "n" },
    { id: "held", subject: "p", role: "You", run: "r", inputId: "held" },
    { id: "f", subject: "p", role: "You", run: "r" },
    { id: "g", subject: "p", role: "Not delivered", run: "r", inputId: "i3" },
    { id: "h", subject: "p", role: "You", run: "r", inputId: "i3" },
  ].map((e) => ({ text: "", at: 1, ...e }));
  const find = (conversation: string, receipt: object, path = "send") =>
    locate({ entries }, conversation, { path }, receipt)?.id;
  const run = { runId: "r", subjectId: "p" };
  assert.equal(find("main", { exchangeId: "x" }), "a");
  assert.equal(find("p", run), "c");
  assert.equal(find("p", { ...run, inputId: "i" }), "d");
  assert.equal(find("p", run, "inbox/n/answer"), "e");
  assert.equal(find("p", { ...run, inputId: "held" }), "held");
  assert.equal(find("p", { ...run, itemId: "f" }), "f");
  assert.equal(find("p", { ...run, inputId: "i3" }), "h");
  // Another conversation shows a copy of it.
  assert.equal(find("main", { ...run, inputId: "i" }), undefined);
  assert.equal(find("p", {}), undefined);
});

test("a second message waits for the answer to the first", async () => {
  const { draft, posts, shows, type, snapshot, entry, reads } = conversation();
  draft.subscribe(() => {});
  reads(() => new Promise(() => {}));
  void type("first");
  assert.equal(await type("second"), true);
  assert.equal(await type("third"), true);
  assert.equal(posts.length, 1);
  assert.deepEqual(shows(), [
    ["first", "sending"],
    ["second", "sending"],
    ["third", "sending"],
  ]);
  posts[0].answer({ runId: "r", inputId: "i1" });
  await settle();
  // The answer is enough. All three still wait for a snapshot.
  assert.deepEqual(
    posts.map(({ body }) => body.text),
    ["first", "second"],
  );
  assert.equal(shows().length, 3);
  snapshot(
    {
      entries: [entry("e1", { inputId: "i1" }), entry("e2", { inputId: "i2" })],
    },
    { [posts[0].id]: { inputId: "i1" }, [posts[1].id]: { inputId: "i2" } },
  );
  // A snapshot with the receipt is as good as the answer.
  assert.deepEqual(shows(), [["third", "sending"]]);
  assert.equal(posts[2].body.text, "third");
});

test("a message waits for a turn that has not begun", async () => {
  const { posts, shows, type, snapshot, entry, update, reads, disk, local } =
    conversation();
  update({ runs: [] });
  reads(() => new Promise(() => {}));
  void type("start");
  void type("and this");
  posts[0].answer({ runId: "new" });
  await settle();
  // No state has the turn yet, and it refuses everything before it begins.
  assert.equal(posts.length, 1);
  const run = { ...running, id: "new", status: "queued", attempt: undefined };
  const entries = [entry("e1", { run: "new" })];
  snapshot({ runs: [run], entries }, { [posts[0].id]: { runId: "new" } });
  assert.deepEqual(shows(), [["and this", "sending"]]);
  assert.equal(posts.length, 1);
  // It can wait for another turn, or for its quota.
  for (const reason of [{ blockedBy: ["q"] }, { status: "waiting_quota" }]) {
    snapshot({ runs: [{ ...run, ...reason }] });
    assert.deepEqual(shows(), [["and this", "waiting"]]);
    assert.equal(posts.length, 1);
  }
  // Also after a new start.
  const later = conversation({ disk, local });
  later.snapshot({ runs: [run], entries });
  assert.deepEqual(
    [later.posts, later.shows()],
    [[], [["and this", "sending"]]],
  );
  snapshot({ runs: [{ ...run, status: "running", attempt: "a" }] });
  assert.deepEqual(posts[1].body, { text: "and this" });

  // Whoever has started the turn, and with several of them.
  const other = conversation();
  other.update({ runs: [{ ...run, blockedBy: ["q"] }] });
  for (const text of ["one", "two"]) void other.type(text);
  assert.deepEqual(
    [other.posts, other.shows()],
    [
      [],
      [
        ["one", "waiting"],
        ["two", "waiting"],
      ],
    ],
  );
  // It takes messages again once a review is due.
  other.snapshot({ runs: [{ ...run, queueAfterReview: true }] });
  assert.equal(other.posts.length, 1);
  // The console takes every message.
  const main = other.all.of("main");
  for (const text of ["one", "two"]) {
    main.change(text);
    void main.send(undefined, other.outlets);
  }
  other.posts[1].answer({ exchangeId: "x" });
  await settle();
  assert.equal(other.posts[2].body.text, "two");
});

test("what waited on the device leaves with the next connection", async () => {
  const blocked = { ...running, id: "new", status: "queued", blockedBy: ["q"] };
  const begun = { runs: [{ ...running, id: "new" }] };
  // The turn begins while nobody can tell the device.
  const away = conversation();
  away.update({ runs: [blocked] });
  void away.type("later");
  away.connected(false);
  away.all.next();
  assert.deepEqual([away.posts, away.shows()], [[], [["later", "waiting"]]]);
  away.connected(true);
  away.snapshot(begun);
  assert.deepEqual(away.posts[0].body, { text: "later" });
  assert.deepEqual(away.shows(), [["later", "sending"]]);

  // The same after a reload, and in a new process that finds the turn still
  // waiting or at work.
  for (const first of [{ runs: [blocked] }, begun]) {
    const old = conversation();
    old.update({ runs: [blocked] });
    void old.type("one");
    void old.type("two");
    const { disk, local } = old;
    const next = conversation({ disk, local });
    next.connected(false);
    next.all.next();
    assert.equal(next.posts.length, 0);
    next.connected(true);
    next.snapshot(first);
    if (first !== begun) {
      assert.equal(next.posts.length, 0);
      assert.deepEqual(next.shows(), [
        ["one", "waiting"],
        ["two", "waiting"],
      ]);
      // It asks about nothing that has never left.
      assert.deepEqual(next.all.requests(), []);
      next.snapshot(begun);
    }
    assert.deepEqual(next.shows(), [
      ["one", "sending"],
      ["two", "sending"],
    ]);
    assert.equal(next.posts.length, 1);
    next.posts[0].answer({ runId: "new", inputId: "i" });
    await settle();
    assert.deepEqual(
      next.posts.map(({ body }: any) => body.text),
      ["one", "two"],
    );
  }
});

test("a message starts the next turn if the one that it waits for is stopped", () => {
  const { posts, shows, type, snapshot } = conversation();
  snapshot({ runs: [{ ...running, status: "queued", blockedBy: ["q"] }] });
  void type("later");
  assert.deepEqual([posts, shows()], [[], [["later", "waiting"]]]);
  snapshot({ runs: [{ ...running, status: "cancelled" }] });
  assert.deepEqual(posts[0].body, { text: "later" });
  assert.deepEqual(shows(), [["later", "sending"]]);
});

test("only an ordinary message waits for its turn", async () => {
  const blocked = { ...running, status: "queued", blockedBy: ["q"] };
  // The turn may need the answer to begin.
  const asked = conversation();
  asked.update({ runs: [blocked], inbox: [question] });
  void asked.type("yes");
  assert.equal(asked.posts[0].path, "inbox/n/answer");
  assert.deepEqual(asked.shows(), [["yes", "sending"]]);

  // An answer lets a turn go on, which refuses a message until it does.
  const next = conversation();
  next.update({
    runs: [{ ...running, status: "waiting" }],
    inbox: [question],
  });
  next.reads(() => new Promise(() => {}));
  void next.type("yes");
  void next.type("and test it");
  next.posts[0].answer({ runId: "r" });
  await settle();
  assert.equal(next.posts.length, 1);
  next.snapshot(
    {
      runs: [{ ...running, status: "queued" }],
      inbox: [],
      entries: [next.entry("e", { answerTo: "n" })],
    },
    { [next.posts[0].id]: { runId: "r" } },
  );
  assert.equal(next.posts.length, 1);
  assert.deepEqual(next.shows(), [["and test it", "sending"]]);
  next.snapshot({ runs: [running] });
  assert.deepEqual(next.posts[1].body, { text: "and test it" });

  // The daemon says at once that the turn of a mode is over.
  const late = conversation();
  late.update({ runs: [running] });
  void late.type("first");
  late.draft.change("second");
  void late.draft.send(queue, late.outlets);
  late.update({ runs: [{ ...running, id: "new", status: "queued" }] });
  late.posts[0].refuse("Project turn changed.");
  await settle();
  assert.equal(late.posts[1].body.mode, "queue");
});

test("a refused message returns in front of what was typed since", async () => {
  const { draft, posts, shows, said, stored, type, messages } = conversation();
  draft.subscribe(() => {});
  void type("first");
  void type("second");
  draft.change("and more");
  posts[0].refuse("Project turn changed.");
  await settle();
  assert.deepEqual(said, ["Project turn changed."]);
  assert.equal(draft.get().text, "first\nand more");
  // The next one was sent on its own and goes on.
  assert.deepEqual(shows(), [["second", "sending"]]);
  posts[1].refuse("Project turn changed.");
  await settle();
  // Both are there in the order in which they were written.
  assert.equal(draft.get().text, "first\nsecond\nand more");
  assert.equal(stored().text, "first\nsecond\nand more");
  assert.deepEqual([shows(), messages()], [[], []]);
  assert.equal(draft.get().back, 0);
});

test("the next snapshot settles a message whose answer was lost", async () => {
  const { draft, posts, shows, said, type, snapshot, entry, reads } =
    conversation();
  const { id } = await type("first").then(() => posts[0]);
  reads(async () =>
    snapshot(
      { entries: [entry("e1", { inputId: "i1" })] },
      { [id]: { runId: "r", inputId: "i1" } },
    ),
  );
  posts[0].lose();
  assert.deepEqual(shows(), [["first", "sending"]]);
  await settle();
  assert.deepEqual([shows(), said], [[], []]);
  assert.deepEqual(draft.sent().arrived, [{ id, entry: "e1" }]);
});

test("nobody sends an unconfirmed message again but the user", async () => {
  const { draft, posts, shows, said, all, type, snapshot, connected, stored } =
    conversation();
  const listen = draft.subscribe(() => {});
  void type("first");
  void type("second");
  posts[0].lose();
  await settle();
  // The daemon answers, but it does not know the message.
  snapshot({}, {});
  assert.deepEqual(shows(), [
    ["first", "unconfirmed"],
    ["second", "behind"],
  ]);
  // The row says so. Without a composer nobody would see it.
  assert.deepEqual(said, []);
  assert.deepEqual(all.requests(), [posts[0].id]);
  assert.equal(posts.length, 1);
  // What waits cannot overtake it.
  draft.again(posts[0].id + "x");
  assert.equal(posts.length, 1);
  connected(false);
  draft.again(posts[0].id);
  assert.deepEqual(said.splice(0), ["Offline. Try again after reconnecting."]);
  connected(true);
  draft.again(posts[0].id);
  draft.again(posts[0].id);
  assert.equal(posts.length, 2);
  assert.deepEqual(
    [posts[1].id, posts[1].body, posts[1].path],
    [posts[0].id, posts[0].body, posts[0].path],
  );
  assert.deepEqual(shows()[0], ["first", "sending"]);
  listen();
  posts[1].lose("timeout");
  await settle();
  assert.deepEqual(said.splice(0), ["Response not confirmed"]);
  // Taken back it is text again, and the next one goes.
  draft.edit(posts[0].id);
  assert.deepEqual(said, [
    "This message may have arrived. Check the conversation before you send it again.",
  ]);
  assert.deepEqual([draft.get().text, draft.get().back], ["first", 1]);
  assert.equal(stored().text, "first");
  assert.deepEqual(shows(), [["second", "sending"]]);
  assert.equal(posts[2].body.text, "second");
  // Nothing takes back what is under way.
  draft.edit(posts[2].id);
  assert.deepEqual(shows(), [["second", "sending"]]);
});

test("a message that waits can be taken back, and nothing warns of it", async () => {
  const { draft, posts, shows, said, type } = conversation();
  draft.subscribe(() => {});
  void type("first");
  void type("second");
  posts[0].lose();
  await settle();
  const [, second] = draft.sent().messages;
  draft.edit(second.id);
  assert.deepEqual([draft.get().text, said], ["second", []]);
  assert.deepEqual(shows(), [["first", "unconfirmed"]]);
  // The older one goes in front, wherever it comes from.
  draft.edit(posts[0].id);
  assert.equal(draft.get().text, "first\nsecond");
  assert.equal(posts.length, 1);
});

test("a message survives the end of its page", async () => {
  const before = conversation();
  void before.type("first");
  void before.type("second");
  before.draft.change("third");
  // It ends here, without another word.
  const { posts, draft, shows, all, snapshot, entry, messages } = conversation({
    disk: before.disk,
    local: before.local,
  });
  const { id } = before.posts[0];
  assert.equal(draft.get().text, "third");
  assert.deepEqual(all.requests(), [id]);
  assert.deepEqual(shows(), [
    ["first", "unconfirmed"],
    ["second", "behind"],
  ]);
  assert.equal(posts.length, 0);
  snapshot(
    { entries: [entry("e1", { inputId: "i1" })] },
    { [id]: { inputId: "i1" } },
  );
  // What never left goes now, under the ID that it was given then.
  assert.deepEqual(shows(), [["second", "sending"]]);
  assert.equal(posts[0].body.text, "second");
  assert.ok(messages()[0].endsWith("." + posts[0].id));
  // A second start finds the same two.
  const again = conversation({ disk: before.disk, local: before.local });
  assert.deepEqual(again.shows(), [["second", "unconfirmed"]]);
});

test("damaged records are left alone", () => {
  const disk = memory();
  for (const value of ["", "{", "[]", '{"path":"p","body":{},"at":1}', "null"])
    disk.set("aeolus.message.p.id" + disk.data.size, value);
  disk.set(
    "aeolus.message.p",
    JSON.stringify({ path: "", body: { text: "" }, address: "", at: 1 }),
  );
  disk.set(KEY, "{");
  const { shows, draft } = conversation({ disk });
  assert.deepEqual([shows(), draft.get().text], [[], ""]);
});

test("an unconfirmed send of an earlier version becomes a message", () => {
  const disk = memory();
  const record = (requestId: string, data: object) =>
    JSON.stringify({ requestId, data });
  disk.set("aeolus.retry.subjects/p/send", record("one", { text: "first" }));
  disk.set(KEY, JSON.stringify({ text: "first", address: "a" }));
  disk.set("aeolus.retry.mainstage/send", record("two", { text: "status" }));
  disk.set(
    "aeolus.draft.main",
    JSON.stringify({ text: "status, please", address: "" }),
  );
  // These two are no messages of a composer.
  const release = record("three", { mode: "endAndSend", expectedRun: "r" });
  disk.set("aeolus.retry.subjects/q/send", release);
  disk.set("aeolus.retry.inbox/n/read", record("four", {}));
  const { all, draft, shows } = conversation({ disk });
  assert.deepEqual(all.requests().sort(), ["one", "two"]);
  assert.deepEqual(shows(), [["first", "unconfirmed"]]);
  assert.equal(draft.get().text, "");
  // It was changed since, so it is another text.
  assert.equal(all.of("main").get().text, "status, please");
  assert.deepEqual(
    disk.keys().filter((key) => key.startsWith("aeolus.retry.")),
    ["aeolus.retry.subjects/q/send", "aeolus.retry.inbox/n/read"],
  );
  draft.edit("one");
  assert.deepEqual(JSON.parse(disk.get(KEY)!), { text: "first", address: "a" });
});

test("a question first leaves the text where it is", async () => {
  const { draft, posts, asked, said, update, outlets, stored, connected } =
    conversation();
  const closed = { ...running, inputClosed: true, canEndAndSend: true };
  update({ runs: [closed] });
  const mode = {
    key: "endAndSend",
    label: "End turn and send",
    pins: {
      text: undefined,
      mode: "endAndSend",
      expectedRun: "r",
      expectedAttempt: "a",
    },
  };
  draft.subscribe(() => {});
  draft.change("stop that");
  const questions: ((yes: boolean) => void)[] = [];
  const agree = () => new Promise<boolean>((answer) => questions.push(answer));
  const press = () => draft.send(mode, { ...outlets, agree });
  let sent = press();
  // A second press asks nothing more.
  assert.equal(await press(), false);
  assert.equal(questions.length, 1);
  assert.equal(draft.get().text, "stop that");
  questions[0](false);
  assert.equal(await sent, false);
  assert.deepEqual([draft.get().text, posts.length], ["stop that", 0]);

  sent = press();
  connected(false);
  questions[1](true);
  assert.equal(await sent, false);
  assert.deepEqual(said, ["Offline. Draft kept."]);
  assert.equal(stored().text, "stop that");
  connected(true);

  sent = press();
  questions[2](true);
  assert.equal(await sent, true);
  assert.equal(draft.get().text, "");
  assert.equal(posts[0].body.mode, "endAndSend");
  assert.deepEqual(asked, []);
});

test("what follows an answer is meant for the conversation", async () => {
  const { draft, posts, update, type, shows, stored } = conversation();
  draft.subscribe(() => {});
  update({ inbox: [question], runs: [{ ...running, status: "waiting" }] });
  void type("the first one");
  assert.deepEqual(
    [posts[0].path, posts[0].body],
    ["inbox/n/answer", { text: "the first one", questionId: "q" }],
  );
  // The snapshot still has the question.
  void type("and test it");
  assert.deepEqual(shows(), [
    ["the first one", "sending"],
    ["and test it", "sending"],
  ]);
  posts[0].refuse("Question changed");
  await settle();
  assert.equal(posts[1].path, "subjects/p/send");
  // The text is bound to its question again.
  assert.equal(stored().address, JSON.stringify(["n", "q"]));
});

test("a deleted conversation loses its messages, an archived one returns them", async () => {
  let now = conversation();
  now.draft.subscribe(() => {});
  void now.type("first");
  void now.type("second");
  now.draft.change("third");
  now.snapshot({ subjects: [], deleted: [{ id: "p", at: 1 }] });
  assert.deepEqual([now.shows(), now.draft.get().text], [[], ""]);
  assert.deepEqual([...now.disk.data.keys(), ...now.local.data.keys()], []);
  now.posts[0].refuse("Unknown conversation");
  await settle();
  assert.deepEqual([now.shows(), now.draft.get().text, now.said], [[], "", []]);
  assert.deepEqual([...now.disk.data.keys()], []);

  now = conversation();
  now.draft.subscribe(() => {});
  void now.type("first");
  void now.type("second");
  now.draft.change("third");
  now.snapshot({ subjects: [] });
  // The daemon may still accept the one that is under way.
  assert.deepEqual(now.shows(), [["first", "sending"]]);
  assert.equal(now.draft.get().text, "second\nthird");
  now.posts[0].refuse("Project archived");
  await settle();
  assert.equal(now.draft.get().text, "first\nsecond\nthird");
  assert.deepEqual(now.messages(), []);
});

test("a restored conversation has every text once and sends nothing", async () => {
  // Undone here at once, restored elsewhere later or after a new start. The
  // answer to the first message was lost, and it arrived or not.
  for (const arrived of [true, false])
    for (const restart of [true, false]) {
      let now = conversation();
      const close = now.draft.subscribe(() => {});
      void now.type("first");
      void now.type("second");
      now.draft.change("third");
      const { id } = now.posts[0];
      const receipts = arrived ? { [id]: { inputId: "i1" } } : {};
      // The conversation leaves the screen with the state that answers.
      now.reads(async () => {
        close();
        now.snapshot({ subjects: [], runs: [] }, receipts);
      });
      now.posts[0].lose();
      await settle();
      const text = arrived ? "second\nthird" : "first\nsecond\nthird";
      assert.deepEqual([now.shows(), now.messages(), now.said], [[], [], []]);
      assert.equal(now.draft.get().text, text);
      if (restart) now = conversation(now);
      const entries = arrived ? [now.entry("e1", { inputId: "i1" })] : [];
      now.snapshot({ subjects: [parser], runs: [], entries });
      await settle();
      assert.deepEqual([now.shows(), now.arrived()], [[], []]);
      assert.equal(now.draft.get().text, text);
      assert.equal(now.posts.length, restart ? 0 : 1);
      void now.draft.send(undefined, now.outlets);
      assert.equal(now.posts.at(-1).body.text, text);
      assert.notEqual(now.posts.at(-1).id, id);
    }
});

test("a message appears in the tab that sent it and in one that loads", async () => {
  const local = memory();
  const open = conversation({ local });
  const sender = conversation({ local });
  open.draft.subscribe(() => {});
  sender.draft.subscribe(() => {});
  void sender.type("first");
  void sender.type("second");
  open.snapshot({});
  assert.deepEqual([open.shows(), open.draft.get().text], [[], ""]);

  const loaded = conversation({ local });
  assert.deepEqual(loaded.shows(), [
    ["first", "unconfirmed"],
    ["second", "behind"],
  ]);
  // The other tab learns that one has arrived and takes the next one back.
  const { id } = sender.posts[0];
  const receipts = { [id]: { inputId: "i1" } };
  const entries = [sender.entry("e1", { inputId: "i1" })];
  sender.reads(() => new Promise(() => {}));
  sender.posts[0].lose("timeout");
  await settle();
  sender.draft.edit(sender.draft.sent().messages[1].id);
  sender.snapshot({ entries }, receipts);
  assert.deepEqual(sender.messages(), []);
  loaded.snapshot({ entries }, receipts);
  assert.deepEqual(loaded.arrived(), [{ id, entry: "e1" }]);
  assert.deepEqual([loaded.shows(), loaded.posts], [[], []]);
});

test("an older daemon settles by its answer", async () => {
  const { posts, shows, type, snapshot, entry, reads, connected } =
    conversation();
  void type("first");
  // It shows the message without a word about the request.
  const entries = [entry("e1", { inputId: "i1" })];
  snapshot({ entries });
  assert.equal(shows().length, 1);
  reads(() => new Promise(() => {}));
  posts[0].answer({ runId: "r", inputId: "i1" });
  await settle();
  assert.deepEqual(shows(), []);

  // Some answers name no entry. A state that was read later has it.
  void type("second");
  let answer = () => {};
  reads(() => new Promise<void>((done) => (answer = done)));
  posts[1].answer({ runId: "r", inputId: "unknown" });
  await settle();
  snapshot({ entries });
  assert.equal(shows().length, 1);
  answer();
  await settle();
  assert.deepEqual(shows(), []);

  // Without the connection nothing was read. The row waits for a state.
  void type("third");
  posts[2].answer({ runId: "r", inputId: "unknown" });
  await settle();
  connected(false);
  answer();
  await settle();
  assert.equal(shows().length, 1);
  connected(true);
  snapshot({ entries });
  assert.deepEqual(shows(), []);
});

test("whoever signs out leaves nothing behind", async () => {
  const { own, posts, type, said, disk, local, connected } = conversation();
  void type("first");
  void type("second");
  own.abandon();
  connected(false);
  disk.data.clear();
  local.data.clear();
  posts[0].lose();
  await settle();
  assert.deepEqual([posts.length, said], [1, []]);
  assert.deepEqual([...disk.data.keys(), ...local.data.keys()], []);
});

test("a press sends only the text that is shown", async () => {
  const { draft, outlets, posts, disk, said, asked, update } = conversation();
  draft.subscribe(() => {});
  assert.equal(await draft.send(undefined, outlets), false);
  draft.change("mine");
  // The record changed without a word to this tab.
  disk.set(KEY, JSON.stringify({ text: "theirs", address: "" }));
  assert.equal(await draft.send(undefined, outlets), false);
  assert.deepEqual([posts.length, said.length], [0, 0]);
  // Another attempt is running by now.
  disk.set(KEY, JSON.stringify({ text: "mine", address: "" }));
  const old = { ...queue, pins: { ...queue.pins, expectedAttempt: "b" } };
  assert.equal(await draft.send(old, outlets), false);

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
  assert.equal(posts.length, 0);
  assert.equal(draft.get().text, "yes");
});
