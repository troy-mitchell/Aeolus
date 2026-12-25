import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { dirname } from "node:path";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { consoleFixture, call, project } from "./console-fixture.ts";
import { setup, calls } from "./fixture.ts";
import { router } from "./router-fixture.ts";
import type { NativeSession } from "../src/contracts/session.ts";
import type { Exchange } from "../src/core/db.ts";
import type { Inference, ModelRequest } from "../src/contracts/model.ts";
import { history } from "../src/modules/sessions/work.ts";
const { Architects } = await import("../src/modules/architects/index.ts");
const { Router } = await import("../src/modules/mainstage/router.ts");
const { compile, requestText } =
  await import("../src/modules/mainstage/compiler.ts");
const { select, rotate, finish } =
  await import("../src/modules/sessions/index.ts");
const { artifacts, forget } = await import("../src/core/cleanup.ts");
const { discover, attach } =
  await import("../src/modules/sessions/external.ts");
const { browserState } = await import("../src/server/browser-state.ts");

function synthetic(
  t: TestContext,
  route?: (req: ModelRequest, exchangeId: string) => Inference,
) {
  const cfg = { architect: { adapter: "claude", enabled: ["claude"] } };
  const catalog = new Architects();
  const client = catalog.get("claude").sessions!;
  const all: NativeSession[] = [1, 2].map((n) => ({
    id: crypto.randomUUID(),
    title: "Task " + n,
    updatedAt: n,
    revision: "snapshot",
    messages: [
      { role: "user", text: "Original goal " + n },
      { role: "assistant", text: "Previous result " + n },
    ],
  }));
  const lookups = t.mock.method(
    client,
    "find",
    async (_scope: unknown, session?: string) =>
      all.filter((i) => !session || i.id === session),
  );
  const f = consoleFixture(
    t,
    (req, exchangeId) => {
      if (req.kind === "title") return { text: "Original task" };
      if (route && !req.text.startsWith("Find Claude history in "))
        return route(req, exchangeId);
      if (req.text === "Continue") {
        const { focus } = JSON.parse(req.history.split("\n").at(-1)!);
        return call("dispatch_to_subject", { exchangeId, subjectId: focus });
      }
      if (req.text === "General help") return { text: "General answer." };
      const adapter = req.text.includes("Codex") ? "codex" : "claude";
      return call("find_sessions", { exchangeId, adapter, cwd: project });
    },
    cfg,
  );
  const find = () => f.ask("Find Claude history in " + project);
  return { f, all, lookups, find, catalog };
}
test("an omitted adapter cannot broaden a scoped native lookup", async (t) => {
  const f = consoleFixture(t, (_, exchangeId) =>
    call("find_sessions", { exchangeId, cwd: project }),
  );
  const catalog = new Architects();
  const calls = catalog
    .ids()
    .filter((id) => catalog.get(id).sessions)
    .map((id) =>
      t.mock.method(catalog.get(id).sessions!, "find", async () => []),
    );
  await f.ask("Find my Claude session in " + project);
  assert.deepEqual(
    calls.map((c) => c.mock.callCount()),
    [1, 0],
  );
  assert.equal(
    (await f.ask("Find my agy session in " + project)).kind,
    "failed",
  );
  assert.deepEqual(
    calls.map((c) => c.mock.callCount()),
    [1, 0],
  );
  await f.ask("Find sessions in " + project);
  assert.deepEqual(
    calls.map((c) => c.mock.callCount()),
    [2, 1],
  );
});

test("an on-demand search keeps candidates private until selection and explicit confirmation", async (t) => {
  const { f, find, all, lookups } = synthetic(t);
  await f.ask("General help");
  f.db.snapshot();
  f.stage.tick();
  f.restart();
  assert.equal(lookups.mock.callCount(), 0);
  assert.equal((await f.ask("Find Claude history")).kind, "failed");
  assert.equal((await f.ask("Find in " + project)).kind, "failed");
  assert.equal(
    (await f.ask("Find Codex history in " + project)).kind,
    "failed",
  );
  assert.equal(lookups.mock.callCount(), 0);
  const q = await find();
  assert.equal(q.kind, "choose");
  const snap = f.db.snapshot();
  assert.deepEqual(snap.subjects, []);
  assert(!JSON.stringify(snap).includes("Previous result"));
  const item = snap.inbox.at(-1)!;
  assert.equal(item.form!.choices.length, 2);
  assert.match(item.form!.choices[0], /Task 2/);
  assert.throws(() => f.answer(item, { decision: "approve" }), /Select/);
  const { exchangeId } = f.answer(item, { choices: [1] });
  const approval = f.db.snapshot().inbox.at(-1)!;
  assert.equal(approval.kind, "confirmation");
  assert.equal(approval.source, exchangeId);
  assert.match(approval.text, new RegExp(all[0].id));
  assert.equal(f.db.snapshot().subjects.length, 0);
  assert.equal(lookups.mock.callCount(), 1);
  f.restart();
  const accepted = f.answer(approval, { decision: "approve" });
  assert.throws(() => f.answer(approval, { decision: "approve" }), /unknown/);
  assert(!JSON.stringify(f.db.snapshot().exchanges).includes("revision"));
  const result = await f.done(accepted.exchangeId!);
  assert.equal(result.kind, "managed", result.answer);
  assert.equal(lookups.mock.callCount(), 2);
  assert.equal(f.db.active().length, 0);
  const s = f.db.subject(result.subject!);
  assert.equal(s.session, all[0].id);
  assert.equal(s.firstResume, true);
  assert.equal(s.resume, true);
  assert.equal(s.through, 2);
  assert.deepEqual(
    history(f.db, s.id).map((i) => i.text),
    ["Original goal 1", "Previous result 1"],
  );
  assert(!JSON.stringify(f.db.snapshot()).includes(all[1].id));
  const follow = await f.ask("Continue");
  assert.equal(follow.subject, s.id);
  assert.equal(f.db.run(follow.run!).text, "Continue");
  assert(!f.requests.at(-1)!.history.includes("Previous result"));
  assert(!f.requests.at(-1)!.history.includes(all[0].id));
  assert.equal(lookups.mock.callCount(), 2);
});

function managedSession(t: TestContext) {
  const state = synthetic(t);
  const { f, all, catalog } = state;
  const native = all[0];
  const subject = attach(f.db, f.cfg, {
    candidate: {
      ...native,
      adapter: "claude",
      profile: catalog.get("claude").sessions!.profile(),
      cwd: project,
      key: project,
      title: "Compiler work",
    },
    messages: native.messages!,
  });
  subject.naming = "manual";
  f.db.put("subjects", subject);
  return { ...state, native, subject };
}

test("a lookup from a fresh console links the existing subject and forwards only the next request", async (t) => {
  const { f, all, native, subject, find, lookups } = managedSession(t);
  all.pop();
  all.push(native);
  f.restart();
  assert.equal(f.db.snapshot().exchanges.length, 0);
  const before = history(f.db, subject.id);
  const found = await find();
  assert.equal(found.kind, "managed", found.answer);
  assert.equal(found.subject, subject.id);
  assert.match(found.answer!, /Already managed/);
  assert(found.answer!.includes(subject.title));
  assert(!found.answer!.includes(native.id));
  assert(!found.answer!.includes(native.title));
  assert.deepEqual(history(f.db, subject.id), before);
  assert.equal(f.db.snapshot().subjects.length, 1);
  assert.equal(f.db.snapshot().runs.length, 0);
  assert.equal(f.db.snapshot().inbox.at(-1)!.kind, "unread");
  assert.equal(lookups.mock.callCount(), 1);
  assert.equal(lookups.mock.calls[0].arguments[1], undefined);
  f.restart();
  const next = await f.ask("Continue");
  assert.equal(next.subject, subject.id);
  assert.equal(f.db.run(next.run!).text, "Continue");
  assert.equal(f.db.subject(subject.id).session, native.id);
  assert(!f.requests.at(-1)!.history.includes(native.id));
  assert(!f.requests.at(-1)!.history.includes("Previous result"));
  assert.equal(lookups.mock.callCount(), 1);
});

test("mixed lookup choices keep managed navigation separate from external adoption", async (t) => {
  const { f, all, native, subject, find, lookups } = managedSession(t);
  const menu = async () => {
    const result = await find();
    assert.equal(result.kind, "choose");
    assert(!result.subject);
    const item = f.db.snapshot().inbox.find((i) => i.source === result.id)!;
    const [external, managed] = item.form!.choices;
    assert.match(external, /^External/);
    assert(external.includes(all[1].id));
    assert.match(managed, /^Managed/);
    assert(managed.includes(subject.title) && managed.includes(subject.id));
    assert(!managed.includes(native.id));
    return item;
  };
  const first = await menu();
  f.restart();
  const linked = await f.done(f.answer(first, { choices: [1] }).exchangeId!);
  assert.equal(linked.kind, "managed");
  assert.equal(linked.subject, subject.id);
  assert.throws(() => f.answer(first, { choices: [1] }), /unknown/);
  const other = await menu();
  const preview = await f.done(f.answer(other, { choices: [0] }).exchangeId!);
  assert.equal(preview.kind, "confirm");
  assert(preview.answer!.includes(all[1].id));
  assert.equal(f.db.snapshot().subjects.length, 1);
  assert.equal(f.db.snapshot().runs.length, 0);
  assert.equal(lookups.mock.callCount(), 2);
});

test("a same-directory match cannot substitute for a visible native binding", async (t) => {
  const { f, all, subject, find } = managedSession(t);
  all.pop();
  for (const changed of [
    { detached: true },
    { removing: "pending" },
    { resume: false },
    { cwd: project + "/another" },
    { key: "/another" },
    { profile: "another" },
  ]) {
    f.db.put("subjects", { ...subject, ...changed });
    const hidden = await find();
    assert(!hidden.subject);
    assert.match(hidden.answer!, /No eligible/);
    assert(!hidden.answer!.includes(subject.title));
  }
  f.db.put("subjects", subject);
  all.length = 0;
  assert.match((await find()).answer!, /No eligible/);
  assert.equal(f.db.snapshot().runs.length, 0);
});

test("a stale managed choice cannot link a renamed, detached or replaced subject", async (t) => {
  const { f, subject, find, catalog } = managedSession(t);
  const x = await find();
  const menu = f.db.snapshot().inbox.find((i) => i.source === x.id)!;
  const choose = () => f.answer(menu, { choices: [1] });
  for (const changed of [
    { title: "Changed" },
    { detached: true },
    { session: crypto.randomUUID() },
  ]) {
    f.db.put("subjects", { ...subject, ...changed });
    assert.throws(choose, /conversation changed/);
  }
  f.db.put("subjects", subject);
  const profile = t.mock.method(
    catalog.get("claude").sessions!,
    "profile",
    () => "another",
  );
  assert.throws(choose, /conversation changed/);
  profile.mock.restore();
  f.cfg.architect!.enabled = ["codex"];
  assert.throws(choose, /conversation changed/);
  f.cfg.architect!.enabled = ["claude"];
  f.db.db.prepare("DELETE FROM subjects WHERE id=?").run(subject.id);
  f.db.put("subjects", { ...subject, id: crypto.randomUUID() });
  assert.throws(choose, /conversation changed/);
  assert.equal(f.db.snapshot().inbox[0].id, menu.id);
  assert.equal(f.db.snapshot().exchanges.length, 1);
  assert.equal(f.db.snapshot().runs.length, 0);
});

test("a busy session is reviewable and can be adopted only after it closes", async (t) => {
  const { f, all, find, lookups } = synthetic(t);
  all.pop();
  const target = all[0];
  target.activity = { status: "busy", terminal: "sample:3.1" };
  const preview = await find();
  assert.equal(preview.kind, "confirm");
  assert.match(preview.answer!, /Status\s+Busy/);
  assert.match(preview.answer!, /Terminal\s+sample:3\.1/);
  assert.match(preview.answer!, /Close .* before confirming/);
  assert(preview.answer!.includes(target.id));
  assert.equal(f.db.snapshot().subjects.length, 0);
  assert.equal(f.db.snapshot().runs.length, 0);
  assert.equal(lookups.mock.callCount(), 1);
  const item = f.db.snapshot().inbox[0];
  await f.ask("General help");
  assert(!f.requests.at(-1)!.history.includes("sample:3.1"));
  assert(!f.requests.at(-1)!.history.includes(target.id));
  f.restart();
  assert.equal(lookups.mock.callCount(), 1);
  delete target.activity;
  const result = await f.done(
    f.answer(item, { decision: "approve" }).exchangeId!,
  );
  assert.equal(result.kind, "managed", result.answer);
  assert.equal(f.db.subject(result.subject!).session, target.id);
  assert.equal(lookups.mock.callCount(), 2);
  assert.equal(f.db.snapshot().runs.length, 0);
});

test("a client that appends on exit requires fresh approval for that ID without another model call", async (t) => {
  const { f, all, find, lookups } = synthetic(t);
  all.pop();
  const target = all[0];
  target.activity = { status: "open", terminal: "sample:3.1" };
  await find();
  const first = f.db.snapshot().inbox[0];
  delete target.activity;
  target.revision = "after exit";
  target.updatedAt = 300000;
  target.title = "Updated title";
  const stale = await f.done(
    f.answer(first, { decision: "approve" }).exchangeId!,
  );
  assert.equal(stale.kind, "confirm", stale.answer);
  const renewed = f.db.snapshot().inbox[0];
  assert.notEqual(renewed.id, first.id);
  assert(renewed.text.includes(target.id));
  assert.match(renewed.text, /Session changed/);
  assert.match(renewed.text, /Updated title/);
  assert(!renewed.text.includes("sample:3.1"));
  assert.equal(f.db.snapshot().subjects.length, 0);
  assert(!JSON.stringify(f.db.snapshot()).includes("Previous result"));
  assert.throws(() => f.answer(first, { decision: "approve" }), /unknown/);
  f.restart();
  const adopted = await f.done(
    f.answer(renewed, { decision: "approve" }).exchangeId!,
  );
  assert.equal(adopted.kind, "managed");
  assert.equal(f.db.subject(adopted.subject!).session, target.id);
  assert.equal(f.requests.length, 1);
  assert.deepEqual(
    lookups.mock.calls.map((c) => c.arguments[1]),
    [undefined, target.id, target.id],
  );
});

test("refresh cannot substitute another session or expose incomplete evidence", async (t) => {
  const { f, all, find, lookups } = synthetic(t);
  const other = all.pop()!;
  const session = { ...all[0], revision: "new" };
  all[0].activity = { status: "open" };
  for (const response of [
    [],
    [other],
    [session, other],
    [{ ...session, revision: "" }],
    [{ ...session, messages: [] }],
  ]) {
    await find();
    const approval = f.db.snapshot().inbox.at(-1)!;
    lookups.mock.mockImplementationOnce(async () => response);
    const result = await f.done(
      f.answer(approval, { decision: "approve" }).exchangeId!,
    );
    assert.equal(result.kind, "failed", result.answer);
    assert(!f.db.snapshot().inbox.some((i) => i.kind === "confirmation"));
    assert.equal(f.db.snapshot().subjects.length, 0);
  }
  assert(!JSON.stringify(f.db.snapshot()).includes(other.id));
});

test("a mixed list labels the open client and rechecks it after selection", async (t) => {
  const { f, all, find, lookups } = synthetic(t);
  all[1].activity = { status: "open" };
  const preview = await find();
  assert.equal(preview.kind, "choose");
  const item = f.db.snapshot().inbox[0];
  const [open, closed] = item.form!.choices;
  assert.match(open, /Open/);
  assert(!closed.includes("Open"));
  f.answer(item, { choices: [0] });
  const approval = f.db.snapshot().inbox[0];
  assert.match(approval.text, /Status\s+Open/);
  assert(!approval.text.includes("Terminal"));
  assert.equal((await find()).kind, "status");
  assert.equal(lookups.mock.callCount(), 1);
  assert.equal(f.db.snapshot().inbox[0].id, approval.id);
  const blocked = await f.done(
    f.answer(approval, { decision: "approve" }).exchangeId!,
  );
  assert.equal(blocked.kind, "confirm");
  assert.match(blocked.answer!, /Open/);
  assert.match(blocked.answer!, /Close the other client/);
  assert.equal(f.db.snapshot().inbox[0].source, blocked.id);
  assert.equal(f.db.snapshot().subjects.length, 0);
  assert.equal(f.db.snapshot().runs.length, 0);
  assert(!JSON.stringify(f.db.snapshot()).includes("Previous result"));
});

test("a new writer blocks an earlier preview and an empty result gives no activity advice", async (t) => {
  const { f, all, find } = synthetic(t);
  all.pop();
  await find();
  const approval = f.db.snapshot().inbox[0];
  all[0].activity = { status: "busy" };
  const result = await f.done(
    f.answer(approval, { decision: "approve" }).exchangeId!,
  );
  assert.equal(result.kind, "confirm");
  assert.match(result.answer!, /Busy/);
  assert.equal(f.db.snapshot().subjects.length, 0);
  all.pop();
  assert.equal(
    (await f.ask("Find Claude history in " + project + " again")).answer,
    "No eligible external sessions found.",
  );
});

test("an open selection suspends the previous project, but explicit independent work can proceed", async (t) => {
  let previous: string;
  const { f, find, all } = synthetic(t, (req, exchangeId) => {
    if (req.text.startsWith("Review "))
      return call("dispatch_to_subject", {
        exchangeId,
        newTopic: { title: "Separate work", cwd: req.text.slice(7) },
      });
    if (req.text === "Go ahead")
      return call("dispatch_to_subject", { exchangeId, subjectId: previous });
    return call("continue_adoption", {
      exchangeId,
      work: "current",
      clientClosed: false,
    });
  });
  all.pop();
  all[0].activity = { status: "open" };
  previous = (await f.ask("Review /tmp")).subject!;
  await find();
  const suspended = await f.ask("Go ahead");
  assert.equal(suspended.kind, "status");
  assert.match(suspended.answer!, /pending/);
  const hints = JSON.parse(f.requests.at(-1)!.history.split("\n").at(-1)!);
  assert(!hints.focus && !hints.recentSubjectIds);
  assert.equal(f.db.snapshot().runs.length, 1);
  assert.equal((await f.ask("Use " + previous + " instead")).kind, "failed");
  const task = await f.ask(
    "That one in " + project + ". Investigate the details panel.",
  );
  assert.equal(task.kind, "confirm");
  const other = await f.ask("Review /var");
  assert.equal(other.kind, "dispatch");
  assert.equal(f.db.subject(other.subject!).cwd, "/var");
  assert(f.db.snapshot().inbox.some((n) => n.source === task.id));
});

test("the adoption tool is absent until the user has one specific selection", async (t) => {
  const { f, find } = synthetic(t, (_, exchangeId) =>
    call("continue_adoption", {
      exchangeId,
      work: "saved",
      clientClosed: true,
    }),
  );
  const choices = await find();
  assert.equal(choices.kind, "choose");
  assert.equal((await f.ask("It is closed.")).kind, "failed");
  assert(!f.requests.at(-1)!.tools.some((t) => t.name === "continue_adoption"));
  const question = f.db.snapshot().inbox.find((n) => n.source === choices.id)!;
  f.answer(question, { choices: [1] });
  assert.equal((await f.ask("I'll close it.")).kind, "status");
  assert(f.requests.at(-1)!.tools.some((t) => t.name === "continue_adoption"));
  await f.ask("Find Claude history in " + project + " again");
  assert.equal((await f.ask("It has exited.")).kind, "failed");
  assert.equal(f.db.snapshot().subjects.length, 0);
  assert.equal(f.db.snapshot().runs.length, 0);
});

function conversation(t: TestContext) {
  const replies = {
    request: { work: "current", clientClosed: false },
    waiting: { work: "none", clientClosed: false },
    closed: { work: "saved", clientClosed: true },
    combined: { work: "current", clientClosed: true },
  };
  let proposal: object = replies.request;
  const state = synthetic(t, (req, exchangeId) => {
    if (req.text === "Explain a stack")
      return { text: "An ordered collection." };
    return call("continue_adoption", { exchangeId, ...proposal });
  });
  state.all.pop();
  const target = state.all[0];
  target.activity = { status: "open", terminal: "example:2.3" };
  target.backing = { id: "original", size: 20 };
  const reply = (
    value: keyof typeof replies,
    text: string,
    taskText?: string,
  ) => {
    proposal = {
      ...replies[value],
      ...(taskText === undefined ? {} : { taskText }),
    };
    return state.f.ask(text);
  };
  const hint = () =>
    JSON.parse(
      state.f.requests
        .filter((r) => r.kind === "turn")
        .at(-1)!
        .history.split("\n")
        .at(-1)!,
    );
  return { ...state, target, reply, hint };
}

test("a repeated lookup cannot become the task, even when the model mistakes it for work", async (t) => {
  const lookup =
    "Can you use my existing Claude conversation in " + project + "?";
  const task = "What is the current state of the import?";
  const { f, all, lookups } = synthetic(t, (req, exchangeId) => {
    if (!req.tools.some((tool) => tool.name === "continue_adoption"))
      return call("find_sessions", {
        exchangeId,
        adapter: "claude",
        cwd: project,
      });
    return call("continue_adoption", {
      exchangeId,
      work: "current",
      clientClosed: req.text !== lookup,
      ...(req.text === lookup ? {} : { taskText: task }),
    });
  });
  all.pop();
  all[0].activity = { status: "open" };
  const selected = await f.ask(lookup);
  const other = f.stage.accept("An earlier issue needs a project.");
  f.stage.save(f.db.get("exchanges", other.exchangeId), {
    kind: "clarify",
    clarify: "project",
    sources: [other.exchangeId],
    answer: "Which directory?",
  });
  const repeated = await f.ask(lookup);
  assert.equal(repeated.kind, "status");
  assert(f.db.snapshot().inbox.some((n) => n.source === selected.id));
  assert.equal(lookups.mock.callCount(), 1);
  f.restart();
  delete all[0].activity;
  const dispatched = await f.ask(
    "Yes. " + task + " The original client has closed.",
  );
  assert.deepEqual(dispatched.sources, [dispatched.id]);
  assert.equal(f.db.subject(dispatched.subject!).session, all[0].id);
  assert.equal(f.db.run(dispatched.run!).text, task);
  assert(dispatched.answer!.endsWith("\n\nRequest · " + task));
  assert(!dispatched.answer!.includes(lookup));
  assert.equal(f.db.snapshot().runs.length, 1);
  assert.deepEqual(
    f.db.snapshot().inbox.map((n) => n.source),
    [other.exchangeId],
  );
});

test("an availability question cannot replace a saved request after a restart", async (t) => {
  const { f, find, target, reply, hint, lookups } = conversation(t);
  const original = await find();
  const saved = await reply("request", "Explain the sorting failure.");
  f.restart();
  assert.equal((await find()).kind, "status");
  assert.equal(
    (await reply("waiting", "Can you actually connect to that conversation?"))
      .kind,
    "status",
  );
  assert.equal(hint().pendingAdoption.lookupTurn, original.seq);
  assert.equal(hint().pendingAdoption.savedRequest, saved.text);
  assert.equal(lookups.mock.callCount(), 1);
  delete target.activity;
  const result = await reply("closed", "It is closed now.");
  assert.deepEqual(result.sources, [saved.id]);
  assert.equal(f.db.run(result.run!).text, saved.text);
});

test("new work in a closure report takes precedence and stays exact through a second client check", async (t) => {
  const { f, find, target, reply, hint } = conversation(t);
  await find();
  await reply("request", "Rewrite the importer.");
  const task = "Explain the progress on the 📊 export. Do not change anything.";
  const mixed = await reply("combined", "It has exited ✅. " + task, task);
  assert.equal(mixed.kind, "confirm");
  assert(mixed.answer!.includes(task));
  assert(!mixed.answer!.includes("It has exited."));
  assert(!mixed.answer!.includes("Rewrite"));
  assert.equal(f.db.snapshot().runs.length, 0);
  f.restart();
  delete target.activity;
  const sent = await reply("closed", "The client has quit now.");
  assert.equal(hint().pendingAdoption.savedRequest, task);
  assert.deepEqual(sent.sources, [mixed.id]);
  assert.equal(f.db.run(sent.run!).text, task);
  assert.equal(f.db.snapshot().runs.length, 1);
});

for (const [work, message, request] of [
  ["saved", "It is closed now.", "Explain the sorting failure."],
  ["combined", "Closed. Name the slow step.", "Name the slow step."],
] as const)
  test(`every client learns that a note previews the ${work} request`, async (t) => {
    const { f, find, target, reply } = conversation(t);
    await find();
    if (work === "saved") await reply("request", request);
    const read = browserState(f.dispatcher);
    const { revision } = read("");
    delete target.activity;
    const sent =
      work === "saved"
        ? await reply("closed", message)
        : await reply("combined", message, request);
    assert.equal(f.db.run(sent.run!).text, request);
    assert(sent.answer!.endsWith("\n\nRequest · " + request));
    const { patch } = JSON.parse(JSON.stringify(read(revision)));
    const at = f.db.snapshot().exchanges.length - 1;
    assert.equal(patch.exchanges.edits.at(-1)[0], at);
    assert.equal(patch.exchanges.edits.at(-1)[1].previewsRequest, true);
    const marked = () => {
      const all = f.db.snapshot().exchanges;
      const app = JSON.parse(JSON.stringify(browserState(f.dispatcher)("")));
      assert.deepEqual(
        app.state.exchanges.map((x: Exchange) => x.previewsRequest),
        all.map((x) => x.previewsRequest),
      );
      return all.flatMap((x) => ("previewsRequest" in x ? x : []));
    };
    // Only this one, and a restart does not forget it.
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(
        marked().map((x) => [x.id, x.previewsRequest]),
        [[sent.id, true]],
      );
      f.restart();
    }
  });

test("a note previews no request when the project got other text or none", async (t) => {
  let replyTo: string | undefined;
  const { f, all, find } = synthetic(t, ({ text }, exchangeId) =>
    call("dispatch_to_subject", {
      exchangeId,
      replyTo,
      newTopic: { title: "Build", cwd: replyTo && text },
    }),
  );
  // The request and the directory for it arrive in two messages.
  const asked = await f.ask("Explain the build.");
  assert.equal(asked.clarify, "project");
  replyTo = asked.id;
  const sent = await f.ask(project);
  assert.equal(sent.kind, "dispatch");
  assert.deepEqual(sent.sources, [asked.id, sent.id]);
  assert.notEqual(f.db.run(sent.run!).text, sent.text);
  // An adoption without a request sends nothing.
  all.pop();
  await find();
  const linked = await f.done(
    f.answer(
      f.db.snapshot().inbox.find((n) => n.kind === "confirmation")!,
      { decision: "approve" },
    ).exchangeId!,
  );
  assert.equal(linked.kind, "managed");
  for (const x of f.db.all<Exchange>("exchanges"))
    assert(!("previewsRequest" in x), x.text);
});

test("an updated preview retains only the verified work when the user approves manually", async (t) => {
  const { f, find, target, reply } = conversation(t);
  await find();
  delete target.activity;
  target.revision = "replaced";
  target.backing = { id: "replacement", size: 50 };
  const task = "Report the known failures.";
  const mixed = await reply("combined", "Done. " + task, task);
  assert.match(mixed.answer!, /Session changed/);
  assert(!mixed.answer!.includes("Done."));
  f.restart();
  const sent = await f.done(
    f.answer(f.db.snapshot().inbox[0], { decision: "approve" }).exchangeId!,
  );
  assert.deepEqual(sent.sources, [mixed.id]);
  assert.equal(f.db.run(sent.run!).text, task);
});

test("a closure report cannot send fabricated, missing or ambiguous project text", async (t) => {
  const { f, find, reply, lookups } = conversation(t);
  const lookup = await find();
  const saved = await reply("request", "Explain the build.");
  const repeated = await reply(
    "combined",
    "It is closed. " + lookup.text,
    lookup.text,
  );
  assert.equal(repeated.kind, "status");
  assert.match(repeated.answer!, /Nothing was sent/);
  const text = "Done. Inspect the tests. Inspect the tests.";
  for (const invalid of [
    undefined,
    "  ",
    "Change the files.",
    text,
    "Inspect the tests.",
  ]) {
    const failed = await reply("combined", text, invalid);
    assert.match(failed.answer!, /Nothing was sent/);
  }
  assert.equal((await reply("closed", text, "Inspect")).kind, "failed");
  assert.throws(
    () => compile(f.db, [saved.id, saved.id], undefined, undefined, [0, 3]),
    /one console turn/,
  );
  assert.throws(
    () => compile(f.db, [saved.id], lookup.id, undefined, [0, 3]),
    /one console turn/,
  );
  assert.throws(
    () => compile(f.db, [saved.id], undefined, ["extra"], [0, 3]),
    /one console turn/,
  );
  assert.equal(lookups.mock.callCount(), 1);
  assert.equal(f.db.snapshot().runs.length, 0);
  assert.equal(
    f.db.snapshot().inbox.find((n) => n.kind === "confirmation")!.source,
    saved.id,
  );
});

test("saved request offsets reject malformed ranges and split Unicode characters", () => {
  const text = "Check this.";
  for (const range of [
    [],
    [0, 1, 2],
    [-1, 3],
    [0.5, 1],
    [2, text.length + 1],
    [2, 2],
    [5, 6],
  ])
    assert.throws(
      () => requestText(text, range as [number, number]),
      /Invalid saved request/,
    );
  assert.throws(() => requestText("📊", [0, 1]), /Invalid saved request/);
});

test("older previews retain real work but cannot release a replay of the lookup", async (t) => {
  const { f, find, target, reply, lookups } = conversation(t);
  const legacy = () => {
    f.db.db.exec("UPDATE inbox SET body=json_remove(body,'$.action.lookupId')");
    f.restart();
  };
  const lookup = await find();
  legacy();
  assert.equal((await find()).kind, "status");
  const saved = await reply("request", "Check the import.");
  legacy();
  f.db.put("exchanges", { ...saved, text: lookup.text });
  delete target.activity;
  const repeated = await reply("closed", "I closed it.");
  assert.equal(repeated.kind, "status");
  assert.equal(lookups.mock.callCount(), 1);
  assert.equal(f.db.snapshot().runs.length, 0);
  f.db.put("exchanges", saved);
  const delivered = await reply("closed", "The client has closed.");
  assert.equal(f.db.run(delivered.run!).text, saved.text);
});

test("a reply uses only selections preceding it and accepts the same home-relative project", async (t) => {
  const { f, find, reply } = conversation(t);
  const home = process.env.HOME;
  process.env.HOME = dirname(project);
  t.after(() => {
    if (home === undefined) delete process.env.HOME;
    else process.env.HOME = home;
  });
  const selection = await find();
  const first = new Router(f.db, selection);
  assert(!first.adoption);
  assert.throws(
    () =>
      first.resolve({
        name: "continue_adoption",
        exchangeId: selection.id,
        work: "saved",
        clientClosed: true,
      }),
    /No unique pending session/,
  );
  const saved = await reply(
    "request",
    "That one in ~/project. Investigate the failed export.",
  );
  assert.equal(saved.kind, "confirm", saved.answer);
  const before = await reply("waiting", "How do I end the original session?");
  await f.ask("Find Claude history in " + project + " again");
  assert.equal(new Router(f.db, before).adoption?.request?.id, saved.id);
  assert.equal(f.db.snapshot().runs.length, 0);
});

test("a missing source cannot authorize work or substitute another console message", async (t) => {
  const { f, target, find, reply, lookups } = conversation(t);
  await find();
  const saved = await reply("request", "Look into the failed export.");
  await reply("closed", "I closed the other window.");
  f.db.db.prepare("DELETE FROM exchanges WHERE id=?").run(saved.id);
  delete target.activity;
  const result = await reply("closed", "I have quit the client.");
  assert.equal(result.kind, "failed");
  assert(!f.requests.at(-1)!.tools.some((t) => t.name === "continue_adoption"));
  assert.equal(lookups.mock.callCount(), 2);
  assert.equal(f.db.snapshot().runs.length, 0);
});

test("a problem report stays with the selected external session across a restart and a premature closure report", async (t) => {
  const { f, target, find, reply, lookups, hint } = conversation(t);
  const preview = await find();
  const old = f.db.snapshot().inbox[0];
  const task =
    "Right, that one. After a hard refresh I can't expand the rows anymore. Why?";
  const saved = await reply("request", task);
  assert.equal(saved.kind, "confirm", saved.answer);
  assert.equal(hint().pendingAdoption.selectionTurn, preview.seq);
  assert.equal(hint().pendingAdoption.activity, "open");
  assert.match(saved.answer!, /Close the other client first/);
  assert(saved.answer!.includes(task));
  assert(!saved.answer!.includes("directory"));
  assert.equal(f.db.snapshot().inbox.length, 1);
  assert.throws(() => f.answer(old, { decision: "approve" }), /unknown/);
  assert.equal((await f.ask("Explain a stack")).kind, "direct");
  assert.equal(
    (await reply("waiting", "It is still running, should I wait?")).kind,
    "status",
  );
  assert.equal(hint().pendingAdoption.savedRequest, task);
  assert.equal(lookups.mock.callCount(), 1);
  assert.equal(f.db.snapshot().runs.length, 0);
  f.restart();
  target.activity = { status: "busy" };
  const blocked = await reply("closed", "Done, you can continue now.");
  assert.equal(blocked.kind, "confirm", blocked.answer);
  assert.match(blocked.answer!, /Busy/);
  assert(blocked.answer!.includes(task));
  assert.equal(f.db.snapshot().subjects.length, 0);
  assert.equal(f.db.snapshot().runs.length, 0);
  const retry = f.db.snapshot().inbox.find((n) => n.source === blocked.id)!;
  f.restart();
  delete target.activity;
  target.backing = { id: "original", size: 36 };
  target.revision = "exit records";
  target.updatedAt++;
  const done = await reply("closed", "The terminal has exited.");
  assert.equal(done.kind, "dispatch", done.answer);
  assert.deepEqual(done.sources, [saved.id]);
  assert.equal(f.db.subject(done.subject!).session, target.id);
  assert.equal(f.db.run(done.run!).text, task);
  assert.equal(f.db.snapshot().runs.length, 1);
  assert.throws(() => f.answer(retry, { decision: "approve" }), /unknown/);
  assert.deepEqual(
    lookups.mock.calls.map((c) => c.arguments[1]),
    [undefined, target.id, target.id],
  );
  for (const input of f.requests.filter((r) => r.kind === "turn")) {
    for (const privateValue of [
      target.id,
      "example:2.3",
      "Previous result",
      "exit records",
      target.title,
    ])
      assert(!input.history.includes(privateValue));
  }
  const extra = await reply("closed", "It is closed.");
  assert.equal(extra.kind, "failed");
  assert.match(extra.answer!, /Unexpected console action/);
  assert.equal(f.db.snapshot().runs.length, 1);
  const routed = f.requests
    .at(-1)!
    .history.split("\n")
    .map((line) => JSON.parse(line))
    .find((entry) => entry.seq === done.seq);
  assert.equal(routed.requestTurn, saved.seq);
  assert.equal(routed.subject, done.subject);
});

test("a saved request needs a live decision and a stable native file", async (t) => {
  const { f, target, find, reply, lookups } = conversation(t);
  await find();
  const initial = await reply("waiting", "How do I close it?");
  assert.match(initial.answer!, /Space n/);
  const empty = await reply("closed", "It has exited.");
  assert.equal(empty.kind, "status");
  assert.match(empty.answer!, /No project request was selected/);
  assert.equal(lookups.mock.callCount(), 1);
  assert.equal(
    (await reply("request", "Inspect /another/project")).kind,
    "failed",
  );
  const task = "Look into the missing entries.";
  await reply("request", task);
  delete target.activity;
  target.backing = { id: "another file", size: 200 };
  target.revision = "changed";
  const stale = await reply("closed", "I quit the other client.");
  assert.equal(stale.kind, "confirm");
  assert.match(stale.answer!, /Session changed/);
  assert(stale.answer!.includes(task));
  assert.equal(f.db.snapshot().runs.length, 0);
  const current = f.db.snapshot().inbox.find((n) => n.source === stale.id)!;
  const approved = await f.done(
    f.answer(current, { decision: "approve" }).exchangeId!,
  );
  assert.equal(f.db.run(approved.run!).text, task);
});

test("a correction replaces the saved text and survives compaction without exposing the session or losing the request", async (t) => {
  const { f, target, find, reply, hint } = conversation(t);
  await find();
  await reply("request", "Change the navigation.");
  const earlier = f.db.snapshot().inbox[0];
  const correction =
    "Actually, just explain the regression. Do not make changes. " +
    "Details. ".repeat(65);
  const updated = await reply("request", correction);
  assert.throws(() => f.answer(earlier, { decision: "approve" }), /unknown/);
  f.db.db
    .prepare("UPDATE main_summary SET through=?, summary=? WHERE id=1")
    .run(updated.seq, "An earlier request is on hold.");
  f.restart();
  delete target.activity;
  const result = await reply("closed", "The other client is closed now.");
  assert.equal(hint().pendingAdoption.savedRequest, correction.slice(0, 480));
  assert.equal(f.db.run(result.run!).text, correction);
  assert.equal(f.db.snapshot().runs.length, 1);
});

test("the model cannot supply a different recipient, request or authorization to a selection", async (t) => {
  const { f, all, find, lookups } = synthetic(t, (_, exchangeId) =>
    call("continue_adoption", {
      exchangeId,
      work: "saved",
      clientClosed: true,
      request: "Substitute instructions",
      candidate: "somewhere else",
    }),
  );
  all.pop();
  all[0].activity = { status: "open" };
  await find();
  const failed = await f.ask("I am still reading it.");
  assert.match(failed.answer!, /Invalid console proposal/);
  assert.equal(lookups.mock.callCount(), 1);
  assert.equal(f.db.snapshot().subjects.length, 0);
});

test("a rewritten, truncated or older native file keeps the request for review", async (t) => {
  const { f, find, reply, target } = conversation(t);
  for (const update of [
    { backing: { id: "original", size: 1 }, updatedAt: 5 },
    { backing: { id: "original", size: 20 }, updatedAt: 5 },
    { backing: { id: "original", size: 50 }, updatedAt: 0 },
  ]) {
    target.activity = { status: "open" };
    target.backing = { id: "original", size: 20 };
    target.revision = "initial";
    target.updatedAt = 1;
    await find();
    await reply("request", "Check the failed export.");
    delete target.activity;
    Object.assign(target, update, { revision: "changed" });
    const review = await reply("closed", "The other client has quit.");
    assert.match(review.answer!, /Session changed/);
    assert.equal(f.db.snapshot().runs.length, 0);
    f.answer(f.db.snapshot().inbox.at(-1)!, { decision: "decline" });
  }
});

test("retained project questions can be linked by intent without supplying another directory", async (t) => {
  const { f, target, find, reply, hint } = conversation(t);
  delete target.backing;
  await find();
  const original = "I meant that one. Why are the details unavailable now?";
  const { exchangeId } = f.stage.accept(original);
  f.stage.save(f.db.get("exchanges", exchangeId), {
    kind: "clarify",
    clarify: "project",
    sources: [exchangeId],
    answer: "Which directory?",
  });
  f.restart();
  delete target.activity;
  target.revision = "after close";
  const result = await reply("closed", "I closed the client, carry on.");
  assert.equal(hint().pendingAdoption.unresolvedRequest, original);
  assert.equal(result.kind, "dispatch", result.answer);
  assert.equal(f.db.run(result.run!).text, original);
  assert.equal(f.db.subject(result.subject!).session, target.id);
  assert.equal(f.db.snapshot().inbox.length, 0);
});

test("several unresolved requests or one referring to a different project cannot become the saved work", async (t) => {
  const { f, find, reply, lookups } = conversation(t);
  await find();
  function question(text: string) {
    const x = f.stage.accept(text);
    f.stage.save(f.db.get("exchanges", x.exchangeId), {
      kind: "clarify",
      clarify: "project",
      sources: [x.exchangeId],
      answer: "Specify a directory.",
    });
  }
  question("Look in /different/project");
  assert.equal(
    (await reply("closed", "The client has exited.")).kind,
    "failed",
  );
  question("Check another export.");
  assert.equal((await reply("closed", "It has exited.")).kind, "status");
  assert.equal(f.db.snapshot().runs.length, 0);
  assert.equal(lookups.mock.callCount(), 1);
});

test("ignoring a competing question never selects work for an external session", async (t) => {
  const { f, find, reply, lookups, hint } = conversation(t);
  await find();
  for (const text of ["Check export", "Inspect import"]) {
    const { exchangeId } = f.stage.accept(text);
    f.stage.save(f.db.get("exchanges", exchangeId), {
      kind: "clarify",
      clarify: "project",
      sources: [exchangeId],
      answer: "Which directory?",
    });
  }
  const [selection, first, second] = f.db.snapshot().inbox;
  const change = (item: typeof first, action: string) =>
    f.dispatcher.action("/v1/inbox/" + item.id + "/" + action, {
      questionId: item.questionId,
    });
  change(first, "ignore");
  f.restart();
  const closed = await reply("closed", "The other client has exited.");
  assert.equal(hint().pendingAdoption.unresolvedRequest, undefined);
  assert.equal(closed.kind, "status", closed.answer);
  change(second, "ignore");
  assert.equal((await reply("closed", "Continue now.")).kind, "status");
  assert.equal(hint().pendingAdoption.unresolvedRequest, undefined);
  change(selection, "ignore");
  f.restart();
  await reply("request", "Check a new file.");
  assert.equal(hint().pendingAdoption, undefined);
  assert(
    !f.requests
      .filter((r) => r.kind === "turn")
      .at(-1)!
      .tools.some((tool) => tool.name === "continue_adoption"),
  );
  change(selection, "restore");
  assert.equal((await reply("waiting", "Where are we?")).kind, "status");
  assert.equal(hint().pendingAdoption.selectionTurn, 1);
  assert.equal(f.db.snapshot().runs.length, 0);
  assert.equal(lookups.mock.callCount(), 1);
});

test("an unresolved request that names a different subject is never released to an external client", async (t) => {
  const { f, find, reply, lookups } = conversation(t);
  const other = crypto.randomUUID();
  f.db.create({
    id: other,
    cwd: project,
    key: project,
    title: "Earlier analysis",
    session: crypto.randomUUID(),
    adapter: "claude",
    resume: true,
    turns: 0,
  });
  await find();
  const missing = f.stage.accept("Check the build with " + other);
  f.stage.save(f.db.get("exchanges", missing.exchangeId), {
    kind: "clarify",
    clarify: "project",
    sources: [missing.exchangeId],
    answer: "Where?",
  });
  const result = await reply("closed", "I closed it.");
  assert.match(result.answer!, /conflicts/);
  assert.equal(lookups.mock.callCount(), 1);
  assert.equal(f.db.snapshot().runs.length, 0);
});

test("a project question after moving to another subject cannot release work for an earlier selection", async (t) => {
  const { f, find, reply, hint, lookups } = conversation(t);
  await find();
  const other = f.stage.accept("Inspect a separate project.");
  f.stage.save(f.db.get("exchanges", other.exchangeId), {
    kind: "dispatch",
    subject: crypto.randomUUID(),
    answer: "Dispatched.",
  });
  const missing = f.stage.accept(
    "Investigate the crash in a different project.",
  );
  f.stage.save(f.db.get("exchanges", missing.exchangeId), {
    kind: "clarify",
    clarify: "project",
    sources: [missing.exchangeId],
    answer: "Where?",
  });
  const result = await reply("closed", "I closed it.");
  assert.equal(result.kind, "status");
  assert.equal(hint().pendingAdoption.unresolvedRequest, undefined);
  assert.equal(lookups.mock.callCount(), 1);
  assert.equal(f.db.snapshot().runs.length, 0);
});

test("an inactive selection needs a manual decision and cannot send an unrelated closure report", async (t) => {
  const { f, target, find, reply } = conversation(t);
  delete target.activity;
  await find();
  const task = await reply("request", "Yes. Check the missing entries.");
  assert.match(task.answer!, /Adopt this session and send/);
  assert.equal((await reply("closed", "I quit my editor.")).kind, "status");
  assert.equal(f.db.snapshot().runs.length, 0);
  assert.equal(f.db.snapshot().subjects.length, 0);
});

test("deleting an adopted conversation also erases previews of its saved request", async (t) => {
  const { f, target, find, reply } = conversation(t);
  await find();
  const text = "Please check the zebrafish layout.";
  await reply("request", text);
  // The client is still open, so the next preview repeats the request.
  const early = await reply("closed", "I have closed it.");
  assert.equal(early.kind, "confirm");
  assert(early.answer!.includes(text));
  delete target.activity;
  const sent = await reply("closed", "Now it is closed.");
  assert.equal(sent.kind, "dispatch", sent.answer);
  assert.equal(f.db.run(sent.run!).text, text);
  finish(f.db, f.db.run(sent.run!), "completed", "Checked");
  f.db.tx(() => forget(f.db, sent.id, artifacts(f.db, sent.subject!)));
  assert(!JSON.stringify(f.db.snapshot()).includes("zebrafish"));
  assert(!JSON.stringify(f.db.all("exchanges")).includes("zebrafish"));
});

test("a decline during inference prevents opening the selected history", async (t) => {
  const { f, find, reply, lookups } = conversation(t);
  await find();
  await reply("request", "Please review the layout.");
  const item = f.db.snapshot().inbox[0];
  const branch = f.stage.branch.bind(f.stage);
  t.mock.method(f.stage, "branch", async (x: Parameters<typeof branch>[0]) => {
    const plan = await branch(x);
    f.answer(item, { decision: "decline" });
    return plan;
  });
  const result = await reply("closed", "I have closed the other window.");
  assert.match(result.answer!, /dismissed/);
  assert.equal(lookups.mock.callCount(), 1);
  assert.equal(f.db.snapshot().runs.length, 0);
});

test("a decline during an activity check invalidates the natural reply without starting work", async (t) => {
  const { f, target, find, reply, lookups } = conversation(t);
  await find();
  await reply("request", "Yes. Check the broken navigation.");
  const item = f.db.snapshot().inbox[0];
  delete target.activity;
  lookups.mock.mockImplementationOnce(async () => {
    f.answer(item, { decision: "decline" });
    return [target];
  });
  const result = await reply("closed", "The client exited.");
  assert.equal(result.kind, "failed");
  assert.match(result.answer!, /dismissed/);
  assert.equal(f.db.snapshot().subjects.length, 0);
  assert.equal(f.db.snapshot().runs.length, 0);
});

test("concurrent closure reports can claim a saved request only once", async (t) => {
  const { f, target, find, reply } = conversation(t);
  await find();
  await reply("request", "Please inspect the missing target.");
  delete target.activity;
  const results = await Promise.all([
    reply("closed", "It exited."),
    reply("closed", "It exited now."),
  ]);
  assert.deepEqual(results.map((r) => r.kind).sort(), ["dispatch", "failed"]);
  assert.equal(f.db.snapshot().subjects.length, 1);
  assert.equal(f.db.snapshot().runs.length, 1);
});

test("a stale revision, a competing claim and a parked session cannot be adopted", async (t) => {
  const { f, find, all, lookups } = synthetic(t);
  all.pop();
  const propose = async (again = false) => {
    const proposed = again
      ? await f.ask("Look for Claude sessions in " + project)
      : await find();
    assert.equal(proposed.kind, "confirm");
    return f.db.snapshot().inbox.at(-1)!;
  };
  f.answer(await propose(), { decision: "decline" });
  assert.equal(lookups.mock.callCount(), 1);
  const stale = await propose();
  all[0].revision = "changed";
  const approve = (i: typeof stale) =>
    f.done(f.answer(i, { decision: "approve" }).exchangeId!);
  assert.match((await approve(stale)).answer!, /changed/);
  assert.equal(f.db.snapshot().subjects.length, 0);
  const first = await propose();
  const second = await propose(true);
  const results = await Promise.all([approve(first), approve(second)]);
  assert.deepEqual(results.map((r) => r.kind).sort(), ["failed", "managed"]);
  const s = f.db.snapshot().subjects[0];
  assert.equal(f.db.snapshot().subjects.length, 1);
  const existing = await find();
  assert.equal(existing.kind, "managed");
  assert.equal(existing.subject, s.id);
  assert.equal(f.db.snapshot().runs.length, 0);
  select(f.db, s, "codex", null);
  assert.match((await find()).answer!, /No eligible/);
  select(f.db, s, "claude", null);
  assert(s.firstResume);
  rotate(f.db, s);
  assert.equal(s.firstResume, undefined);
  assert.match((await find()).answer!, /No eligible/);
});
test("project, client profile, cancellation and adapter failures are checked again at commit", async (t) => {
  const { f, all, find, catalog } = synthetic(t);
  all.pop();
  await find();
  const item = f.db.snapshot().inbox[0];
  const access = catalog.get("claude").sessions!;
  const candidate = {
    ...all[0],
    cwd: project,
    key: project,
    profile: access.profile(),
    adapter: "claude",
  };
  const messages = all[0].messages!;
  assert.throws(
    () =>
      attach(f.db, f.cfg, {
        candidate: { ...candidate, key: "/other" },
        messages,
      }),
    /Project changed/,
  );
  t.mock.method(access, "profile", () => "other");
  assert.match(
    (await f.done(f.answer(item, { decision: "approve" }).exchangeId!)).answer!,
    /profile/,
  );
  const s = attach(
    f.db,
    {
      ...f.cfg,
      architect: {
        adapter: "claude",
        enabled: ["claude", "codex"],
        models: { codex: "review-model" },
      },
    },
    {
      candidate: { ...candidate, title: "", adapter: "codex" },
      messages,
    },
  );
  assert.equal(s.title, "codex session");
  assert.equal(s.model, "review-model");
  assert.equal(s.session, candidate.id);
  assert.equal(s.firstResume, true);
  f.db.enqueue(s, "work");
  const independent = attach(f.db, f.cfg, { candidate, messages });
  assert.notEqual(independent.id, s.id);
  assert.equal(independent.key, s.key);
  assert.throws(
    () => attach(f.db, f.cfg, { candidate, messages }),
    /already belongs/,
  );
  t.mock.method(access, "find", async () => {
    throw Error("not available");
  });
  assert.match((await find()).answer!, /Unavailable: claude/);
  const signal = AbortSignal.abort();
  await assert.rejects(
    discover(f.db, f.cfg, catalog, signal, { cwd: project }),
  );
});
for (const missing of [false, true])
  test(
    "the daemon resumes only the confirmed native identity" +
      (missing ? " and never retries a missing session" : ""),
    async (t) => {
      const fast = await router();
      t.after(fast.close);
      const { dir, cwd, api, until, restart, close } = await setup(
        {
          models: fast.models,
          architect: { adapter: "claude", enabled: ["claude"] },
        },
        { PATH: process.env.PATH },
      );
      t.after(close);
      const sessionId = crypto.randomUUID();
      const directory =
        dir + "/.claude/projects/" + cwd.replace(/[^a-zA-Z0-9]/g, "-");
      mkdirSync(directory, { recursive: true });
      const lines = ["user", "assistant"].map((role, i) =>
        JSON.stringify({
          type: role,
          sessionId,
          cwd,
          message: { role, content: i ? "Prior answer" : "Earlier task" },
        }),
      );
      writeFileSync(directory + "/" + sessionId + ".jsonl", lines.join("\n"));
      await api();
      await restart();
      assert(!existsSync(dir + "/lookups"));
      await api("mainstage/send", { text: "Find a Claude session in " + cwd });
      const q = (await until((s) => s.inbox.length)).inbox[0];
      assert.equal(q.kind, "confirmation", q.text);
      await api("inbox/" + q.id + "/answer", {
        questionId: q.questionId,
        decision: "approve",
      });
      const before = await until((s) => s.subjects.length);
      assert.equal(before.runs.length, 0);
      assert.equal(before.subjects[0].session, sessionId);
      assert(!existsSync(cwd + "/calls"));
      assert.equal(
        readFileSync(dir + "/lookups", "utf8")
          .trim()
          .split("\n").length,
        2,
      );
      if (missing) writeFileSync(cwd + "/missing-session", "");
      await restart();
      if (missing) {
        await api("subjects/" + before.subjects[0].id + "/send", {
          text: "Continue",
        });
      } else {
        const lookup = await api("mainstage/send", {
          text: "Find a Claude session in " + cwd,
        });
        const fromLookup = (x: Exchange) => x.id === lookup.exchangeId;
        const linked = await until(
          (s) => s.exchanges.find(fromLookup)?.status === "done",
        );
        const match = linked.exchanges.find(fromLookup);
        assert.equal(match.kind, "managed", match.answer);
        assert.equal(match.subject, before.subjects[0].id);
        assert.equal(linked.subjects.length, 1);
        assert.equal(linked.runs.length, 0);
        assert(!existsSync(cwd + "/calls"));
        await api("mainstage/send", { text: "Continue" });
      }
      const final = await until((s) =>
        ["completed", "failed"].includes(s.runs[0]?.status),
      );
      assert.equal(final.subjects[0].session, sessionId);
      assert.equal(final.runs.length, 1);
      if (missing) {
        assert.equal(final.runs[0].status, "failed");
        assert.equal(readFileSync(cwd + "/missing-session", "utf8"), sessionId);
        assert(!existsSync(cwd + "/calls"));
        assert.equal(final.subjects[0].firstResume, true);
      } else {
        const [c] = calls(cwd);
        assert.equal(final.runs[0].status, "completed");
        assert(c.args.includes("--resume"));
        assert.equal(c.session_id, sessionId);
        assert.equal(c.input, "Continue");
        assert.equal(final.subjects[0].firstResume, undefined);
      }
    },
  );

test("the first native resume refuses a changed profile or incompatible instructions before launching a worker", async (t) => {
  const { f, find, all } = synthetic(t);
  all.pop();
  await find();
  const item = f.db.snapshot().inbox[0];
  const adopted = await f.done(
    f.answer(item, { decision: "approve" }).exchangeId!,
  );
  const s = f.db.subject(adopted.subject!);
  const path = process.env.PATH;
  process.env.PATH = project;
  try {
    for (const [changed, reason] of [
      [{ profile: "replaced" }, /profile/],
      [{ sessionKey: "old" }, /instructions/],
    ] as const) {
      f.db.put("subjects", { ...s, ...changed });
      const { runId } = f.db.enqueue(s, "Follow-up");
      f.dispatcher.tick();
      const run = f.db.run(runId);
      assert.equal(run.status, "failed");
      assert.match(run.result!, reason);
      assert.equal(run.attempt, undefined);
      assert.equal(f.db.subject(s.id).session, s.session);
    }
  } finally {
    process.env.PATH = path;
  }
});

test("an adopted request without a report defers automatic naming", async (t) => {
  const { f, find, all } = synthetic(t);
  all.pop();
  all[0].messages!.pop();
  await find();
  const item = f.db.snapshot().inbox[0];
  const adopted = await f.done(
    f.answer(item, { decision: "approve" }).exchangeId!,
  );
  assert.equal(f.db.subject(adopted.subject!).naming, "awaiting");
  f.stage.tick();
  assert.equal(f.requests.filter((r) => r.kind === "title").length, 0);
});
