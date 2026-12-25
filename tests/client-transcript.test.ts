import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// @ts-expect-error Shared modules run directly without a compilation step.
import * as web from "../client/transcript.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { date, language, translations } from "../client/text.js";

translations(JSON.parse(readFileSync("ui/zh-CN.json", "utf8")));
after(() => language("en"));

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
  assert.deepEqual(
    rows(state, "main").map((r: any) => r.name),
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
  assert.equal(stage("queued"), "Console · Received");
  assert.equal(stage("running"), "Console · Processing…");
  assert.equal(stage("done"), undefined);
  assert.equal(stage("done", "failed"), "Failed");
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
  assert.deepEqual(ask.turn, { key: "entry:ask", label: "Expand turn" });
  assert.equal(reply.turn, undefined);
  assert.equal(reply.folded, true);
  assert.equal(reply.excerpt, "𝒜 b " + "字".repeat(175) + "…");
  // Markers of a reply are no text, also without the closing one. What the
  // user wrote stays as it is.
  for (const entry of state.entries) entry.text = "Check **once** in __init__";
  const [own, plain] = talk.view({ ...state }, "main").rows;
  assert.equal(own.excerpt, "Check **once** in __init__");
  assert.equal(plain.excerpt, "Check once in __init__");
  state.entries[1].text = "**" + long;
  assert.equal(
    talk.view({ ...state }, "main").rows[1].excerpt,
    "𝒜 b " + "字".repeat(173) + "…",
  );
  assert.equal(reply.unread, "Unread");
  assert.match(reply.label, / · Unread$/);
  assert.deepEqual(reply.actions, []);
  assert.equal(reply.source, undefined);
  talk.toggle(ask.turn.key);
  const open = talk.view(state, "main").rows;
  assert.equal(open[0].turn.label, "Fold turn");
  assert.equal(open[1].excerpt, undefined);
  assert.equal(open[1].unread, undefined);
  assert.deepEqual(
    open[1].actions.map((a: any) => a.key),
    ["read"],
  );
  // A project shows its own text without folds or links.
  assert.equal(talk.view(state, "p").rows[1].folded, false);
  assert.equal(talk.view(state, "p").rows[1].source, undefined);
});

test("a console row links to the exact message, which stays unread", () => {
  const state = folded();
  const talk = web.transcript();
  talk.toggle("entry:ask");
  const [ask, reply] = talk.view(state, "main").rows;
  assert.deepEqual(ask.source, {
    label: "atlas · Parser",
    open: { id: "p", entry: "ask" },
  });
  assert.deepEqual(reply.source.open, { id: "p", entry: "reply" });
  state.subjects = [];
  assert.equal(talk.view(state, "main").rows[0].source.label, "Subject");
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
  const page = talk.view(state, "main").rows;
  assert.equal(page.length, 40);
  assert.equal(page[0].turn.key, "entry:e60");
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
  assert.equal(talk.show(state, "p", "gone"), false);
  assert.equal(talk.view(state, "p").rows.length, 36);
  assert.equal(talk.show(state, "p", "e10"), true);
  assert.equal(talk.view(state, "p").rows[0].key, "e10");
  const turns = folded();
  for (let i = 0; i < 2; i++) {
    assert.equal(talk.show(turns, "main", "reply"), true);
    assert.equal(talk.view(turns, "main").rows[1].folded, false);
  }
  // Another conversation starts at its end. The fold stays as it was left.
  talk.leave();
  assert.equal(talk.view(state, "p").rows.length, 36);
  assert.equal(talk.view(turns, "main").rows[1].folded, false);
});

test("a run shows its jobs only while its card is open", () => {
  const run = { id: "r", subject: "p", status: "delegated", child: "j" };
  const job = { id: "j", subject: "p", parent: "r", status: "running" };
  const state = folded({ runs: [run, job] });
  state.timeline[0].run = 0;
  const talk = web.transcript();
  const card = (id: string) => {
    const { kind, compact, children } = talk.view(state, id).rows.at(-1);
    assert.equal(kind, "progress");
    return [compact, children.length];
  };
  assert.deepEqual(card("main"), [true, 0]);
  assert.deepEqual(card("p"), [false, 1]);
  talk.toggle("entry:ask");
  assert.deepEqual(card("main"), [false, 1]);
  run.status = "completed";
  assert.deepEqual(card("main"), [true, 0]);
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
  assert.equal(rows[0].children.length, 1);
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
