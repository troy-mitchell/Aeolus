import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { call, consoleFixture, project } from "./console-fixture.ts";
import { finish } from "../src/modules/sessions/index.ts";
import { publish } from "../src/core/inbox.ts";

const original = "Explain this first.\nSee /tmp/sample/trace.txt for details.";
const question = "Background ".repeat(120) + "Should we enable tracing?";
function setup(t: TestContext, custom = true) {
  let subjectId = "";
  const f = consoleFixture(t, (_, exchangeId) =>
    !subjectId
      ? call("dispatch_to_subject", {
          exchangeId,
          newTopic: { title: "Compiler", cwd: project },
        })
      : call("dispatch_to_subject", { exchangeId, subjectId }),
  );
  return (async () => {
    const first = await f.ask("Inspect " + project);
    const r = f.db.run(first.run!);
    subjectId = r.subject;
    r.questionId = crypto.randomUUID();
    r.question = question;
    r.form = { choices: ["Yes", "No"], custom };
    finish(f.db, r, "waiting", question);
    const select = async () => {
      const choose = await f.ask(original);
      assert.equal(choose.clarify, "project", choose.answer);
      const notice = f.db.pendingNotices().find((i) => i.source === choose.id)!;
      return f.done(f.answer(notice, { choices: [0] }).exchangeId!);
    };
    return { f, r, select };
  })();
}
test("workspace selection previews the original follow-up and delivers once across restart", async (t) => {
  const { f, r, select } = await setup(t);
  const preview = await select();
  assert.equal(preview.kind, "confirm", preview.answer);
  assert(preview.answer?.includes(original));
  assert(preview.answer?.includes(question));
  assert(!preview.answer?.includes(project));
  assert.equal(f.db.run(r.id).status, "waiting");
  assert.match(f.requests.at(-1)!.history, /Should we enable tracing/);
  const item = f.db.snapshot().inbox.find((i) => i.source === preview.id)!;
  assert(!("action" in item));
  f.restart();
  assert.throws(() => f.answer(item, { text: "overwrite" }));
  f.answer(item, { decision: "approve" });
  assert.equal(f.db.run(r.id).answer, original);
  assert.equal(f.db.run(r.id).status, "queued");
  assert.throws(() => f.answer(item, { decision: "approve" }));
  assert.equal(f.db.pendingNotices().length, 0);
  assert.equal(f.requests.length, 2);
});
for (const mode of [
  "decline",
  "replace",
  "other client",
  "strict",
  "stale during selection",
  "direct",
]) {
  test("waiting reply preview protects " + mode, async (t) => {
    const { f, r, select } = await setup(t, mode !== "strict");
    const [q] = f.db.pendingNotices();
    if (mode === "stale during selection") {
      const x = await f.ask(original);
      const item = f.db.pendingNotices().find((i) => i.source === x.id)!;
      f.answer(q, { choices: [1] });
      const late = await f.done(f.answer(item, { choices: [0] }).exchangeId!);
      assert.equal(late.kind, "failed");
      assert.equal(f.db.run(r.id).answer, "No");
      return;
    }
    const x =
      mode === "direct"
        ? await f.ask("Explain the alternatives")
        : await select();
    if (mode === "strict") {
      assert.equal(x.kind, "status");
      assert.match(x.answer!, /not sent/i);
      assert.equal(f.db.pendingNotices().length, 1);
      return;
    }
    assert.equal(x.kind, "confirm", x.answer);
    const preview = f.db.pendingNotices().find((i) => i.source === x.id)!;
    if (mode === "direct") {
      f.answer(preview, { decision: "approve" });
      assert.equal(f.db.run(r.id).answer, "Explain the alternatives");
      return;
    }
    if (mode === "decline") f.answer(preview, { decision: "decline" });
    if (mode === "replace")
      publish(f.db, {
        ...q,
        id: crypto.randomUUID(),
        questionId: crypto.randomUUID(),
      });
    if (mode === "other client") f.answer(q, { choices: [0] });
    assert.throws(() => f.answer(preview, { decision: "approve" }));
    assert.equal(
      f.db.run(r.id).answer,
      mode === "other client" ? "Yes" : undefined,
    );
    assert.equal(f.db.pendingNotices().length, mode === "other client" ? 0 : 1);
  });
}

test("an answer from another terminal during routing never becomes a new turn", async (t) => {
  const { f, r } = await setup(t);
  const merge = f.stage.merge.bind(f.stage);
  f.stage.merge = (key, plan) => {
    if (plan.kind === "dispatch")
      f.answer(f.db.pendingNotices()[0], { choices: [1] });
    merge(key, plan);
  };
  const late = await f.ask("Explain the alternative first");
  assert.equal(late.kind, "failed");
  assert.match(late.answer!, /not sent/);
  assert.equal(f.db.run(r.id).answer, "No");
  assert.equal(f.db.snapshot().inputs.length, 0);
});
test("a preview cannot address a changed question even if its old entry survives", async (t) => {
  const { f, select, r } = await setup(t);
  const x = await select();
  const [q, preview] = f.db.pendingNotices();
  const altered = { ...q, questionId: crypto.randomUUID() };
  f.db.db
    .prepare("UPDATE inbox SET body=? WHERE id=?")
    .run(JSON.stringify(altered), q.id);
  assert.throws(() => f.answer(preview, { decision: "approve" }), /changed/);
  assert.equal(f.db.run(r.id).answer, undefined);
  assert.equal(preview.source, x.id);
});

test("console discussion applies only to the addressed reply, independent of workspace selection", async (t) => {
  const { f, r, select } = await setup(t);
  const x = await select();
  const rows = f.db.snapshot().inbox;
  assert.equal(rows.length, 2);
  assert(rows.every((i) => "replyOptions" in i && i.replyOptions === true));
  const item = rows.find((i) => i.source === x.id)!;
  assert.throws(() => f.answer(item, { decision: "decline", mode: "clarify" }));
  f.answer(item, { decision: "approve", mode: "clarify" });
  assert.equal(f.db.run(r.id).discussion, "clarify");
  assert.equal(f.db.run(r.id).answer, original);
});
test("listed choices cannot be repurposed as a discussion", async (t) => {
  const { f, r } = await setup(t, false);
  const [item] = f.db.snapshot().inbox;
  assert(!("replyOptions" in item));
  assert.throws(() => f.answer(item, { text: "Yes", mode: "supplement" }));
  assert.equal(f.db.run(r.id).status, "waiting");
});

test("an explicit answer proposal preserves supplement mode through the preview", async (t) => {
  let questionId = "";
  const f = consoleFixture(t, (_, exchangeId) =>
    questionId
      ? call("answer_question", { exchangeId, questionId })
      : call("dispatch_to_subject", {
          exchangeId,
          newTopic: { title: "Library", cwd: project },
        }),
  );
  const first = await f.ask("Inspect " + project);
  const r = f.db.run(first.run!);
  r.questionId = questionId = crypto.randomUUID();
  r.question = "Enable tracing?";
  finish(f.db, r, "waiting", r.question);
  const x = await f.ask("There are extra logs");
  assert.equal(x.kind, "confirm");
  const item = f.db.snapshot().inbox.find((i) => i.source === x.id)!;
  assert("replyOptions" in item);
  f.answer(item, { mode: "supplement", decision: "approve" });
  assert.equal(f.db.run(r.id).discussion, "supplement");
  assert.equal(f.db.run(r.id).answer, "There are extra logs");
});
