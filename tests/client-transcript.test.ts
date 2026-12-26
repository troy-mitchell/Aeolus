import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// @ts-expect-error Shared modules run directly without a compilation step.
import * as web from "../client/transcript.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import * as clock from "../client/text.js";
const { date, language, translations, divider, stamp } = clock;

translations(JSON.parse(readFileSync("ui/zh-CN.json", "utf8")));
after(() => language("en"));

test("short local times and dividers follow local calendar dates and the interface language", (t) => {
  t.after(() => language("en"));
  const today = +new Date(2026, 0, 1, 0, 4);
  const last = +new Date(2025, 11, 31, 23, 58);
  assert.equal(stamp(today), "00:04");
  assert.equal(stamp(undefined), "");
  assert.equal(stamp(NaN), "");
  assert.equal(divider(today, undefined, today), "Today");
  assert.equal(divider(today, today - 1, today), "");
  assert.equal(divider(today, last, today), "Today");
  assert.equal(divider(last, undefined, today), "Yesterday");
  assert.match(divider(+new Date(2025, 10, 20), undefined, today), /2025/);
  assert.equal(divider(undefined, last, today), "");
  language("zh-CN");
  assert.equal(divider(today, last, today), "今天");
  assert.equal(divider(last, undefined, today), "昨天");
});
function snapshot(change: object = {}): any {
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
const rows = (state: any, id = "p", mounted?: any) =>
  web.transcript().view(state, id, mounted).rows;
// The single message of a project.
const message = (entry: object, change: object = {}) =>
  rows(
    snapshot({
      entries: [
        { id: "e", subject: "p", role: "You", text: "hi", at: 60000, ...entry },
      ],
      ...change,
    }),
  )[0];
// A console turn that starts folded and holds one project reply.
function folded(change: object = {}): any {
  return snapshot({
    entries: [
      { id: "ask", subject: "p", run: "r", role: "You", text: "ask" },
      { id: "reply", subject: "p", run: "r", role: "Architect", text: "done" },
    ],
    timeline: [{ target: 0, entries: [0, 1] }],
    ...change,
  });
}

test("a message is named after its writer", () => {
  const name = (entry: object) => {
    const { mine, actor, name } = message(entry);
    return [mine, actor, name];
  };
  assert.deepEqual(name({}), [true, undefined, "You"]);
  for (const architect of ["claude", "architect-claude", "Architect-Claude"])
    assert.deepEqual(name({ role: "Architect", architect }), [
      false,
      "claude",
      "Claude",
    ]);
  assert.deepEqual(name({ architect: "Planner" }), [
    false,
    "planner",
    "Planner",
  ]);
  assert.equal(name({ role: "Supervision" })[2], "Supervision");
  const { label, time } = message({ role: "Architect", architect: "agy" });
  assert.equal(time, date(60000, true));
  assert.equal(label, "AGY · " + time);
});

test("console rows keep project names and translate only known roles", (t) => {
  t.after(() => language("en"));
  language("zh-CN");
  const state = snapshot({
    runs: [{ id: "r", subject: "p", status: "completed" }],
    entries: [
      { id: "a", subject: "main", run: "r", role: "Console", text: "" },
      { id: "b", subject: "main", role: "Console", text: "" },
      { id: "c", subject: "main", run: "r", role: "You", text: "x" },
      { id: "c", subject: "p", run: "r", role: "You", text: "x" },
    ],
    timeline: [{ target: 3, entries: [0, 1, 2] }],
  });
  const talk = web.transcript();
  talk.toggle("entry:c");
  assert.deepEqual(
    talk.view(state, "main").rows.map((r: any) => r.name),
    // The daemon wrote the first role from the project's title.
    ["Console", "主台", "架构师"],
  );
});

test("a receipt tells how far a message got", () => {
  const receipt = (status: string, entry = {}) =>
    message(
      { inputId: "i", ...entry },
      { inputs: [{ id: "i", status, reason: "Turn ended" }] },
    );
  assert.equal(receipt("held").receipt, "Waiting for this turn to finish");
  assert.equal(receipt("rejected").receipt, "Not delivered");
  assert.equal(receipt("rejected").reason, "Turn ended");
  assert.equal(receipt("rejected").label.endsWith(" · Not delivered"), true);
  // A newer daemon can report a state this client does not know.
  assert.equal(receipt("parked").receipt, "parked");
  assert.equal(
    receipt("held", { pendingAnswer: true }).receipt,
    "receipt pending",
  );
  assert.equal(message({ inputId: "gone" }).receipt, undefined);
  const stage = (status: string, kind?: string) =>
    rows(
      snapshot({
        exchanges: [{ id: "x", text: "ask", status, kind }],
        timeline: [{ exchange: 0, entries: [] }],
      }),
      "main",
    )[0].receipt;
  // An open turn has a block for it. See client-live.test.ts.
  assert.equal(stage("queued"), undefined);
  assert.equal(stage("running"), undefined);
  assert.equal(stage("done"), undefined);
  assert.equal(stage("done", "failed"), "Failed");
});

test("the card of a turn stands where the console was at work", () => {
  const at = 1_790_000_000_000;
  const exchange = (id: string, status = "running") => ({
    id,
    text: id,
    status,
    ...(status === "done" && { kind: "dispatch" }),
  });
  const you = (id: string, i: number) => ({
    id: "you-" + id,
    subject: "main",
    run: id,
    role: "You",
    text: id,
    at: at + i,
  });
  const ids = ["x", "y", "z"];
  const view = (change: object) =>
    web.transcript().view(
      {
        mainstage: true,
        profiles: [],
        subjects: [{ id: "p", title: "Parser", cwd: "/work/atlas/" }],
        runs: [],
        inbox: [],
        inputs: [],
        entries: ids.map(you),
        exchanges: [
          exchange("x"),
          exchange("y", "queued"),
          exchange("z", "queued"),
        ],
        timeline: ids.map((_, i) => ({ exchange: i, entries: [] })),
        ...change,
      },
      "main",
    ).rows as any[];
  // Each message has its own block, which knows when the message was sent.
  const before = view({});
  assert.deepEqual(
    before.map((row) => [row.kind, row.id, row.status, row.at]),
    ids.flatMap((id, i) => [
      ["message", undefined, undefined, undefined],
      ["work", id, i ? "queued" : "running", at + i],
    ]),
  );
  assert.ok(before.every((row) => row.receipt === undefined));
  // The place of a source is kept until it is known.
  assert.ok(before.every((row) => row.kind === "work" || row.unplaced));

  const note = {
    id: "note",
    subject: "main",
    run: "x",
    role: "Console",
    text: "Dispatched",
    at: at + 9,
  };
  const run = {
    id: "r",
    subject: "p",
    status: "running",
    startedAt: at + 9,
    jobs: [],
  };
  const after = view({
    entries: [...ids.map(you), note],
    runs: [run],
    exchanges: [
      { ...exchange("x", "done"), run: "r", subject: "p" },
      exchange("y"),
      exchange("z", "queued"),
    ],
    timeline: [
      { exchange: 0, run: 0, entries: [3] },
      { exchange: 1, entries: [] },
      { exchange: 2, entries: [] },
    ],
  });
  assert.deepEqual(
    after.map((row) => row.kind),
    ["message", "progress", "message", "work", "message", "work"],
  );
  assert.equal(after[1].stands, before[1].key);
  assert.equal(after[0].key, before[0].key);
  assert.equal(after[0].unplaced, undefined);
  assert.equal(after[0].source.label.includes("Parser"), true);
  assert.equal(after[3].key, before[3].key);
  assert.equal(JSON.stringify(after).includes("Dispatched"), false);

  // An answer is one row in that place.
  const answered = view({
    entries: [...ids.map(you), { ...note, text: "Yes." }],
    exchanges: [
      { ...exchange("x", "done"), kind: "answer", answer: "Yes." },
      exchange("y"),
      exchange("z", "queued"),
    ],
    timeline: [
      { exchange: 0, entries: [3] },
      { exchange: 1, entries: [] },
      { exchange: 2, entries: [] },
    ],
  });
  assert.deepEqual(
    answered.slice(0, 3).map((row) => [row.kind, row.text]),
    [
      ["message", "x"],
      ["message", "Yes."],
      ["message", "y"],
    ],
  );
});

test("a notice offers its question or its receipt, and nothing once it is muted", () => {
  const notice = { id: "e", subject: "p", kind: "unread" };
  const actions = (change: object, entry = {}) =>
    message(entry, { inbox: [{ ...notice, ...change }] }).actions;
  assert.deepEqual(actions({}), [
    { key: "read", label: "Mark read", request: web.read("e") },
  ]);
  assert.deepEqual(web.read("e"), { path: "inbox/e/read", body: {} });
  const asked = { needs: true, questionId: "q" };
  assert.deepEqual(actions(asked), [
    { key: "answer", label: "Answer", question: { ...notice, ...asked } },
  ]);
  for (const none of [{ muted: true }, { needs: true }, { id: "other" }])
    assert.deepEqual(actions(none), []);
});

test("only the next held message offers to end the turn", () => {
  const run = {
    id: "r",
    subject: "p",
    status: "running",
    attempt: "a",
    inputClosed: true,
    canEndAndSend: true,
  };
  const held = ["one", "two"];
  const state = snapshot({
    runs: [run],
    inputs: held.map((id) => ({ id, status: "held" })),
    entries: held.map((id) => ({
      id,
      inputId: id,
      subject: "p",
      run: "r",
      role: "You",
      text: id,
    })),
  });
  const [progress, first, second] = rows(state);
  assert.equal(progress.kind, "progress");
  assert.deepEqual(second.actions, []);
  const [{ key, input, label, request }] = first.actions;
  assert.deepEqual(
    [key, input, label],
    ["release", "one", "End turn and send now"],
  );
  assert.equal(request.path, "subjects/p/send");
  assert.equal(request.body.expectedAttempt, "a");
  assert.match(request.confirm, /current and background work stops/);
});

test("a folded turn shows a short excerpt and hides what must be read first", () => {
  const long = "𝒜  b\n" + "字".repeat(400);
  const unread = { id: "reply", subject: "p", source: "r", kind: "unread" };
  const state = folded({ inbox: [unread] });
  state.entries[1].text = long;
  const talk = web.transcript();
  const [ask, reply] = talk.view(state, "main").rows;
  const expand = { key: "entry:ask", label: "Expand turn" };
  assert.deepEqual(ask.turn, expand);
  assert.deepEqual(reply.turn, expand);
  assert.deepEqual([reply.kind, reply.key], ["folded", "reply"]);
  assert.equal(reply.text, "𝒜 b " + "字".repeat(175) + "…");
  // Markers of a reply are no text, also without the closing one. What the
  // user wrote stays as it is.
  for (const entry of state.entries) entry.text = "Check **once** in __init__";
  const [own, plain] = talk.view({ ...state }, "main").rows;
  assert.equal(own.excerpt, "Check **once** in __init__");
  assert.equal(plain.text, "Check once in __init__");
  state.entries[1].text = "**" + long;
  assert.equal(
    talk.view({ ...state }, "main").rows[1].text,
    "𝒜 b " + "字".repeat(173) + "…",
  );
  assert.equal(reply.unread, "Unread");
  assert.match(reply.label, /^Architect · Unread · 𝒜/);
  assert.deepEqual(reply.actions, []);
  talk.toggle(ask.turn.key);
  const open = talk.view(state, "main").rows;
  assert.equal(open[0].turn.label, "Fold turn");
  assert.equal(open[1].excerpt, undefined);
  assert.equal(open[1].unread, undefined);
  assert.deepEqual(
    open[1].actions.map((a: any) => a.key),
    ["read"],
  );
  // A press on the line opens the project at this reply. Its request unfolds.
  assert.deepEqual(reply.open, { id: "p", entry: "reply" });
  assert.equal(ask.open, undefined);
  // A project shows its own text without folds or links.
  assert.equal(talk.view(state, "p").rows[1].folded, false);
  assert.equal(talk.view(state, "p").rows[1].source, undefined);
});

test("a turn names its project once, at the request", () => {
  const state = folded();
  const chosen = { icon: "plane", color: "mint" };
  state.subjects[0].appearance = chosen;
  const talk = web.transcript();
  const [short] = talk.view(state, "main").rows;
  assert.deepEqual(short.source.mark, chosen);
  talk.toggle("entry:ask");
  const [ask, reply] = talk.view(state, "main").rows;
  assert.deepEqual(ask.source, {
    label: "atlas · Parser",
    title: "Parser",
    mark: chosen,
    open: { id: "p", entry: "ask" },
  });
  assert.equal(reply.source, undefined);
  state.subjects = [];
  const lost = talk.view(state, "main").rows[0].source;
  assert.equal(lost.label, "Subject");
  assert.equal(lost.title, "Subject");
  assert.equal(lost.mark, undefined);
  // A request that names none leaves the link to the first row with one.
  state.exchanges = [{ id: "x", text: "Both", status: "done" }];
  state.entries.push({ ...state.entries[1], id: "second" });
  for (const e of [...state.entries])
    state.entries.push({ ...e, subject: "main" });
  state.timeline = [{ exchange: 0, entries: [4, 5] }];
  assert.deepEqual(
    talk.view(state, "main").rows.map((r: any) => r.source?.open.entry),
    [undefined, "reply", undefined],
  );
});

test("paging never splits a turn or drops a row the reader still sees", () => {
  const entries = Array.from({ length: 100 }, (_, i) => ({
    id: "e" + i,
    subject: "p",
    role: i % 3 ? "Architect" : "You",
    text: "Row " + i,
  }));
  const state = snapshot({ entries });
  const talk = web.transcript();
  const shown = (mounted?: any, id = "p") => {
    const { rows, more } = talk.view(state, id, mounted);
    return [rows.length, more];
  };
  assert.deepEqual(shown(), [36, true]);
  talk.earlier();
  assert.deepEqual(shown(), [72, true]);
  talk.leave();
  assert.deepEqual(shown(), [36, true]);
  // Three new messages arrive below a reader of the first mounted row.
  const mounted = new Set(["e64", "e65"]);
  for (let i = 100; i < 103; i++) entries.push({ ...entries[1], id: "e" + i });
  assert.deepEqual(shown(mounted), [39, true]);
  assert.deepEqual(shown(new Set(["gone"])), [39, true]);
  assert.deepEqual(shown(), [39, true]);
  talk.earlier();
  talk.earlier();
  assert.deepEqual(shown(), [103, false]);

  // The console extends the page to the start of a turn.
  talk.leave();
  state.timeline = Array.from({ length: 10 }, (_, t) => ({
    target: t * 10,
    entries: Array.from({ length: 10 }, (_, i) => t * 10 + i),
  }));
  talk.foldAll(state, "main", false);
  const page = talk.view(state, "main").rows;
  assert.equal(page.length, 40);
  assert.equal(page[0].turn.key, "entry:e60");
});

test("a partial page checks the preceding message before drawing a date", () => {
  const at = +new Date(2026, 5, 1, 2, 15);
  const entries = Array.from({ length: 42 }, (_, i) => ({
    id: "e" + i,
    subject: "p",
    role: "You",
    text: "Row " + i,
    at: at + i,
  }));
  const talk = web.transcript();
  const state = snapshot({ entries });
  const visible = talk.view(state, "p");
  assert.equal(visible.rows[0].key, "e6");
  assert.equal(visible.previousAt, at + 5);
  assert.equal(divider(visible.rows[0].entry.at, visible.previousAt), "");
  entries[5].at = at - 86400000;
  assert(divider(visible.rows[0].entry.at, talk.view(state, "p").previousAt));
  talk.earlier();
  assert.equal(talk.view(state, "p").previousAt, undefined);
});
test("opening an entry pages back to it and unfolds its turn once", () => {
  const entries = Array.from({ length: 80 }, (_, i) => ({
    id: "e" + i,
    subject: "p",
    role: "You",
    text: "Row " + i,
  }));
  const state = snapshot({ entries });
  const talk = web.transcript();
  assert.equal(talk.show(state, "p", "gone"), undefined);
  assert.equal(talk.view(state, "p").rows.length, 36);
  assert.equal(talk.show(state, "p", "e10"), "e10");
  assert.equal(talk.view(state, "p").rows[0].key, "e10");
  const turns = folded();
  for (let i = 0; i < 2; i++) {
    assert.equal(talk.show(turns, "main", "reply"), "reply");
    assert.equal(talk.view(turns, "main").rows[1].kind, "message");
  }
  // Another conversation starts at its end. The fold stays as it was left.
  talk.leave();
  assert.equal(talk.view(state, "p").rows.length, 36);
  assert.equal(talk.view(turns, "main").rows[1].kind, "message");
});

// A request that the console passed on, with the console's own note.
function passed(status: string, change: object = {}): any {
  return snapshot({
    exchanges: [
      {
        id: "x",
        text: "Fix it",
        status: "done",
        kind: "dispatch",
        subject: "p",
        run: "r",
      },
    ],
    entries: [
      { id: "asked", subject: "main", run: "x", role: "You", text: "Fix it" },
      {
        id: "note",
        subject: "main",
        run: "x",
        role: "Console",
        text: "Dispatched · Parser",
      },
    ],
    runs: [{ id: "r", subject: "p", status, architect: "claude", text: "Fix" }],
    timeline: [{ exchange: 0, entries: [1], run: 0 }],
    ...change,
  });
}
const kinds = (rows: any[]) => rows.map((r) => [r.kind, r.key]);

test("the note that passed a request on gives way to the work", () => {
  const state = passed("running");
  const shown = () => kinds(rows(state, "main"));
  const both = [
    ["message", "asked"],
    ["progress", "progress:r"],
  ];
  assert.deepEqual(shown(), both);
  // The wording decides nothing.
  state.entries[1].text = "任意内容";
  assert.deepEqual(shown(), both);
  // An older entry can be gone. Then the exchange has the note.
  state.exchanges[0].answer = "Dispatched · Parser";
  state.timeline[0].entries = [];
  assert.deepEqual(shown(), both);
  // Without the work it is the only answer.
  delete state.timeline[0].run;
  assert.deepEqual(shown(), [
    ["message", "asked"],
    ["message", "answer:x"],
  ]);
  // Opening the note leads to its request.
  const talk = web.transcript();
  assert.equal(talk.show(passed("running"), "main", "note"), "asked");
});

test("every other answer of the console stays", () => {
  const others = {
    // To a turn that works already: queued, held, sending or rejected.
    exchange: { inputId: "i" },
    // Nothing was passed on.
    kind: { kind: "direct" },
    run: { run: undefined },
  };
  for (const change of Object.values(others)) {
    const state = passed("running");
    Object.assign(state.exchanges[0], change);
    assert.equal(kinds(rows(state, "main"))[1][1], "note");
  }
  // After an adoption only the note says what was sent: a saved request or a
  // part of the message. Nothing else about the text decides.
  for (const text of ["An earlier request", "Fix", "First\nFix it"])
    for (const previewsRequest of [undefined, true]) {
      const state = passed("running");
      state.runs[0].text = text;
      Object.assign(state.exchanges[0], { previewsRequest });
      assert.deepEqual(
        kinds(rows(state, "main")).map(([, key]) => key),
        ["asked", ...(previewsRequest ? ["note"] : []), "progress:r"],
        text,
      );
    }
  // One that the inbox lists can still be read.
  const inbox = [{ id: "note", subject: "main", kind: "unread" }];
  const listed = passed("running", { inbox });
  assert.equal(kinds(rows(listed, "main"))[1][1], "note");
});

test("a turn that failed says why in place of a reply", () => {
  const over = (status: string, id: string, result: string) => {
    const state = passed(status);
    Object.assign(state.runs[0], { result, started: 1000, ended: 6000 });
    state.entries.push(
      { id: "e", subject: "p", run: "r", role: "Aeolus", text: result },
      { id: "e", subject: "main", run: "r", role: "Parser", text: result },
    );
    state.timeline[0].entries = [1, 3];
    const all = rows(state, id);
    assert.equal(all.filter((r: any) => r.kind === "progress").length, 0);
    const { key, name, text, label, outcome } = all.at(-1);
    assert.equal(key, "e");
    const { mark, word, clock } = outcome.head;
    return [name && text, mark, word, clock.text, label];
  };
  const why = "The client exited.\nExit code 1";
  for (const id of ["main", "p"]) {
    assert.deepEqual(over("failed", id, why), [
      why,
      "failed",
      "Failed",
      "5s",
      "Claude · Failed",
    ]);
    // The line says it already.
    assert.equal(over("cancelled", id, "Cancelled")[0], "");
  }
  // A reply with the same text, or a note about something else, is no end.
  for (const change of [
    { architect: "claude" },
    { text: "Another note" },
    { run: "gone" },
  ]) {
    const state = passed("failed");
    state.runs[0].result = why;
    state.entries = [
      { id: "e", subject: "p", run: "r", text: why, role: "Aeolus", ...change },
    ];
    assert.equal(rows(state, "p")[0].outcome, undefined);
  }
});

test("each finished turn of a project has one line below its last message", () => {
  const entry = (id: string, run: string, role = "Architect") => ({
    id,
    subject: "p",
    run,
    role,
    text: id,
  });
  const state = snapshot({
    runs: [
      { id: "one", subject: "p", status: "completed" },
      { id: "two", subject: "p", status: "completed" },
      { id: "job", subject: "p", parent: "two", status: "completed" },
      { id: "now", subject: "p", status: "running" },
    ],
    entries: [
      entry("a", "one", "You"),
      entry("b", "one"),
      entry("c", "two", "You"),
      entry("d", "two"),
      entry("e", "now", "You"),
    ],
  });
  const all = rows(state);
  assert.deepEqual(
    all.map((r: any) => r.key),
    ["a", "b", "progress:one", "c", "d", "progress:two", "e", "progress:now"],
  );
  assert.deepEqual(
    all
      .filter((r: any) => r.kind === "progress")
      .map((r: any) => [r.outcome?.head.mark, r.outcome?.jobs]),
    [
      ["done", undefined],
      ["done", "Jobs 1"],
      [undefined, undefined],
    ],
  );
});

test("a folded turn is its request and one line of what came of it", () => {
  const talk = web.transcript();
  talk.toggle("exchange:x");
  const line = (state: any) => {
    const [ask, now, ...rest] = talk.view(state, "main").rows;
    assert.deepEqual(
      [ask.key, ask.folded, ask.excerpt],
      ["asked", true, "Fix it"],
    );
    assert.deepEqual(rest, []);
    if (!now) return [];
    assert.equal(now.kind, "folded");
    assert.equal(now.turn.key, "exchange:x");
    const { key, mark, name, word, text, tone, jobs } = now;
    return [key, mark, name, word, text, tone, jobs];
  };
  const latest = { kind: "progress", text: "Reading **it**", at: 5 };
  const batch = {
    status: "delegated",
    group: { jobs: ["one", "two"] },
    activity: { latest },
  };
  const working = passed("delegated");
  Object.assign(working.runs[0], batch);
  for (const id of ["one", "two"])
    working.runs.push({ id, subject: "p", parent: "r", status: "running" });
  assert.deepEqual(line(working), [
    "progress:r",
    "running",
    "Claude",
    "Delegating",
    "Progress · Reading it",
    undefined,
    "Jobs 2",
  ]);
  assert.deepEqual(line(passed("waiting_quota")).slice(1, 6), [
    "waiting",
    "Claude",
    undefined,
    "Waiting for quota",
    "amber",
  ]);
  const reply = (status: string, text: string, architect?: string) => {
    const state = passed(status);
    state.runs[0].result = text;
    state.entries.push({
      id: "e",
      subject: "main",
      run: "r",
      role: "Parser",
      architect,
      text,
    });
    state.timeline[0].entries = [1, 2];
    return line(state);
  };
  assert.deepEqual(reply("completed", "**Done** now", "claude"), [
    "e",
    "done",
    "Claude",
    undefined,
    "Done now",
    undefined,
    undefined,
  ]);
  assert.deepEqual(reply("failed", "Exit code 1").slice(1, 6), [
    "failed",
    "Claude",
    "Failed",
    "Exit code 1",
    "red",
  ]);
  assert.deepEqual(reply("cancelled", "Cancelled").slice(1, 5), [
    "stopped",
    "Claude",
    "Cancelled",
    "",
  ]);
  // The console has not answered yet, and the request says so itself.
  const early = passed("running", { runs: [], entries: [] });
  early.entries = [passed("running").entries[0]];
  early.exchanges[0].status = "running";
  early.timeline = [{ exchange: 0, entries: [] }];
  assert.deepEqual(line(early), []);
});

test("a folded turn still asks its question", () => {
  const question = { id: "e", subject: "p", needs: true, questionId: "q" };
  const state = passed("waiting", { inbox: [question] });
  state.entries.push(
    { id: "e", subject: "p", run: "r", role: "Architect", text: "Which?" },
    { id: "e", subject: "main", run: "r", role: "Parser", text: "Which?" },
  );
  state.timeline[0].entries = [1, 3];
  const talk = web.transcript();
  talk.toggle("exchange:x");
  const { word, text, actions } = talk.view(state, "main").rows[1];
  assert.deepEqual([word, text], [undefined, "Waiting for reply"]);
  assert.deepEqual(
    actions.map((a: any) => a.key),
    ["answer"],
  );
});

test("all turns fold and unfold at once, whatever each one was", () => {
  const state = passed("completed");
  // A turn from the terminal starts folded, one from the console does not.
  state.entries.push(
    { id: "ask", subject: "p", run: "old", role: "You", text: "ask" },
    { id: "reply", subject: "p", run: "old", role: "Architect", text: "done" },
  );
  state.timeline.push({ target: 2, entries: [2, 3] });
  const talk = web.transcript();
  const folded = () =>
    talk
      .view(state, "main")
      .rows.filter((r: any) => r.kind === "message" && r.turn)
      .map((r: any) => r.folded);
  assert.deepEqual(folded(), [false, true]);
  for (const all of [true, true, false, false, true]) {
    talk.foldAll(state, "main", all);
    assert.deepEqual(folded(), [all, all]);
  }
  // One of them can be opened again.
  talk.toggle("exchange:x");
  assert.deepEqual(folded(), [false, true]);
  // A project has no turns to fold.
  talk.foldAll(state, "p", true);
  assert.deepEqual(folded(), [false, true]);
});

test("a full live reply has one measurable row only in an open turn", () => {
  const run = {
    id: "r",
    subject: "p",
    status: "running",
    attempt: "a",
    interimReply: {
      attempt: "a",
      text: "Complete answer",
      readId: "public",
      truncated: false,
    },
  };
  const state = folded({ runs: [run] });
  state.timeline[0].run = 0;
  const talk = web.transcript();
  const visible = (id: string) => talk.view(state, id).rows;
  const check = (id: string) => {
    const all = visible(id);
    assert.equal(all.filter((r: any) => r.key === "public").length, 1);
    const item = all.at(-2);
    assert.equal(item.name, "Reply preview");
    assert.equal(item.key, "public");
    assert.equal(item.entry.subject, "p");
    assert(item.entry.preview);
    assert.equal(item.text, "Complete answer");
    assert.deepEqual(item.actions, []);
    assert.equal(all.at(-1).previewAbove, true);
  };
  assert(!visible("main").some((r: any) => r.key === "public"));
  check("p");
  talk.toggle("entry:ask");
  check("main");
  state.runs[0].interimReply.read = true;
  check("p");
  check("main");
  for (const update of [
    { attempt: "another" },
    { status: "completed" },
    { cancel: true },
    { interimReply: { ...run.interimReply, readId: undefined } },
    { interimReply: { ...run.interimReply, truncated: true } },
  ]) {
    state.runs = [{ ...run, ...update }];
    assert(!visible("p").some((r: any) => r.entry?.preview));
    assert(!visible("main").some((r: any) => r.entry?.preview));
  }
});

test("a posted reply shows once, above the card of its running turn", () => {
  const run = {
    id: "r",
    subject: "p",
    status: "running",
    attempt: "a",
    interimReply: { attempt: "a", id: "a:0", readId: "live", truncated: false },
  };
  const entries = [
    { id: "ask", role: "You", run: "r", subject: "p", text: "Look into it" },
    { id: "live", role: "Architect", run: "r", subject: "p", text: "So far" },
  ];
  const visible = rows(folded({ runs: [run], entries }));
  assert.deepEqual(
    visible.map((r: any) => r.key),
    ["ask", "live", "progress:r"],
  );
  assert(!visible[1].entry.preview);
  assert(!visible[2].previewAbove);
});

test("only the latest correction can replace the live preview before a held request", () => {
  const state = folded({
    runs: [
      {
        id: "r",
        subject: "p",
        status: "running",
        attempt: "a",
        interimReply: {
          attempt: "a",
          readId: "first",
          text: "Old answer",
          truncated: false,
        },
        interruptTimeline: {
          attempt: "a",
          segments: [{ id: "fix", started: 66000 }],
          preview: {
            id: "fix",
            at: 67000,
            readId: "changed",
            text: "New answer",
            truncated: false,
          },
        },
      },
    ],
    inputs: [{ id: "held", status: "held" }],
    entries: [
      {
        id: "input",
        inputId: "fix",
        role: "You",
        run: "r",
        subject: "p",
        text: "Change course",
      },
      {
        id: "next",
        inputId: "held",
        role: "You",
        run: "r",
        subject: "p",
        text: "Next",
      },
    ],
  });
  const visible = rows(state);
  assert.deepEqual(
    visible.map((r: any) => r.key),
    ["input", "changed", "progress:r:fix", "next"],
  );
  assert.equal(visible[1].text, "New answer");
  assert.equal(visible[2].previewAbove, true);
});

test("a corrected attempt keeps a line for its interrupted command", () => {
  const run = {
    id: "0123456789",
    subject: "p",
    status: "running",
    architect: "codex",
    attempt: "a",
    started: 1000,
    interruptTimeline: {
      attempt: "a",
      segments: [{ id: "fix", started: 66000, superseded: true }],
    },
  };
  const state = snapshot({
    runs: [run],
    entries: [
      {
        id: "e",
        inputId: "fix",
        subject: "p",
        run: run.id,
        role: "You",
        text: "",
      },
    ],
  });
  const line = () => rows(state).find((r: any) => r.kind === "previous")?.text;
  assert.equal(line(), "Codex · 01234567 · Superseded · 1m 5s");
  run.interruptTimeline.segments[0].superseded = false;
  assert.equal(line(), "Codex · 01234567 · Interrupted · 1m 5s");
  // The timeline of a replaced attempt says nothing about this one.
  run.attempt = "b";
  assert.equal(line(), undefined);
});

test("an older daemon's console lists live work after the messages", () => {
  const runs = [
    { id: "r", subject: "p", status: "delegated", child: "j" },
    { id: "j", subject: "p", parent: "r", status: "running" },
    { id: "done", subject: "p", status: "completed" },
  ];
  const state = snapshot({ runs });
  const talk = web.transcript();
  const { rows, empty, more } = talk.view(state, "main");
  assert.equal(empty.text, "What would you like to work on?");
  assert.equal(more, false);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].run.id, "r");
  assert.deepEqual(rows[0].source, { label: "Parser", open: { id: "p" } });
  state.timeline = [];
  assert.deepEqual(talk.view(state, "main").rows, []);
  state.mainstage = false;
  assert.deepEqual(talk.view(state, "p").empty, undefined);
  state.runs = [];
  assert.deepEqual(talk.view(state, "p").empty, {
    title: "Parser",
    text: "Console disabled · Run aeolus setup console",
  });
});
