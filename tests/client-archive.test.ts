import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inChinese } from "./client-language.ts";
// @ts-expect-error Shared modules run directly without a compilation step.
import * as archive from "../client/archive.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { decisionForm, inbox } from "../client/decision.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { deletable, deletion } from "../client/deletion.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { liveTurns } from "../client/live.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { menu, sidebar } from "../client/navigation.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { search } from "../client/search.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { date } from "../client/text.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { transcript } from "../client/transcript.js";

const DAY = 24 * 60 * 60 * 1000;
const now = 1_790_000_000_000;
const offered = ["configure", "delete", "archive", "restore"];
const subject = (id: string, title: string) => ({
  id,
  title,
  cwd: "/work/" + id,
  adapter: "claude",
});
// Oldest mark first, as the daemon sends them.
const resting = [
  {
    ...subject("hidden", "Hidden earlier"),
    at: now - 90 * DAY,
    lastActivity: now - 200 * DAY,
  },
  {
    ...subject("old", "Old parser"),
    titleIcon: "radio",
    appearance: { color: "teal" },
    at: now - 2 * DAY,
    reason: "age",
    lastActivity: now - 36 * DAY - 5,
    unread: 2,
  },
  {
    ...subject("mine", "Mine"),
    at: now - DAY,
    reason: "user",
    lastActivity: now - 3 * DAY,
  },
];
const state = (change: object = {}): any => ({
  throughSeq: 1,
  features: { subjects: offered },
  subjects: [subject("live", "Live parser")],
  archived: resting,
  profiles: [],
  runs: [],
  inbox: [],
  inputs: [],
  entries: [],
  exchanges: [],
  ...change,
});
// Neither a daemon without the archive nor one that offers half of it.
const older = [
  undefined,
  {},
  { subjects: ["configure", "delete"] },
  { subjects: ["delete", "archive"] },
  { subjects: ["delete", "restore"] },
].map((features) => state({ features, archiveAfterDays: 30 }));
const plain = state({ archived: undefined, features: older[2].features });
const keys = (groups: any[]) =>
  groups.map((g) => [g.key, ...g.rows.map((r: any) => r.key)]);

test("one project mark follows the archive, restore and delete controls", () => {
  const s = state();
  const rows = sidebar(s, "chat", "main", now).at(-1).rows;
  for (const row of rows) {
    const { id } = row.open;
    assert(row.mark);
    assert.deepEqual(archive.details(s, id, now).mark, row.mark);
    assert.deepEqual(deletion(id).view(s, true, now).mark, row.mark);
  }
  const restored = { ...s, archived: [], subjects: s.archived };
  for (const row of rows)
    assert.deepEqual(
      deletion(row.open.id).view(restored, true, now).mark,
      row.mark,
    );
});

test("the drawer ends with the archive, the newest first", () => {
  const groups = sidebar(state(), "chat", "main", now);
  assert.deepEqual(keys(groups).slice(2), [
    ["idle", "subject-live"],
    ["archived", "archived-mine", "archived-old", "archived-hidden"],
  ]);
  const { label, count, rows } = groups.at(-1);
  assert.deepEqual([label, count], ["Archived", "3"]);
  assert.deepEqual(rows[1], {
    key: "archived-old",
    mark: { icon: "radio", color: "teal" },
    title: "Old parser",
    label: "Archived · Old parser",
    hint: "/work/old",
    current: false,
    open: { id: "old" },
    archived: "old · 36d ago · 2 unread",
  });
  assert.equal(
    inChinese(() => sidebar(state(), "chat", "main", now).at(-1).rows[1])
      .archived,
    "old · 36d 前 · 2 未读",
  );
  // Without a time or a directory a row still has its title.
  const bare = { id: "bare", title: "Bare", at: 0, lastActivity: 0 };
  const [row] = sidebar(state({ archived: [bare] }), "chat", "main").at(
    -1,
  ).rows;
  assert.deepEqual([row.title, row.archived], ["Bare", ""]);
  assert.deepEqual(keys(sidebar(state({ archived: [] }), "chat", "main")), [
    ["inbox"],
    ["running"],
    ["idle", "subject-live"],
  ]);
});

test("a daemon without the archive shows and offers none of it", () => {
  for (const s of older) {
    assert.deepEqual(
      sidebar(s, "chat", "main", now),
      sidebar(plain, "chat", "main", now),
    );
    assert.equal(archive.archivable(s, "live"), false);
    assert.equal(archive.details(s, "old", now), undefined);
    assert.equal(archive.rule(s), undefined);
    assert.equal(deletable(s, "old"), false);
    assert.deepEqual(
      search(s, "parser").groups.map((g: any) => g.key),
      ["projects"],
    );
    assert.equal(
      menu(s, "chat", "live")
        .flatMap((g: any) => g.rows)
        .some((r: any) => r.key === "archive"),
      false,
    );
  }
});

test("archiving stands directly above deleting", () => {
  assert.deepEqual(menu(state(), "chat", "live").at(-1).rows, [
    { key: "archive", label: "Archive conversation", icon: "archive" },
    {
      key: "delete",
      label: "Delete conversation",
      icon: "trash",
      danger: true,
    },
  ]);
  const only = state({ features: { subjects: ["archive", "restore"] } });
  assert.deepEqual(
    menu(only, "chat", "live")
      .at(-1)
      .rows.map((r: any) => r.key),
    ["archive"],
  );
  for (const [page, id] of [
    ["chat", "main"],
    ["inbox", "live"],
    ["chat", "old"],
  ])
    assert(
      !keys(menu(state(), page, id))
        .flat()
        .includes("archive"),
      page,
    );
  assert.deepEqual(
    ["live", "main", "old", "gone"].map((id) =>
      archive.archivable(state(), id),
    ),
    [true, false, false, false],
  );
});

test("the facts of an archived conversation say when and why", () => {
  const facts = (id: string, s = state()) =>
    archive.details(s, id, now)?.facts.map((f: any) => f.text);
  const seen = (days: number, ms = 0) =>
    `Last activity · ${date(now - days * DAY - ms, true)} · ${days}d ago`;
  const { title, directory, note } = archive.details(state(), "old", now);
  assert.deepEqual([title, directory], ["Old parser", "/work/old"]);
  // The messages are not there, and nothing pretends that they are.
  assert.match(note, /Restore the conversation to read them/);
  assert.deepEqual(facts("old"), [
    seen(36, 5),
    "Archived after 34 days without activity",
    "Unread results · 2",
  ]);
  assert.deepEqual(facts("mine"), [
    seen(3),
    "Archived by you · " + date(now - DAY, true),
  ]);
  // Nobody knows why this one was hidden.
  assert.deepEqual(facts("hidden"), [seen(200)]);
  const short = { ...resting[1], unread: undefined, at: now };
  short.lastActivity = now - DAY;
  assert.equal(
    facts("old", state({ archived: [short] }))[1],
    "Archived after 1 day without activity",
  );
  assert.deepEqual(
    facts("old", state({ archived: [{ ...short, lastActivity: 0 }] })),
    [],
  );
  assert.deepEqual(inChinese(() => facts("old"))?.slice(1), [
    "34 天没有活动，已自动归档",
    "未读结果 · 2",
  ]);
  for (const id of ["live", "gone", "main"]) assert.equal(facts(id), undefined);
});

test("whoever looks at it learns what another client did", () => {
  const back = state({
    subjects: [...state().subjects, subject("old", "Old parser")],
    archived: [],
  });
  assert.equal(archive.ended(back, "old"), "Restored · Old parser");
  assert.equal(
    archive.ended(state({ archived: [] }), "old"),
    "This conversation is deleted.",
  );
});

test("search lists archived titles and directories below everything else", () => {
  const entries = [
    { id: "e", subject: "live", role: "You", text: "the parser", at: 1 },
  ];
  const { groups } = search(state({ entries }), "PARSER");
  assert.deepEqual(keys(groups), [
    ["projects", "subject-live"],
    ["messages", "live-e"],
    ["archived", "archived-old"],
  ]);
  const { label, rows } = groups.at(-1);
  assert.equal(label, "Archived");
  assert.deepEqual(rows[0], {
    key: "archived-old",
    kind: "archived",
    mark: { icon: "radio", color: "teal" },
    title: { before: "Old ", match: "parser", after: "" },
    text: { before: "/work/old", match: "", after: "" },
    open: { id: "old" },
  });
  const found = search(state(), "/work/").groups.at(-1);
  assert.deepEqual(
    found.rows.map((r: any) => r.key),
    ["archived-mine", "archived-old", "archived-hidden"],
  );
  assert.deepEqual(keys(search(state(), "").groups), [
    ["recent", "subject-live"],
  ]);
});

test("an archived conversation can be deleted, and the sheet keeps its name", () => {
  assert.equal(deletable(state(), "old"), true);
  const form = deletion("old");
  assert.deepEqual(
    [
      form.view(state(), true, now).title,
      form.view(state(), true, now).directory,
    ],
    ["Old parser", "/work/old"],
  );
  // A lost answer is no deletion as long as the archive has it.
  form.loaded(
    { title: "Old parser", stamp: "s", sessions: { clients: [] } },
    0,
  );
  form.begin(true, now);
  assert.equal(form.settle(state(), { note: "lost" }).done, undefined);
  form.begin(true, now);
  assert.equal(
    form.settle(state({ archived: [] }), { note: "lost" }).done,
    true,
  );
});

test("each press is a request of its own and a failure is explained", async () => {
  const calls: any[] = [];
  let answer: () => any = () => ({ throughSeq: 2 });
  let id = 0;
  const client = {
    api: async (path: string, body: object) => {
      calls.push([path, body]);
      return answer();
    },
    update: async () => calls.push("read"),
    newId: () => "id-" + ++id,
  };
  const move = (action: string) => archive.move(client, "one", action);
  assert.deepEqual(await move("archive"), { done: true });
  answer = () => {
    throw Error("socket");
  };
  assert.deepEqual(await move("archive"), { note: "Response not confirmed" });
  const refused = (message: string) => () => {
    throw Object.assign(Error(message), { rejected: true });
  };
  answer = refused("Error: Conversation deletion is in progress.");
  assert.deepEqual(await move("restore"), {
    note: "Conversation deletion is in progress.",
  });
  answer = refused(
    "This conversation has an open question. Answer it before you archive it.",
  );
  const { note } = await move("archive");
  assert.match(note, /open question/);
  // An old answer must never meet a later press.
  assert.deepEqual(calls, [
    ["subjects/one/archive", { requestId: "id-1" }],
    "read",
    ["subjects/one/archive", { requestId: "id-2" }],
    ["subjects/one/restore", { requestId: "id-3" }],
    ["subjects/one/archive", { requestId: "id-4" }],
  ]);
});

test("the settings name the limit and where it is set", () => {
  const rule = (archiveAfterDays?: number) =>
    archive.rule(state({ archiveAfterDays }));
  assert.match(rule(30), /after 30 days without activity.*config\.json/);
  assert.match(rule(1), /after 1 day without/);
  assert.match(rule(0), /^No conversation is archived by itself\./);
  assert.equal(rule(), undefined);
  assert.match(
    inChinese(() => rule(30)),
    /^会话 30 天没有活动后会自动归档.*archive\.afterDays/,
  );
});

const cases = JSON.parse(readFileSync("tests/fixtures/archive.json", "utf8"));
const shared = (name: string) => cases.find((c: any) => c.name === name);

test("the daemon's texts read the same in every client", () => {
  assert(cases.length > 8);
  for (const { name, text, zh, choices, zhChoices, deletes } of cases) {
    const source = text.join("\n");
    assert.equal(archive.deletes(source), deletes, name);
    assert.equal(archive.spoken(source), source);
    assert.equal(
      inChinese(() => archive.spoken(source)),
      zh.join("\n"),
    );
    for (const [i, choice] of (choices ?? []).entries()) {
      assert.equal(archive.choice(source, choice), choice);
      assert.equal(
        inChinese(() => archive.choice(source, choice)),
        zhChoices[i],
      );
    }
  }
});

test("only the approval that deletes is marked as dangerous", () => {
  const item = (kind: string, name: string, choices?: string[]) => ({
    id: "note",
    source: "x",
    subject: "main",
    kind,
    questionId: "q",
    text: shared(name).text.join("\n").slice(0, 320),
    form: choices && { choices },
  });
  const asked = (notice: any, text = shared(notice.name)?.text) =>
    state({
      inbox: [notice],
      entries: [
        { id: "note", subject: "main", role: "Console", text: text.join("\n") },
      ],
    });
  const { text, zh, choices, zhChoices } = shared("one match");
  const first = item("question", "one match", choices);
  const s = asked(first, text);
  const form = decisionForm(s, first);
  assert.deepEqual([form.prompt, form.choices], [text.join("\n"), choices]);
  assert(!form.actions.some((a: any) => a.danger));
  inChinese(() => {
    const { prompt, choices } = decisionForm(s, first);
    assert.deepEqual([prompt, choices], [zh.join("\n"), zhChoices]);
    // The inbox, the drawer and the transcript show the same words.
    const line = zh.join(" ");
    const [{ rows }] = inbox({ ...s, inbox: [{ ...first, needs: true }] }, now);
    assert.equal(rows[0].text, line);
    assert.equal(sidebar(s, "chat", "live", now)[0].rows[0].notice.text, line);
  });
  // The index of a choice is sent, so its language does not matter.
  form.choose(1);
  assert.deepEqual(form.begin("send", s).body, {
    questionId: "q",
    choices: [1],
    mode: undefined,
  });

  const second = item("confirmation", "the old one goes");
  const { actions } = decisionForm(
    asked(second, shared("the old one goes").text),
    second,
  );
  assert.deepEqual(
    actions.map((a: any) => [a.key, a.danger]),
    [
      ["decline", undefined],
      ["approve", true],
    ],
  );
  const other = { ...second, text: "Send this to Parser?" };
  assert(
    !decisionForm(asked(other, ["Send this to Parser?"]), other).actions.some(
      (a: any) => a.danger,
    ),
  );
});

test("a console row speaks the user's language and an architect's does not", () => {
  const said = shared("some were archived");
  const rows = (role: string) => {
    const s = state({
      entries: [
        { id: "e", subject: "main", role, text: said.text.join("\n"), at: now },
      ],
    });
    return inChinese(() => transcript().view(s, "main").rows).map(
      (r: any) => r.text,
    );
  };
  assert.deepEqual(rows("Console"), said.zh);
  assert.deepEqual(rows("Architect"), said.text);
  assert.deepEqual(rows("You"), said.text);
});

test("a press on a choice is shown in the user's language, other words are not", () => {
  const { choices, zhChoices } = shared("one match");
  const pressed = [...choices, "Select a conversation", "Confirm deletion"];
  const words = [...zhChoices, "选择会话", "确认删除"];
  const said = (text: string, change = {}) => {
    const row = { role: "You", subject: "main", text, ...change };
    return inChinese(() => archive.told(row));
  };
  assert.deepEqual(
    pressed.map((text) => said(text)),
    words,
  );
  for (const [i, text] of pressed.entries()) {
    assert.equal(archive.told({ role: "You", text }), text);
    // The user wrote it to a project, or an architect did.
    assert.equal(said(text, { subject: "live" }), text);
    assert.equal(said(text, { role: "Architect" }), text);
    assert.equal(said(text + "."), text + ".");
    const s = state({
      exchanges: [{ id: "x", text, status: "done" }],
      entries: [{ id: "e", run: "x", subject: "main", role: "You", text }],
    });
    const [row] = inChinese(() => transcript().view(s, "main").rows);
    assert.equal(row.text, words[i]);
  }
});

test("a folded turn of the console reads like the open one", () => {
  const { choices, zhChoices } = shared("one match");
  for (const name of ["one match", "some were archived"]) {
    const { text, zh } = shared(name);
    const s = state({
      exchanges: [{ id: "x", text: choices[0], status: "done" }],
      entries: [
        {
          id: "reply",
          run: "x",
          subject: "main",
          role: "Console",
          text: text.join("\n"),
          at: now,
        },
      ],
      timeline: [{ exchange: 0, entries: [0] }],
    });
    const view = transcript();
    view.toggle("exchange:x");
    const rows = inChinese(() => view.view(s, "main").rows);
    assert.deepEqual(
      rows.map((r: any) => [r.kind, r.excerpt ?? r.text]),
      [
        ["message", zhChoices[0]],
        ["folded", zh.join(" ")],
      ],
    );
  }
});

test("the question takes the place of what the console was doing", async () => {
  const { text, zh, choices, zhChoices } = shared("one match");
  const entry = (id: string, run: string, role: string, text: string) => ({
    ...{ id, run, subject: "main", role, text, at: now },
  });
  const ask = entry("ask", "x", "You", "Go on with the parser");
  const waits = {
    features: { subjects: offered, live: ["turns"] },
    exchanges: [{ id: "x", text: ask.text, status: "running" }],
    entries: [ask],
  };
  const reply = entry("reply", "x", "Console", text.join("\n"));
  const answered = {
    exchanges: [{ ...waits.exchanges[0], status: "done", kind: "choose" }],
    entries: [ask, reply],
    inbox: [{ id: "reply", subject: "main", kind: "question", source: "x" }],
  };
  const pressed = {
    exchanges: [
      ...answered.exchanges,
      { id: "y", text: choices[0], status: "done", kind: "dispatch" },
    ],
    entries: [ask, reply, entry("press", "y", "You", choices[0])],
  };
  let read = () => {};
  const turns = liveTurns({
    read: async () => ({
      turns: [{ id: "x", seq: 1, phase: "thinking", text: "Old parser?" }],
    }),
    timers: {
      setTimeout: (run: () => void) => (read = run),
      clearTimeout() {},
    },
    now: () => now,
  });
  turns.keep(state(waits));
  turns.watch(true);
  read();
  await new Promise((done) => setImmediate(done));
  assert.equal(turns.get("x").text, "Old parser?");
  for (const timeline of [true, false]) {
    const view = transcript();
    const rows = (change: any) => {
      const list = change.exchanges.map((_: any, i: number) => ({
        exchange: i,
        entries: i ? [] : change.entries.length > 1 ? [1] : [],
      }));
      const s = state({ ...change, ...(timeline && { timeline: list }) });
      return inChinese(() => view.view(s, "main").rows).map((r: any) => [
        r.kind,
        r.text,
      ]);
    };
    const said = ["message", ask.text];
    const question = ["message", zh.join("\n")];
    assert.deepEqual(rows(waits), [said, ["work", undefined]]);
    assert.deepEqual(rows(answered), [said, question]);
    // No model decides about the answer, so no block appears again.
    const done = [said, question, ["message", zhChoices[0]]];
    assert.deepEqual(rows(pressed), done);
  }
  // A list that is late brings nothing back.
  turns.keep(state(answered));
  assert.equal(turns.get("x"), undefined);
  read();
  await new Promise((done) => setImmediate(done));
  assert.equal(turns.get("x"), undefined);
});
