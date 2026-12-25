import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { call, consoleFixture, project } from "./console-fixture.ts";
import type { Subject } from "../src/core/db.ts";
const { finish } = await import("../src/modules/sessions/index.ts");
const { home } = await import("../src/core/config.ts");
const { proposeChange, rename } =
  await import("../src/modules/mainstage/management.ts");

function state(t: TestContext) {
  const s: Subject = {
    id: crypto.randomUUID(),
    title: "Parsing work",
    adapter: "claude",
    cwd: project,
    key: project,
    session: crypto.randomUUID(),
    resume: true,
    turns: 1,
  };
  const f = consoleFixture(t, (request, exchangeId) => {
    if (request.text === "Inbox") return call("inbox_list", {});
    if (request.text === "List") return call("subject_list", {});
    if (request.text === "Continue")
      return call("dispatch_to_subject", { exchangeId, subjectId: s.id });
    if (request.text === "Yes") return { text: "Choose a confirmation." };
    return call("manage_subject", {
      exchangeId,
      operation: request.text.startsWith("Restore") ? "restore" : "archive",
    });
  });
  f.db.create(s);
  const { runId } = f.db.enqueue(s, "Earlier question", true);
  finish(f.db, f.db.run(runId), "completed", "Hidden report");
  const key = f.db.snapshot().inbox[0].id;
  const draft = join(home, "drafts", "draft-" + s.id + ".json");
  mkdirSync(join(home, "drafts"));
  writeFileSync(draft, "draft contents");
  const propose = async (text = "Archive Parsing work") => {
    const x = await f.ask(text);
    assert.equal(x.kind, "confirm", x.answer);
    return f.db.snapshot().inbox.find((n) => n.source === x.id)!;
  };
  return { f, s, propose, key, draft, runId };
}

test("archiving hides a subject across restart and a confirmed restore preserves its identity and draft", async (t) => {
  const { f, s, propose, key, draft, runId } = state(t);
  const q = await propose();
  assert.match(q.text, /Keep history/);
  await f.ask("Yes");
  assert.equal(f.db.snapshot().subjects.length, 1);
  assert.throws(() => f.answer(q, { text: "approve" }), /confirmation/);
  f.answer(q, { decision: "decline" });
  assert.equal(f.db.snapshot().subjects.length, 1);
  const first = await propose(),
    second = await propose();
  f.restart();
  const reply = f.answer(first, { decision: "approve" });
  assert.equal((await f.done(reply.exchangeId!)).kind, "managed");
  assert.throws(() => f.answer(second, { decision: "approve" }), /unknown/);
  const snapshot = f.db.snapshot();
  assert.equal(snapshot.subjects.length, 0);
  assert.equal(snapshot.runs.length, 0);
  assert(!snapshot.entries.some((e) => e.subject === s.id || e.run === runId));
  assert(!snapshot.inbox.some((i) => i.id === key));
  assert.equal(f.db.run(runId).result, "Hidden report");
  assert.throws(
    () => f.dispatcher.action("/v1/inbox/" + key + "/read", {}),
    /archived/,
  );
  for (const op of ["send", "rotate"])
    assert.throws(
      () =>
        f.dispatcher.action("/v1/subjects/" + s.id + "/" + op, {
          text: "message",
        }),
      /archived/,
    );
  assert.equal((await f.ask("List")).answer, "No matching subjects");
  assert(!(await f.ask("Inbox")).answer!.includes("Hidden report"));
  assert.equal((await f.ask("Continue")).kind, "clarify");
  assert(!f.requests.at(-1)!.history.includes("Hidden report"));
  f.restart();
  const restore = await propose("Restore Parsing work");
  assert.equal(f.db.snapshot().subjects.length, 0);
  f.answer(restore, { decision: "approve" });
  const visible = f.db.snapshot();
  assert.equal(visible.subjects[0].id, s.id);
  assert.equal(visible.subjects[0].session, s.session);
  assert.equal(visible.runs.length, 1);
  assert(visible.inbox.some((n) => n.id === key));
  assert.equal(readFileSync(draft, "utf8"), "draft contents");
  assert.equal((await f.ask("Continue")).subject, s.id);
});

test("a confirmation cannot act on a new run, changed binding, different label or pending rotation", async (t) => {
  const { f, s, propose } = state(t);
  const q = await propose();
  const { runId } = f.db.enqueue(s, "In progress");
  assert.throws(() => f.answer(q, { decision: "approve" }), /active/);
  assert.equal((await f.ask("Archive Parsing work")).kind, "failed");
  finish(f.db, f.db.run(runId), "completed", "new report");
  assert.throws(() => f.answer(q, { decision: "approve" }), /changed/);
  f.answer(q, { decision: "decline" });
  const binding = await propose();
  f.db.put("subjects", { ...s, generation: "different" });
  assert.throws(() => f.answer(binding, { decision: "approve" }), /changed/);
  const label = await propose();
  const target = { id: s.id, revision: "" };
  rename(f.db, {
    type: "manage",
    target,
    change: { operation: "rename", title: "Updated" },
  });
  assert.throws(() => f.answer(label, { decision: "approve" }), /changed/);
  assert.throws(
    () => proposeChange(f.db, { ...s, rotatePending: true }, "detach"),
    /active/,
  );
  assert.throws(() => proposeChange(f.db, s, "restore"), /visibility/);
  assert.throws(
    () =>
      rename(f.db, {
        type: "manage",
        target: { ...target, revision: f.db.subject(s.id).titleRevision! },
        change: { operation: "detach" },
      }),
    /Cannot rename/,
  );
  assert.equal(f.db.snapshot().subjects.length, 1);
});

test("archiving invalidates overlapping selections and hides old dispatch links until restoration", async (t) => {
  const { s, f, propose, runId } = state(t);
  const other = { ...s, id: crypto.randomUUID(), session: crypto.randomUUID() };
  f.db.create(other);
  f.db.put("exchanges", {
    id: "old",
    seq: 1,
    status: "done",
    kind: "dispatch",
    text: "Past",
    subject: s.id,
    run: runId,
    inputId: "old-input",
  });
  const ambiguous = await f.ask("Archive Parsing work");
  assert.equal(ambiguous.kind, "choose");
  const q = await propose("Archive " + s.id);
  f.db.put("subjects", { ...s, naming: "ready" });
  f.answer(q, { decision: "approve" });
  const view = f.db.snapshot();
  assert.equal(view.subjects.length, 1);
  assert.equal(view.subjects[0].id, other.id);
  assert(!view.inbox.some((n) => n.source === ambiguous.id));
  const old = view.exchanges.find((x) => x.id === "old")!;
  assert.equal(old.text, "Past");
  assert(!old.subject && !old.run && !old.inputId);
  assert.equal(f.db.subject(s.id).naming, "failed");
  const restore = await propose("Restore " + s.id);
  f.answer(restore, { decision: "approve" });
  assert.equal(
    f.db.snapshot().exchanges.find((x) => x.id === "old")!.subject,
    s.id,
  );
});
