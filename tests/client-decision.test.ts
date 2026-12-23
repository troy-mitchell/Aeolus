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
    text: "Claude · shop · Question",
  });
  assert.deepEqual([form.choices, form.multiple], [choices, false]);
  assert.equal(form.custom.placeholder, "Or write your own answer…");
  assert.deepEqual(keys(form.actions), ["clarify", "supplement", "send"]);
  assert.equal(form.actions.at(-1).primary, true);
  assert.deepEqual(form.open, { subject: "s", entry: "n" });
  assert.equal(form.key, "n.q");
  assert.equal(open({ form: { choices } }).custom, undefined);
  assert(open().custom);
  // Without its entry a question still has the preview of the inbox.
  assert.equal(open({}, { entries: [] }).prompt, "Which");
  const exchanges = [{ id: "r", answer: "From the console" }];
  assert.equal(open({}, { entries: [], exchanges }).prompt, "From the console");
  assert.equal(
    inChinese(() => open().source.text),
    "Claude · shop · 问题",
  );
});

test("a confirmation is never approved from its preview", () => {
  const confirmation = { kind: "confirmation", subject: "main" };
  const form = open(confirmation);
  assert.deepEqual(
    [form.title, form.source, form.open, form.custom],
    ["Confirm", undefined, undefined, undefined],
  );
  assert.deepEqual(keys(form.actions), ["decline", "approve"]);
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
  form.choose(2);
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
  assert.equal(send(), undefined);
  form.choose(0);
  form.choose(2);
  assert.deepEqual(begin("supplement"), {
    path: "inbox/n/answer",
    body: { questionId: "q", text: " Neither ", mode: "supplement" },
  });
  form.write(" \n");
  assert.equal(send(), undefined);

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

test("the inbox groups what needs an answer, a look or nothing", () => {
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
    question,
    {
      ...question,
      id: "lost",
      questionId: undefined,
      requiresResolution: true,
    },
    {
      ...question,
      id: "reply",
      kind: "unread",
      questionId: undefined,
      needs: false,
    },
    { ...question, id: "ignored", muted: true, text: " Which\n\n one? " },
  ];
  const snapshot = {
    ...state(),
    inbox: items,
    runs: [{ ...running, quietReview }],
  };
  const sections = inbox(snapshot);
  assert.deepEqual(
    sections.map((s: any) => s.label),
    ["Needs you · 2", "Unread · 1", "Running · 1", "Ignored · 1"],
  );
  const [needs, unread, active, ignored] = sections.map((s: any) => s.rows);
  assert.equal(needs[0].decide, items[0]);
  assert.equal(needs[0].title, "Checkout");
  assert.equal(needs[0].time, date(now, true));
  assert.deepEqual(needs[0].actions, [
    { key: "open", label: "Open" },
    {
      key: "ignore",
      label: "Ignore",
      request: { path: "inbox/n/ignore", body: { questionId: "q" } },
    },
  ]);
  // Only its conversation can settle a lost worker.
  assert.equal(needs[1].decide, undefined);
  assert.deepEqual(needs[1].open, { subject: "s", entry: "lost" });
  assert.deepEqual(needs[1].actions, []);
  assert.deepEqual(unread[0].actions, [
    {
      key: "read",
      label: "Mark read",
      request: { path: "inbox/reply/read", body: {} },
    },
  ]);
  assert.equal(active[0].decide, undefined);
  assert.equal(active[0].reminder, "Quiet · Check it");
  assert.deepEqual(active[0].open, { subject: "s", entry: "w" });
  assert.equal(active[0].actions[0].request.path, "inbox/w/read");
  assert.equal(ignored[0].actions[1].request.path, "inbox/ignored/restore");
  // Two lines are all that a row has for it.
  assert.equal(ignored[0].text, "Which one?");

  const bare = { ...snapshot, inbox: [{ ...items[2], text: undefined }] };
  assert.equal(inbox(bare)[1].rows[0].text, "");

  // An older daemon cannot ignore anything. A turn without a reminder has
  // no action of its own.
  const older = { ...snapshot, features: undefined, runs: [running] };
  const [first, , third] = inbox(older);
  assert.deepEqual(keys(first.rows[0].actions), ["open"]);
  assert.deepEqual(third.rows[0].actions, []);
  assert.equal(third.rows[0].reminder, undefined);
  assert.deepEqual(third.rows[0].open, { subject: "s", entry: "r" });

  const none = inbox({ ...state(), inbox: [] });
  assert.deepEqual(
    none.map((s: any) => [s.key, s.label, s.empty]),
    [
      ["needs", "Needs you · 0", "No pending items"],
      ["unread", "Unread · 0", "No unread replies"],
      ["running", "Running · 0", "No active work"],
    ],
  );
  assert.equal(sections[0].empty, undefined);
  assert.equal(
    inChinese(() => inbox(snapshot)[0].label),
    "待处理 · 2",
  );
});
