import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// @ts-expect-error Shared modules run directly without a compilation step.
import * as web from "../client/navigation.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { date, language, translations } from "../client/text.js";

translations(JSON.parse(readFileSync("ui/zh-CN.json", "utf8")));
after(() => language("en"));

function snapshot(change: object = {}): any {
  return {
    quotaEnabled: true,
    features: { subjects: ["configure"] },
    subjects: ["one", "two", "three"].map((id) => ({
      id,
      title: "Project " + id,
      cwd: "/work/" + id,
      adapter: "claude",
    })),
    runs: [],
    inbox: [],
    entries: [],
    ...change,
  };
}
const run = (id: string, change: object = {}): any => ({
  id: "run-" + id,
  subject: id,
  status: "running",
  attempt: "a",
  ...change,
});
const notice = (id: string, change: object = {}): any => ({
  id: "note-" + id,
  subject: id,
  kind: "unread",
  text: "Done",
  ...change,
});
const current = (groups: any[]) =>
  groups.flatMap((g) =>
    g.rows.filter((r: any) => r.current).map((r: any) => r.key),
  );

test("the drawer groups conversations and hides an empty waiting group", () => {
  const state = snapshot({
    runs: [run("one"), run("two", { status: "waiting_quota" })],
    inbox: [notice("one"), notice("two", { muted: true })],
  });
  const groups = web.sidebar(state, "chat", "main");
  assert.deepEqual(
    groups.map((g: any) => [g.key, g.count, g.rows.map((r: any) => r.key)]),
    [
      ["inbox", "1", ["notice-note-one"]],
      ["running", "1", ["subject-one"]],
      ["waiting", "1", ["subject-two"]],
      ["idle", "1", ["subject-three"]],
    ],
  );
  assert.deepEqual(groups[1].rows[0].status, {
    label: "Running",
    waiting: false,
    reason: undefined,
  });
  assert.deepEqual(groups[2].rows[0].status, {
    label: "Waiting for quota",
    waiting: true,
    // Stands in the row, not only in its label.
    reason: "Waiting for quota",
  });
  const quiet = web.sidebar(snapshot({ subjects: [] }), "inbox", "main");
  assert.deepEqual(
    quiet.map((g: any) => [g.key, g.count, g.empty]),
    [
      ["inbox", "0", "All caught up"],
      ["running", "0", "No active work"],
      ["idle", "0", "No idle sessions"],
    ],
  );
  // A client that waits for its quota has not stopped, but it does not work.
  const [, running] = web.sidebar(
    snapshot({
      runs: [run("one", { nativeQuotaRetryAt: Date.now() + 60000 })],
    }),
    "chat",
    "main",
  );
  assert.equal(running.rows[0].status.waiting, true);
  assert.match(running.rows[0].status.reason, /^Client retry at /);
});

test("one row at most is current, and never outside the chat", () => {
  const state = snapshot({
    runs: [run("one")],
    inbox: [notice("one"), notice("two"), notice("main")],
  });
  const at = (page: string, id: string) =>
    current(web.sidebar(state, page, id));
  assert.deepEqual(at("chat", "one"), ["subject-one"]);
  assert.deepEqual(at("chat", "two"), ["subject-two"]);
  assert.deepEqual(at("chat", "three"), ["subject-three"]);
  assert.deepEqual(at("chat", "main"), []);
  assert.deepEqual(at("inbox", "one"), []);
  const links = (page: string, id: string, state = snapshot()) =>
    web.links(state, page, id).map((l: any) => [l.key, l.current]);
  assert.deepEqual(links("chat", "main"), [
    ["main", true],
    ["usage", false],
    ["settings", false],
  ]);
  assert.deepEqual(
    links("settings", "main", snapshot({ quotaEnabled: false })),
    [
      ["main", false],
      ["settings", true],
    ],
  );
});

test("a project keeps its place and a separate shortcut as its inbox changes", () => {
  const request = notice("one", { needs: true, questionId: "Q", id: "first" });
  const state = snapshot({
    inbox: [
      notice("one"),
      request,
      notice("two"),
      notice("gone", { muted: true }),
    ],
    runs: [run("one", { status: "waiting" })],
  });
  const [inbox, , waiting, idle] = web.sidebar(state, "chat", "one");
  assert.deepEqual(
    inbox.counts.map((c: any) => [c.key, c.count]),
    [
      ["needs", "1"],
      ["unread", "2"],
    ],
  );
  assert.deepEqual(waiting.rows[0].open, { id: "one" });
  assert.equal(waiting.rows[0].shortcut.question, request);
  assert.deepEqual(
    idle.rows.map((r: any) => [r.open.id, r.shortcut?.key]),
    [
      ["three", undefined],
      ["two", "notice-note-two"],
    ],
  );
  state.inbox = [notice("one")];
  const [newInbox, , same] = web.sidebar(state, "chat", "one");
  assert.equal(same.rows[0].key, waiting.rows[0].key);
  assert.equal(same.rows[0].shortcut.key, "notice-note-one");
  assert.equal(newInbox.counts[0].count, "0");
});

test("console decisions, further replies and removed projects have a direct inbox target", () => {
  const state = snapshot({
    inbox: [
      notice("one"),
      notice("gone"),
      notice("main", { needs: true }),
      notice("one", { id: "second" }),
    ],
  });
  const groups = web.sidebar(state, "chat", "main");
  const ids = (expanded?: string) =>
    web.withInbox(groups, expanded)[0].data.map((row: any) => row.key);
  assert.deepEqual(ids(), [
    "notice-note-main",
    "notice-note-gone",
    "notice-second",
  ]);
  assert.deepEqual(ids("unread"), [
    "notice-note-main",
    "peek-notice-note-one",
    "notice-note-gone",
    "notice-second",
  ]);
  assert.deepEqual(ids("needs"), ids());
});
test("projects with the same title show their folder", () => {
  const state = snapshot();
  state.subjects[2].title = "Project one";
  const folders = () =>
    web
      .sidebar(state, "chat", "main")[2]
      .rows.map((r: any) => [r.key, r.folder]);
  assert.deepEqual(folders(), [
    ["subject-three", "three"],
    ["subject-two", undefined],
    ["subject-one", "one"],
  ]);
  // The same folder would not tell them apart.
  state.subjects[2].cwd = "/other/one";
  assert.deepEqual(
    folders().map(([, folder]: any) => folder),
    [undefined, undefined, undefined],
  );
});

test("a notice opens its question or visits its entry", () => {
  const row = (change: object) =>
    web.sidebar(snapshot({ inbox: [notice("one", change)] }), "chat", "main")[0]
      .rows[0];
  const unread = row({ text: " All\n done " });
  assert.equal(unread.label, "Unread · Project one");
  assert.equal(unread.question, undefined);
  assert.deepEqual(unread.open, { id: "one", entry: "note-one", visit: true });
  assert.deepEqual(unread.notice, { mark: "unread", text: "All done" });
  const asked = { needs: true, questionId: "q" };
  assert.equal(row(asked).label, "Needs you · Project one");
  assert.equal(row(asked).notice.mark, "question");
  assert.equal(row(asked).question.questionId, "q");
  // A decision that needs more than an answer opens the conversation.
  assert.equal(row({ ...asked, requiresResolution: true }).question, undefined);
  assert.deepEqual(row({ needs: true, text: undefined }).notice, {
    mark: "alert",
    text: "Needs you",
  });
  const [idle] = web.sidebar(snapshot(), "chat", "main").at(-1).rows;
  assert.deepEqual(idle.open, { id: "three" });
  const [gone] = web.sidebar(
    snapshot({ subjects: [], inbox: [notice("old")] }),
    "chat",
    "main",
  )[0].rows;
  assert.deepEqual([gone.title, gone.hint], ["Subject", undefined]);
});

test("a pressed question opens only while the same one waits", () => {
  const asked = notice("one", { needs: true, questionId: "q" });
  const pending = (change: object) =>
    web.pending(snapshot({ inbox: [{ ...asked, ...change }] }), asked);
  assert.equal(pending({ text: "Reworded" }).text, "Reworded");
  for (const change of [
    { questionId: "q2" },
    { muted: true },
    { requiresResolution: true },
    { subject: "two" },
    { id: "other" },
  ])
    assert.equal(pending(change), undefined);
});

test("the panel, its button and the window count the same things", (t) => {
  const question = { kind: "question", needs: true, questionId: "q" };
  const shown = (state: any, page = "chat", id = "one") => {
    const { count } = web.sidebar(state, page, id)[0];
    const { label, badge } = web.panelButton(state);
    const { title, waits } = web.windowTitle(state, page, id);
    return [count, label, badge, title, waits];
  };
  const quiet = [
    "0",
    "Projects",
    undefined,
    "Project one · Aeolus",
    false,
  ] as const;
  assert.deepEqual(shown(snapshot()), quiet);
  // What the user ignores is in no number. Neither is work, nor a reminder
  // that a turn has been quiet.
  assert.deepEqual(
    shown(
      snapshot({
        runs: [run("one", { status: "waiting" }), run("two")],
        inbox: [
          notice("one", { ...question, muted: true }),
          notice("two", { muted: true }),
        ],
      }),
    ),
    quiet,
  );
  const unread = snapshot({ inbox: [notice("one"), notice("two")] });
  assert.deepEqual(shown(unread), [
    "2",
    "Projects, 2 unread",
    { text: "2", urgent: false },
    "(2) Project one · Aeolus",
    true,
  ]);
  assert.equal(web.windowTitle(unread, "chat", "main").title, "(2) Aeolus");
  assert.equal(
    web.windowTitle(unread, "inbox", "one").title,
    "(2) Inbox · Aeolus",
  );
  const both = snapshot({
    // The same turn waits and has a question. That is one thing to do.
    runs: [run("one", { status: "waiting" })],
    inbox: [notice("two"), notice("one", question)],
  });
  const count = { text: "2", urgent: true };
  assert.deepEqual(shown(both).slice(0, 3), [
    "2",
    "Projects, 1 needs you, 1 unread",
    count,
  ]);
  // Inside a project the way back counts the same.
  assert.deepEqual(web.panelButton(both, true), {
    label: "Back, 1 needs you, 1 unread",
    badge: count,
  });
  const many = (needs: number, unread: number) =>
    snapshot({
      inbox: Array.from({ length: needs + unread }, (_, i) =>
        notice("main", { id: "n" + i, ...(i < needs && question) }),
      ),
    });
  assert.equal(shown(many(99, 0))[3], "(99) Project one · Aeolus");
  assert.deepEqual(shown(many(2, 118)), [
    "120",
    "Projects, 2 need you, 118 unread",
    { text: "99+", urgent: true },
    "(99+) Project one · Aeolus",
    true,
  ]);
  t.after(() => language("en"));
  language("zh-CN");
  assert.deepEqual(shown(both).slice(0, 3), [
    "2",
    "项目，1 项待处理，1 条未读",
    count,
  ]);
});

test("delegation marks say whether jobs still run", (t) => {
  t.after(() => language("en"));
  const state = snapshot({ runs: [run("one", { status: "delegated" })] });
  for (const s of state.subjects.slice(0, 2)) s.delegation = "off";
  const rows = () => {
    const [, running, idle] = web.sidebar(state, "chat", "main");
    return [running.rows[0], ...idle.rows.toReversed()];
  };
  const [busy, quiet, on] = rows();
  assert.deepEqual(busy.delegation, {
    label: "Delegation off · Finishing executor jobs",
    finishing: true,
  });
  assert.equal(quiet.label, "Project two · Delegation off");
  assert.equal(quiet.delegation.finishing, false);
  assert.equal(on.delegation, undefined);
  language("zh-CN");
  assert.equal(rows()[0].label, "Project one · 委派已关闭 · 等待执行器结束");
});

test("the header and the menu describe the open conversation", () => {
  const state = snapshot();
  assert.deepEqual(web.header(state, "chat", "two"), {
    title: "Project two",
    crumb: "two",
    peers: undefined,
    hint: "/work/two",
    configurable: true,
    working: false,
    turn: undefined,
  });
  state.subjects[1].workspacePeers = 2;
  assert.equal(
    web.header(state, "chat", "two").peers,
    "Other active sessions 2",
  );
  // The mark on the activity button. The console shows the work of all.
  const busy = snapshot({ runs: [run("one")] });
  const working = (page: string, id: string) =>
    web.header(busy, page, id).working;
  assert.deepEqual(
    ["one", "two", "main"].map((id) => working("chat", id)),
    [true, false, true],
  );
  assert.equal(working("inbox", "one"), false);
  // Beside its name a project shows its own turn, and the console none.
  const turn = (state: any, id: string) => web.header(state, "chat", id).turn;
  assert.deepEqual(turn(busy, "one"), { mark: "running", label: "Running" });
  assert.equal(turn(busy, "two"), undefined);
  assert.equal(turn(busy, "main"), undefined);
  const waits = snapshot({ runs: [run("one", { status: "waiting" })] });
  assert.equal(turn(waits, "one").mark, "waiting");
  for (const [page, id, title] of [
    ["chat", "main", "Console"],
    ["inbox", "two", "Inbox"],
    ["settings", "two", "Settings"],
  ])
    assert.deepEqual(web.header(state, page, id), {
      title,
      crumb: undefined,
      peers: undefined,
      hint: title,
      configurable: false,
      working: false,
      turn: undefined,
    });
  const keys = (state: any, page: string, id: string) =>
    web.menu(state, page, id).map((g: any) => g.rows.map((r: any) => r.key));
  const general = ["new", "search", "inbox", "history", "settings"];
  const without = (key: string) => general.filter((k) => k !== key);
  assert.deepEqual(keys(state, "chat", "main"), [general]);
  // Only the console has turns to fold, and an older daemon sends none.
  const turns = snapshot({ timeline: [{ entries: [] }] });
  assert.deepEqual(keys(turns, "chat", "main"), [["fold", "unfold"], general]);
  assert.deepEqual(keys(turns, "inbox", "main"), [without("inbox")]);
  assert.equal(keys(turns, "chat", "two")[0].includes("fold"), false);
  // A page does not lead to itself.
  assert.deepEqual(keys(state, "inbox", "two"), [without("inbox")]);
  assert.deepEqual(keys(state, "settings", "two"), [without("settings")]);
  assert.deepEqual(keys(state, "chat", "two"), [
    ["configure", "rotate", "history"],
    without("history"),
  ]);
  state.subjects[1].appearance = { icon: "chip", color: "grape" };
  const { title, detail, hint, mark } = web.menu(state, "chat", "two")[0];
  assert.deepEqual(mark, state.subjects[1].appearance);
  assert.equal(web.menu(state, "chat", "main")[0].mark, undefined);
  assert.deepEqual(
    [title, detail, hint],
    ["Project two", "two · Claude", "/work/two · Claude"],
  );
  assert.equal(web.menu(state, "chat", "main")[0].title, undefined);
  // What destroys the conversation stands apart at the very end.
  const newer = snapshot({ features: { subjects: ["configure", "delete"] } });
  assert.deepEqual(keys(newer, "chat", "two"), [
    ["configure", "rotate", "history"],
    without("history"),
    ["delete"],
  ]);
  assert.deepEqual(web.menu(newer, "chat", "two").at(-1).rows, [
    {
      key: "delete",
      label: "Delete conversation",
      icon: "trash",
      danger: true,
    },
  ]);
  for (const [page, id] of [
    ["chat", "main"],
    ["chat", "gone"],
    ["inbox", "two"],
  ])
    assert.equal(keys(newer, page, id).flat().includes("delete"), false);
  const older = snapshot({ features: undefined });
  assert.deepEqual(keys(older, "chat", "two")[0], ["rotate", "history"]);
  assert.equal(web.header(older, "chat", "two").configurable, false);
  assert.equal(web.configurable(older, "two"), false);
  assert.equal(web.configurable(state, "gone"), false);
  const rotate = web
    .menu(state, "chat", "two")[0]
    .rows.find((r: any) => r.request);
  assert.deepEqual(rotate.request, {
    path: "subjects/two/rotate",
    body: {},
    confirm: "Rotate this session at the next idle point?",
  });
  assert.deepEqual(
    web.facts(state, "two").rows.map((r: any) => r.text),
    ["/work/two", "Claude", "Default model"],
  );
});

test("conversation settings follow the level chosen for their current architect", () => {
  const state = snapshot({
    profiles: [
      { adapter: "claude", effort: "medium" },
      { adapter: "codex", effort: "low" },
    ],
  });
  const level = () =>
    web.facts(state, "one").rows.find((r: any) => r.key === "reasoning")?.text;
  assert.equal(level(), "medium");
  const [one] = state.subjects;
  one.effortPreference = { adapter: "claude", level: "high" };
  assert.equal(level(), "high");
  one.adapter = "codex";
  assert.equal(level(), "low");
  state.profiles = [];
  assert.equal(level(), undefined);
});

test("history holds the open conversation or everything, the latest first", () => {
  const state = snapshot({
    runs: [
      run("one"),
      run("two"),
      run("one", { id: "late", member: { name: "docs" } }),
    ],
  });
  const keys = (page: string, id: string) =>
    web.history(state, page, id).map((r: any) => r.key);
  assert.deepEqual(keys("chat", "one"), ["late", "run-one"]);
  assert.deepEqual(keys("chat", "main"), ["late", "run-two", "run-one"]);
  assert.deepEqual(keys("inbox", "one"), ["late", "run-two", "run-one"]);
  const latest = web.history(state, "chat", "main", 2);
  assert.deepEqual(
    latest.map((r: any) => [r.key, r.title]),
    [
      ["late", "Project one · docs"],
      ["run-two", "Project two"],
    ],
  );
});

test("history filters before paging and groups the matches by local date", () => {
  const at = new Date(2026, 3, 2, 8, 5).getTime();
  const prior = new Date(2026, 3, 1, 17, 0).getTime();
  const state = snapshot({
    runs: [
      run("one", { id: "yesterday", text: "Check calendar", ended: prior }),
      run("missing", { id: "old", started: NaN }),
      run("main", { id: "undated" }),
      run("two", { id: "early", started: at, executor: "atlas" }),
      run("one", { id: "late", started: at + 60000, architect: "claude" }),
    ],
  });
  const find = (q: string, limit = 20, id = "main") =>
    web.history(state, "chat", id, limit, q, at);
  const rows = find("");
  assert.deepEqual(
    rows.map((r: any) => [r.day, r.time]),
    [
      ["Today", "08:06"],
      ["", "08:05"],
      ["Date unknown", ""],
      ["", ""],
      ["Yesterday", "17:00"],
    ],
  );
  assert.deepEqual(rows[0].mark, rows[4].mark);
  assert.equal(rows[3].mark, undefined);
  assert.equal(find(" CalENdar ", 1)[0].key, "yesterday");
  assert.equal(find("PROJECT TWO")[0].day, "Today");
  assert.equal(find("atlas")[0].key, "early");
  assert.equal(find("Claude")[0].key, "late");
  assert.equal(find("project one").length, 2);
  assert.deepEqual(find("calendar", 20, "two"), []);
  assert.deepEqual(find("no match"), []);
});

test("a card names its client, its clock and what the attempt does", () => {
  const now = 1000000;
  const card = (change: object, page = "chat", id = "one") =>
    web.cards(
      snapshot({ runs: [run("one", { started: 1000, ...change })] }),
      page,
      id,
      now,
    )[0];
  const plain = card({});
  assert.deepEqual(
    [plain.title, plain.label, plain.caption, plain.text],
    ["Project one", "Project one · Running", "Claude", "Running"],
  );
  assert.deepEqual([plain.since, plain.elapsed], [1000, undefined]);
  assert(card({}, "chat", "main"));
  assert.equal(card({}, "chat", "two"), undefined);
  for (const page of ["inbox", "settings", "usage"]) {
    assert.equal(card({}, page, "two").title, "Project one");
  }
  assert.equal(card({ started: undefined }).since, undefined);
  // A corrected command has a clock of its own, which stops at its answer.
  const interruptTimeline = {
    attempt: "a",
    segments: [{ id: "fix", started: 5000 }],
    answeredAt: 7000,
  };
  const answered = card({ interruptTimeline });
  assert.deepEqual([answered.since, answered.elapsed], [undefined, 2000]);

  assert.equal(card({ cancel: true }).text, "Cancelling");
  assert.equal(
    card({ inputClosed: true, architect: "codex" }).caption,
    "Input closed · Codex",
  );
  const activity = { current: { label: "Reading" }, backgroundCommands: 2 };
  assert.equal(
    card({ activity: { current: { label: "Reading" } } }).text,
    "Reading",
  );
  // The card draws the emphasis of an update. A row repeats its words.
  const latest = { at: 2000, kind: "progress", text: "**Next**: tests" };
  const updated = card({ activity: { latest } });
  assert.equal(updated.text, "Progress · Next: tests");
  assert.deepEqual(updated.nodes, [
    "Progress · ",
    { type: "strong", children: ["Next"] },
    ": tests",
  ]);
  assert.match(card({ activity }).text, / · Background commands 2$/);
  const wait = { attempt: "a", reason: "CI run", deadline: 90000 };
  assert.equal(
    card({ activity, externalWait: wait }).text,
    "CI run · " + date(90000, true),
  );
  // The wait of a replaced attempt no longer counts.
  assert.match(
    card({ activity, externalWait: { ...wait, attempt: "old" } }).text,
    /Background commands/,
  );
});

test("what waits follows what works and says why, but is not counted", () => {
  const state = snapshot({
    runs: [
      run("one"),
      run("two", { status: "waiting_quota" }),
      run("one", { id: "next", status: "queued", blockedReason: "session" }),
      run("three", { status: "queued", blockedBy: ["run-one"] }),
      run("three", { id: "done", status: "completed" }),
      run("one", { id: "job", status: "queued", parent: "run-one" }),
    ],
  });
  const list = (id: string) =>
    web
      .cards(state, "chat", id)
      .map(({ key, waiting, text }: any) => [key, waiting, text]);
  assert.deepEqual(list("main"), [
    ["run-one", false, "Running"],
    ["run-three", true, "Waiting for workspace · Project one"],
    ["next", true, "Waiting for session"],
    ["run-two", true, "Waiting for quota"],
  ]);
  assert.deepEqual(list("two"), [["run-two", true, "Waiting for quota"]]);
  // The mark in the header is about work.
  assert.equal(web.header(state, "chat", "two").working, false);
  assert.equal(web.sidebar(state, "chat", "main")[1].count, "1");
});

test("card lines avoid repeating names and expire with their captions", () => {
  const now = 1000000,
    at = now - 20000;
  const child = (slot: number, change: object) => ({
    slot,
    status: "running",
    step: "read",
    ...change,
  });
  const state = snapshot({
    runs: [
      run("one", {
        group: { jobs: ["j", "k"] },
        activity: {
          subagents: {
            items: [
              child(1, {
                title: "Tests",
                tokens: 12008,
                progress: { text: "Tests · retry", at },
              }),
              child(2, {
                summary: { text: "Comparing results", at: at - 1000 },
              }),
              child(3, { title: "Docs", status: "completed", tokens: -1 }),
              child(4, { status: "unknown", previousSession: true }),
            ],
          },
        },
      }),
      {
        ...run("one"),
        id: "j",
        parent: "run-one",
        member: { name: "writer" },
        executor: "Neon",
      },
      {
        ...run("one"),
        id: "k",
        parent: "run-one",
        status: "queued",
        category: "checks",
      },
    ],
  });
  const view = (time = now) => web.cards(state, "chat", "one", time)[0];
  const { children, workers, earlier, until } = view();
  assert.equal(children.label, "Subagents 3");
  assert.deepEqual(
    children.rows.map((r: any) => [r.title, r.text, r.tail, r.running]),
    [
      ["Tests", "retry", "12,008", true],
      ["Subagent #2", "Comparing results", "—", true],
      ["Docs", "Completed", "—", false],
    ],
  );
  assert.equal(
    children.rows[1].label,
    "Subagent #2 · Comparing results · — tokens",
  );
  assert.equal(earlier, "Previous session · 1 unfinished");
  // The earliest caption decides when to draw the card again.
  assert.equal(until, at - 1000 + 120000);
  assert.equal(view(until).children.rows[1].text, "Reading");
  assert.equal(view(until).until, at + 120000);
  assert.equal(view(until + 1000).until, undefined);
  assert.equal(view(until + 1000).children.rows[0].text, "Reading");
  assert.equal(workers.label, "Workers 2");
  assert.deepEqual(
    workers.rows.map((r: any) => [r.key, r.title, r.text, r.tail, r.running]),
    [
      ["j", "writer", "Running", "Neon", true],
      ["k", "checks", "Queued", "", false],
    ],
  );
  assert.equal(workers.rows[0].run.id, "j");
  assert.equal(children.rows[0].run.id, "run-one");
});
