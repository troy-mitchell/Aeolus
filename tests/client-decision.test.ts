import { test } from "node:test";
import assert from "node:assert/strict";
import { inChinese } from "./client-language.ts";
// @ts-expect-error Shared modules run directly without a compilation step.
import { decisionForm, inbox } from "../client/decision.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { date } from "../client/text.js";

const now = 1_790_000_000_000;
const question = {
  id: "n",
  source: "r",
  subject: "s",
  kind: "question",
  text: "Which",
  questionId: "q",
  needs: true,
  at: now,
};
const choices = ["Library", "Terminal", "Service"];
const state = (item: object = question) => ({
  subjects: [
    { id: "s", title: "Checkout", adapter: "claude", cwd: "/work/shop" },
  ],
  runs: [],
  entries: [{ id: "n", text: "Which one should it be?" }],
  exchanges: [],
  inbox: [item],
  features: { inbox: ["ignore", "restore"] },
});
const open = (change: object = {}, snapshot?: object) => {
  const item = { ...question, ...change };
  return decisionForm({ ...state(item), ...snapshot }, item);
};
const keys = (list: any[]) => list.map((a) => a.key);

test("a question shows its full text, source and answers", () => {
  const form = open({ form: { choices, custom: true }, replyOptions: true });
  assert.equal(form.title, "Checkout");
  assert.equal(form.prompt, "Which one should it be?");
  assert.deepEqual(form.source, {
    agent: "claude",
    text: "Claude · shop",
  });
  assert.deepEqual([form.choices, form.multiple], [choices, false]);
  assert.equal(form.custom.placeholder, "Or write your own answer…");
  assert.deepEqual(keys(form.actions), ["clarify", "supplement", "send"]);
  assert.equal(form.actions.at(-1).primary, true);
  assert.deepEqual(form.open, { subject: "s", entry: "n" });
  assert.equal(form.key, "n.q");
  assert.equal(open({ form: { choices } }).custom, undefined);
  // Nothing to choose from leaves nothing to write instead of.
  assert.equal(open().custom.placeholder, "Write your answer…");
  // Without its entry a question still has the preview of the inbox.
  assert.equal(open({}, { entries: [] }).prompt, "Which");
  const exchanges = [{ id: "r", answer: "From the console" }];
  assert.equal(open({}, { entries: [], exchanges }).prompt, "From the console");
  assert.equal(
    inChinese(() => open().custom.placeholder),
    "输入你的回答…",
  );
});

test("a confirmation is never approved from its preview", () => {
  const confirmation = { kind: "confirmation", subject: "main" };
  const form = open(confirmation);
  assert.deepEqual(
    [form.title, form.source, form.open, form.custom],
    ["Confirm", undefined, undefined, undefined],
  );
  assert.deepEqual(form.actions, [
    { key: "decline", label: "Decline", apart: true },
    { key: "approve", label: "Approve", primary: true },
  ]);
  const missing = open(confirmation, { entries: [] });
  assert.equal(missing.notice, "Full confirmation unavailable.");
  assert.deepEqual([missing.prompt, missing.actions], [undefined, []]);
  // Only questions from Aeolus itself can be declined.
  for (const source of ["inspection:1", "direction:1", "architect-wait:1"])
    assert.deepEqual(keys(open({ source }).actions), ["decline", "send"]);
  assert.deepEqual(keys(open({ source: "x-direction:1" }).actions), ["send"]);
});

test("an answer is either a choice or a text", () => {
  const form = open({ form: { choices, multiple: true, custom: true } });
  const latest = state();
  const begin = (action: string) => {
    const request = form.begin(action, latest);
    if (request) form.fail();
    return request;
  };
  const send = (action = "send") => begin(action)?.body;
  const problem = "Choose an option or enter an answer";
  assert.equal(send(), undefined);
  assert.equal(form.view().error, problem);
  form.write("  ");
  assert.equal(form.view().error, problem);
  form.choose(2);
  assert.equal(form.view().error, undefined);
  form.choose(1);
  form.choose(0);
  form.choose(1);
  assert.deepEqual(form.view().selected, [true, false, true]);
  assert.deepEqual(send(), {
    questionId: "q",
    choices: [0, 2],
    mode: undefined,
  });
  assert.equal(send("clarify").mode, "clarify");
  form.write(" Neither ");
  assert.equal(form.view().error, "Response not confirmed");
  assert.equal(send(), undefined);
  assert.equal(form.view().error, problem);
  form.choose(0);
  assert.equal(form.view().error, problem);
  form.choose(2);
  assert.equal(form.view().error, undefined);
  assert.deepEqual(begin("supplement"), {
    path: "inbox/n/answer",
    body: { questionId: "q", text: " Neither ", mode: "supplement" },
  });
  form.write(" \n");
  assert.equal(send(), undefined);
  assert.equal(form.view().error, problem);
  form.write("An answer");
  assert.equal(form.view().error, undefined);

  const single = open({ form: { choices } });
  single.choose(0);
  single.choose(2);
  single.choose(2);
  assert.deepEqual(single.view().selected, [false, false, true]);
  // A text can take the place of an option only after the option is gone.
  const either = open({ form: { choices, custom: true } });
  either.choose(1);
  either.write("Neither");
  assert.equal(either.begin("send", latest), undefined);
  either.choose(1);
  assert.deepEqual(either.view().selected, [false, false, false]);
  assert.equal(either.begin("send", latest).body.text, "Neither");
});

test("an answer needs the same question in the newest snapshot", () => {
  const form = open({ source: "direction:1" });
  form.write("Yes");
  for (const latest of [
    undefined,
    { ...state(), inbox: [] },
    state({ ...question, questionId: "second" }),
    state({ ...question, subject: "other" }),
  ]) {
    assert.equal(form.begin("send", latest), undefined);
    assert.equal(form.view().error, "Question changed. Open Inbox again.");
    form.write("Updated");
    assert.equal(form.view().error, "Question changed. Open Inbox again.");
    form.write("Yes");
    assert.equal(form.begin("decline", latest), undefined);
  }
  assert.deepEqual(form.begin("decline", state()).body, {
    questionId: "q",
    decision: "decline",
  });
  // A second press neither sends again nor reports a problem.
  assert.equal(form.begin("decline", state()), undefined);
  assert.deepEqual([form.view().error, form.view().sending], [undefined, true]);
  form.fail();
  assert.deepEqual(
    [form.view().error, form.view().text, form.view().sending],
    ["Response not confirmed", "Yes", false],
  );
  // The same answer can go out again.
  assert.equal(form.begin("send", state()).body.text, "Yes");
  assert.equal(form.view().error, undefined);
});

test("the inbox puts what needs the user first and leaves out the rest", () => {
  const running = {
    id: "r",
    subject: "s",
    status: "running",
    attempt: "a",
    started: now,
    text: "Work",
    questionId: "answered",
  };
  const quietReview = { id: "w", subject: "s", attempt: "a", text: "Check it" };
  const items = [
    {
      ...question,
      id: "reply",
      kind: "unread",
      questionId: undefined,
      needs: false,
    },
    { ...question, id: "ignored", muted: true, text: " Which\n\n one? " },
    question,
    {
      ...question,
      id: "lost",
      questionId: undefined,
      requiresResolution: true,
    },
  ];
  const snapshot = {
    ...state(),
    inbox: items,
    runs: [{ ...running, quietReview }],
  };
  const sections = inbox(snapshot, now + 60_000);
  assert.deepEqual(
    sections.map((s: any) => [s.key, s.label]),
    [
      ["needs", "Needs you · 2"],
      ["quiet", "Quiet · 1"],
      ["unread", "Unread · 1"],
      ["ignored", "Ignored · 1"],
    ],
  );
  const [needs, quiet, unread, ignored] = sections.map((s: any) => s.rows);
  assert.deepEqual(needs[0], {
    key: "n",
    mark: "question",
    title: "Checkout",
    source: { agent: "claude", text: "Claude · shop" },
    text: "Which",
    time: date(now),
    label: `Checkout · Claude · shop · ${date(now, true)} · Which`,
    decide: question,
    open: { subject: "s", entry: "n" },
    actions: [
      {
        key: "ignore",
        label: "Ignore",
        request: { path: "inbox/n/ignore", body: { questionId: "q" } },
      },
      { key: "answer", label: "Answer", primary: true },
    ],
  });
  // Only its conversation can settle a lost worker.
  assert.equal(needs[1].mark, "alert");
  assert.equal(needs[1].decide, undefined);
  assert.deepEqual(needs[1].open, { subject: "s", entry: "lost" });
  assert.deepEqual(needs[1].actions, []);
  assert.equal(unread[0].mark, "unread");
  assert.deepEqual(unread[0].actions, [
    {
      key: "read",
      label: "Mark read",
      request: { path: "inbox/reply/read", body: {} },
    },
  ]);
  // A reminder has an address of its own and says why it is there.
  assert.deepEqual([quiet[0].mark, quiet[0].text], ["quiet", "Check it"]);
  assert.equal(quiet[0].decide, undefined);
  assert.deepEqual(quiet[0].open, { subject: "s", entry: "w" });
  assert.equal(quiet[0].time, date(now));
  assert.equal(quiet[0].actions[0].request.path, "inbox/w/read");
  assert.deepEqual(keys(ignored[0].actions), ["restore"]);
  assert.equal(ignored[0].actions[0].request.path, "inbox/ignored/restore");
  assert.equal(ignored[0].decide, items[1]);
  // Two lines are all that a row has for it.
  assert.equal(ignored[0].text, "Which one?");

  // A date only where the time alone would mislead.
  const later = inbox(snapshot, now + 86_400_000)[0].rows[0];
  assert.equal(later.time, date(now, true));
  const bare = { ...snapshot, inbox: [{ ...items[0], text: undefined }] };
  assert.equal(inbox(bare)[1].rows[0].text, "");
  const confirmation = { ...question, subject: "main", kind: "confirmation" };
  const [console] = inbox({ ...state(), inbox: [confirmation] });
  assert.equal(console.rows[0].source, undefined);
  assert.equal(console.rows[0].actions.at(-1).label, "Review");

  // An older daemon cannot ignore anything. Work without a reminder is in
  // the activity, not here, and an empty inbox has no sections.
  const older = { ...snapshot, features: undefined, runs: [running] };
  const [first, second] = inbox(older);
  assert.deepEqual(keys(first.rows[0].actions), ["answer"]);
  assert.equal(second.key, "unread");
  assert.deepEqual(inbox({ ...older, inbox: [] }), []);
  assert.equal(
    inChinese(() => inbox(snapshot)[0].label),
    "待处理 · 2",
  );
});

test("several unread replies are read one after the other", () => {
  const reply = (id: string) => ({
    ...question,
    id,
    kind: "unread",
    questionId: undefined,
    needs: false,
  });
  const all = (...inboxItems: object[]) =>
    inbox({ ...state(), inbox: inboxItems }).map((s: any) => s.all);
  assert.deepEqual(all(question, reply("a"), reply("b")), [
    undefined,
    {
      label: "Mark all read",
      requests: [
        { path: "inbox/a/read", body: {} },
        { path: "inbox/b/read", body: {} },
      ],
    },
  ]);
  assert.deepEqual(all(reply("a")), [undefined]);
  assert.deepEqual(all(question, { ...question, id: "m" }), [undefined]);
});
