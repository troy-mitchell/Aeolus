import { test } from "node:test";
import assert from "node:assert/strict";
import { inChinese } from "./client-language.ts";
// @ts-expect-error Shared modules run directly without a compilation step.
import { deletable, deletion, HOLD } from "../client/deletion.js";

const now = 1_790_000_000_000;
const state = (change: object = {}): any => ({
  features: { subjects: ["configure", "delete"] },
  subjects: [{ id: "one", title: "Reader", cwd: "/work/reader" }],
  ...change,
});
const removed = state({ subjects: [] });
const preview = (change: object = {}) => ({
  subjectId: "one",
  title: "Reader",
  cwd: "/work/reader",
  waiting: 0,
  sessions: { created: 0, adopted: 0, unsupported: 0, clients: [] },
  worktrees: [],
  stamp: "s1",
  ...change,
});
const clients = [
  { client: "claude", created: 2, adopted: 1, unsupported: 0 },
  { client: "codex", created: 1, adopted: 0, unsupported: 0 },
  { client: "agy", created: 0, adopted: 0, unsupported: 3 },
];
const sessions = { created: 3, adopted: 1, unsupported: 3, clients };
/** A confirmation whose list was on the screen long enough. */
function open(change: object = {}) {
  const form = deletion("one");
  form.loaded(preview(change), now - HOLD);
  return form;
}
const view = (form: any, online = true, at = now) =>
  form.view(state(), online, at);
const lists = (form: any) =>
  view(form).groups.map((g: any) => [
    g.label,
    ...g.rows.flatMap((r: any) => [
      r.text,
      ...(r.items ?? []).map((i: any) => "  " + i.text),
    ]),
  ]);

test("only a conversation that this daemon can delete is offered", () => {
  assert.equal(deletable(state(), "one"), true);
  assert.equal(deletable(state(), "main"), false);
  assert.equal(deletable(state(), "gone"), false);
  const console = { id: "main", title: "Console" };
  assert.equal(deletable(state({ subjects: [console] }), "main"), false);
  for (const features of [undefined, {}, { subjects: ["configure"] }])
    assert.equal(deletable(state({ features }), "one"), false);
});

test("both lists name everything in the order of the terminal", () => {
  assert.deepEqual(lists(open()), [
    ["Will be deleted", "Messages, runs and results"],
    ["Will stay", "Project directory and Git history"],
  ]);
  const form = open({
    waiting: 2,
    sessions,
    worktrees: [{ path: "/state/trees/a", branch: "aeolus/a" }],
  });
  assert.deepEqual(lists(form), [
    [
      "Will be deleted",
      "Messages, runs and results",
      "Waiting messages and questions · 2",
      "Native sessions · Claude 2 · Codex 1",
    ],
    [
      "Will stay",
      "Project directory and Git history",
      "Sessions opened outside Aeolus · Claude 1",
      "Sessions that their client cannot delete · AGY 3",
      "Worktrees with local work",
      "  /state/trees/a · aeolus/a",
    ],
  ]);
  const { title, directory, warning, alert } = view(form);
  assert.deepEqual(
    [title, directory, warning, alert],
    ["Reader", "/work/reader", "This cannot be undone.", undefined],
  );
  assert.deepEqual(
    inChinese(() => lists(form)[0]),
    [
      "将删除",
      "消息、运行记录和结果",
      "等待中的消息和提问 · 2",
      "原生会话 · Claude 2 · Codex 1",
    ],
  );
});

test("sessions opened elsewhere stay unless the user includes them", () => {
  assert.equal(view(open()).adopted, undefined);
  const form = open({ sessions });
  assert.deepEqual(view(form).adopted, {
    label: "Also delete sessions opened outside Aeolus",
    on: false,
    enabled: true,
  });
  form.include(true);
  assert.equal(view(form).adopted.on, true);
  const [gone, kept] = lists(form);
  const external = "Sessions opened outside Aeolus · Claude 1";
  assert.equal(gone.at(-1), external);
  assert(!kept.includes(external));
  assert.deepEqual(form.begin(true, now), {
    path: "subjects/one/delete",
    body: { stamp: "s1", adopted: true },
  });
  // The request on its way names what was chosen before.
  form.include(false);
  assert.deepEqual(
    [view(form).adopted.on, view(form).adopted.enabled],
    [true, false],
  );
});

test("nothing is sent before the list was on the screen for a moment", () => {
  const form = deletion("one");
  assert.equal(form.source, "subjects/one/deletion");
  assert.equal(view(form).loading, "Loading…");
  assert.equal(view(form).title, "Reader");
  assert.equal(form.begin(true, now), undefined);
  form.loaded(preview(), now);
  assert.equal(view(form).loading, undefined);
  assert.deepEqual(
    [view(form).action.enabled, view(form).after],
    [false, now + HOLD],
  );
  assert.equal(form.begin(true, now + HOLD - 1), undefined);
  assert.deepEqual(
    [
      view(form, true, now + HOLD).action.enabled,
      view(form, true, now + HOLD).after,
    ],
    [true, undefined],
  );
  assert.deepEqual(form.begin(true, now + HOLD)?.body, {
    stamp: "s1",
    adopted: false,
  });
  // The second press of a double click.
  assert.equal(form.begin(true, now + HOLD), undefined);
  assert.deepEqual(view(form).action, {
    key: "delete",
    label: "Deleting…",
    enabled: false,
    busy: true,
  });
});

test("a blocked conversation says why and offers another check", () => {
  const reasons = {
    active: "Work is in progress. Stop it before you delete this conversation.",
    uncertain:
      "The outcome of the last work is unknown. Resolve it before you delete this conversation.",
    rotating: "A session rotation is pending. Try again when it has finished.",
    busy: "A worktree operation or another deletion is in progress. Try again.",
    // A newer daemon can have a reason of its own.
    unknown:
      "A worktree operation or another deletion is in progress. Try again.",
  };
  for (const [blocked, text] of Object.entries(reasons)) {
    const form = open({ blocked, sessions });
    const { alert, adopted, warning, action, groups } = view(form);
    assert.equal(alert, text);
    assert.notEqual(
      inChinese(() => view(form).alert),
      text,
    );
    assert.deepEqual(
      [adopted, warning, groups.length],
      [undefined, undefined, 2],
    );
    assert.deepEqual(action, {
      key: "check",
      label: "Check again",
      enabled: true,
      busy: false,
    });
    assert.equal(form.begin(true, now), undefined);
    assert.equal(form.check(), true);
    assert.equal(view(form).loading, "Loading…");
    // One check at a time.
    assert.equal(form.check(), false);
    assert.equal(view(form).action.enabled, false);
  }
});

test("a refusal shows the new list and asks for a new decision", () => {
  const form = open({ sessions });
  form.include(true);
  form.begin(true, now);
  const refused = {
    note: "Error: The conversation changed. Nothing was deleted. Review it again.",
    refused: true,
  };
  const changed =
    "The conversation changed. Nothing was deleted. Review it again.";
  assert.deepEqual(form.settle(state(), refused), { read: true, say: changed });
  assert.deepEqual(
    [view(form).alert, view(form).groups, view(form).loading],
    [changed, [], "Loading…"],
  );
  form.loaded(preview({ sessions, stamp: "s2", waiting: 1 }), now);
  assert.equal(view(form).alert, changed);
  assert.equal(view(form).adopted.on, false);
  // A press that was meant for the list before does not confirm this one.
  assert.equal(form.begin(true, now + 200), undefined);
  assert.deepEqual(form.begin(true, now + HOLD)?.body, {
    stamp: "s2",
    adopted: false,
  });
  form.settle(state(), refused);
  assert.equal(
    inChinese(() => {
      form.settle(state(), refused);
      return view(form).alert;
    }),
    "会话已有变化，未删除任何内容。请重新核对。",
  );
});

test("a lost response keeps the list and the same request", () => {
  const form = open({ sessions });
  const request = form.begin(true, now);
  const lost = { note: "Response not confirmed" };
  const unsure = "Not confirmed. Delete again to repeat the same request.";
  assert.deepEqual(form.settle(state(), lost), { say: unsure });
  assert.deepEqual(
    [view(form).alert, view(form).action.enabled],
    [unsure, true],
  );
  assert.equal(
    view(form, false).alert,
    "Offline. The deletion is not confirmed. Try again after reconnecting.",
  );
  assert.equal(view(form, false).action.enabled, false);
  assert.deepEqual(form.begin(true, now), request);
  form.settle(state(), lost);
  // Another choice is another request.
  form.include(true);
  assert.equal(view(form).alert, undefined);
  assert.equal(form.begin(true, now)?.body.adopted, true);
});

test("the end of the conversation is announced once", () => {
  let form = open();
  // Somebody else deleted or detached it.
  assert.equal(form.ended(), "Conversation removed from the subject list");
  form.begin(true, now);
  // A snapshot can be faster than the answer to the request.
  assert.equal(form.ended(), undefined);
  const done = { done: true, say: "Deleted · Reader" };
  assert.deepEqual(form.settle(removed, { result: { throughSeq: 3 } }), done);
  // The answer was lost, but the conversation is gone.
  form = open();
  form.begin(true, now);
  assert.deepEqual(
    form.settle(removed, { note: "Response not confirmed" }),
    done,
  );
  // Signing out also leaves no conversation and says nothing about this one.
  form = open();
  form.begin(true, now);
  assert.deepEqual(form.settle(removed, {}), {});
  form = open();
  form.begin(true, now);
  form.settle(state(), { note: "Response not confirmed" });
  assert.equal(form.ended(), "Deleted · Reader");
});

test("a list that cannot be read deletes nothing", () => {
  const form = deletion("one");
  for (const answer of [undefined, {}, { stamp: 1 }]) {
    form.loaded(answer, now);
    assert.equal(view(form).alert, "Could not read what would be deleted.");
    assert.equal(view(form).action.key, "check");
    assert.equal(form.begin(true, now + HOLD), undefined);
  }
  form.unread("Error: This conversation is already deleted.");
  assert.equal(view(form).alert, "This conversation is already deleted.");
  form.unread();
  assert.equal(view(form).alert, "Could not read what would be deleted.");
  assert.deepEqual(
    [view(form, false).alert, view(form, false).action.enabled],
    ["Offline. Nothing was deleted.", false],
  );
  assert.equal(open().begin(false, now), undefined);
});
