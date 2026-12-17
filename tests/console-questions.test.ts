import { test } from "node:test";
import assert from "node:assert/strict";
import { consoleFixture, call, project } from "./console-fixture.ts";
import { finish } from "../src/modules/sessions/index.ts";
import type { Notice } from "../src/core/inbox.ts";

test("addressed console choices retain the original request across independent turns and restart", async (t) => {
  const f = consoleFixture(t, ({ text, history }, exchangeId) => {
    if (text === "Pick a target")
      return call("ask_user", {
        exchangeId,
        question: "Which module?",
        choices: ["Runtime", "Terminal"],
      });
    if (text === "Other work") return { text: "Separate reply" };
    assert.match(history, /Which module/);
    assert.match(history, /Pick a target/);
    return { text: "Selected " + text };
  });
  const q = await f.ask("Pick a target");
  const [item] = f.db.snapshot().inbox;
  assert.equal(item.kind, "question");
  assert.equal(item.questionId, q.id);
  assert.equal((await f.ask("Other work")).kind, "direct");
  f.restart();
  assert.throws(() => f.answer(item, { decision: "approve" }), /reply/);
  assert.throws(() => f.answer(item, { choices: [2] }), /Invalid/);
  const { exchangeId } = f.answer(item, { choices: [1] });
  assert.throws(() => f.answer(item, { choices: [0] }), /unknown inbox/);
  const result = await f.done(exchangeId!);
  assert.equal(result.answer, "Selected Terminal");
  assert.equal(result.respondingTo, q.id);
  assert.equal(f.db.snapshot().inbox.length, 2);
  assert.equal(f.db.active().length, 0);
  assert.equal(f.requests.length, 3);
});

test("an inferred answer requires an addressed choice and forwards only the original words", async (t) => {
  let questionId = crypto.randomUUID();
  const f = consoleFixture(t, ({ text }, exchangeId) =>
    text.startsWith("Inspect")
      ? call("dispatch_to_subject", {
          exchangeId,
          newTopic: { cwd: project, title: "Library" },
        })
      : call("answer_question", { exchangeId, questionId }),
  );
  const x = await f.ask("Inspect " + project);
  const run = f.db.run(x.run!);
  run.questionId = questionId;
  run.question = "Context ".repeat(60) + "Should I continue?";
  finish(f.db, run, "waiting", run.question);
  const original = f.db.snapshot().inbox[0];
  assert.throws(() => f.answer(original, { decision: "approve" }), /cancel/);
  const text = "Please check the build first.";
  const preview = await f.ask(text);
  assert.equal(preview.kind, "confirm");
  assert(preview.answer!.includes(run.question));
  const first = f.db.snapshot().inbox[1];
  assert.equal(first.kind, "confirmation");
  assert(!("action" in first));
  assert.throws(() => f.answer(first, { text: "yes" }), /confirmation/);
  assert.throws(
    () => f.answer(first, { decision: "approve", choices: [1] }),
    /confirmation/,
  );
  assert.equal(f.db.run(run.id).status, "waiting");
  f.answer(first, { decision: "decline" });
  assert.deepEqual(f.db.snapshot().inbox, [original]);
  await f.ask(text);
  await f.ask("Please do something else");
  const [, other, late] = f.db.snapshot().inbox;
  assert.equal(f.db.all<Notice>("inbox")[1].action!.type, "send");
  f.restart();
  assert.equal(f.answer(other, { decision: "approve" }).runId, run.id);
  assert.equal(f.db.run(run.id).answer, text);
  assert.deepEqual(f.db.snapshot().inbox, []);
  assert.throws(() => f.answer(late, { decision: "approve" }), /unknown inbox/);
  questionId = crypto.randomUUID();
  assert.equal((await f.ask("Unknown choice")).clarify, "question");
});

test("addressed project and subject clarifications survive a later turn without another inference", async (t) => {
  const f = consoleFixture(t, ({ text }, exchangeId) => {
    if (text === "Pick one")
      return call("clarify_target", { exchangeId, field: "subject" });
    if (text === "Different question") return { text: "Other" };
    return call("dispatch_to_subject", {
      exchangeId,
      newTopic: {
        title: text,
        cwd: text.endsWith(project) ? project : undefined,
      },
    });
  });
  const missing = await f.ask("Review settings");
  const q = f.db.snapshot().inbox[0];
  assert.equal(q.source, missing.id);
  await f.ask("Different question");
  const next = await f.done(
    f.answer(q, { text: "Review " + project }).exchangeId!,
  );
  assert.equal(next.clarify, "project");
  const retry = f.db.snapshot().inbox.at(-1)!;
  const accepted = await f.done(f.answer(retry, { text: project }).exchangeId!);
  assert.equal(accepted.kind, "dispatch", accepted.answer);
  assert.equal(f.db.run(accepted.run!).text, "Review settings\n" + project);
  assert.equal(f.requests.length, 2);
  await f.ask("Second " + project);
  await f.ask("Pick one");
  const choice = f.db.snapshot().inbox.at(-1)!;
  assert.equal(choice.form?.choices.length, 2);
  const chosen = await f.done(f.answer(choice, { choices: [0] }).exchangeId!);
  assert.equal(chosen.subject, accepted.subject);
  assert.equal(f.requests.length, 4);
});

test("invalid and declined console questions cannot trigger work", async (t) => {
  const f = consoleFixture(t, ({ text }, exchangeId) =>
    call("ask_user", {
      exchangeId,
      question: "What target?",
      choices: text === "bad" ? ["Same", "Same"] : undefined,
    }),
  );
  assert.equal((await f.ask("bad")).kind, "failed");
  const x = await f.ask("good");
  const q = f.db.snapshot().inbox.at(-1)!;
  f.dispatcher.stage = undefined;
  assert.throws(() => f.answer(q, { text: "first" }), /disabled/);
  f.dispatcher.stage = f.stage;
  assert.equal(f.answer(q, { decision: "decline" }).exchangeId, x.id);
  assert.throws(() => f.answer(q, { text: "reply" }), /unknown/);
  assert.equal(f.db.active().length, 0);
});

test("declining a project clarification blocks a late model link", async (t) => {
  let replyTo: string | undefined;
  const f = consoleFixture(t, ({ text }, exchangeId) =>
    call("dispatch_to_subject", {
      exchangeId,
      replyTo,
      newTopic: {
        title: "Inspect",
        cwd: text === project ? project : undefined,
      },
    }),
  );
  replyTo = (await f.ask("Inspect a project")).id;
  f.answer(f.db.snapshot().inbox[0], { decision: "decline" });
  const late = await f.ask(project);
  assert.equal(late.kind, "failed");
  assert.match(late.answer!, /dismissed/);
  assert.deepEqual(f.db.active(), []);
});

test("answer previews use the entire question and expire with its source", async (t) => {
  let questionId = "";
  const long = "Context ".repeat(80) + "Final condition";
  const f = consoleFixture(t, ({ text }, exchangeId) =>
    text === "Ask"
      ? call("ask_user", { exchangeId, question: long })
      : call("answer_question", { exchangeId, questionId }),
  );
  questionId = (await f.ask("Ask")).id;
  const preview = await f.ask("Reply");
  assert.equal(preview.kind, "confirm");
  assert(preview.answer!.includes(long));
  const [original] = f.db.snapshot().inbox;
  const { publish } = await import("../src/core/inbox.ts");
  const item = { ...original, id: crypto.randomUUID() };
  publish(f.db, item);
  assert.deepEqual(
    f.db.snapshot().inbox.map((i) => i.id),
    [item.id],
  );
  const previous = await f.ask("Ask");
  questionId = previous.id;
  // A legacy or incomplete record must never authorize a shortened prompt.
  f.db.put("exchanges", { ...previous, answer: "" });
  assert.equal((await f.ask("Reply again")).kind, "failed");
});

test("a choice retains the user's original directory through nested console questions", async (t) => {
  const goal = "Inspect " + project;
  const f = consoleFixture(t, ({ text }, exchangeId) => {
    if (text === goal || text === "Library")
      return call("ask_user", {
        exchangeId,
        question: text === goal ? "Which component?" : "Which check?",
        choices: text === goal ? ["Library", "Tools"] : ["Lint", "Tests"],
      });
    if (text === "Unrelated") return { text: "Separate" };
    return call("dispatch_to_subject", {
      exchangeId,
      newTopic: { cwd: project, title: "Verify" },
    });
  });
  await f.ask(goal);
  const answer = (i: number) =>
    f.done(
      f.answer(
        f.db.snapshot().inbox.find((n) => n.kind === "question")!,
        { choices: [i] },
      ).exchangeId!,
    );
  await answer(0);
  await f.ask("Unrelated");
  f.restart();
  const result = await answer(1);
  assert.equal(result.kind, "dispatch", result.answer);
  assert.equal(f.db.subject(result.subject!).cwd, project);
  assert.equal(
    f.db.run(result.run!).text,
    [goal, "Library", "Tests"].join("\n"),
  );
  const hints = JSON.parse(f.requests.at(-1)!.history.split("\n").at(-1)!);
  assert.equal(hints.reply.request, goal + "\nLibrary");
});

test("an intervening dispatch cannot redirect an addressed answer away from a named subject", async (t) => {
  let target: string | undefined;
  const f = consoleFixture(t, ({ text }, exchangeId) => {
    if (text.startsWith("Review"))
      return call("ask_user", { exchangeId, question: "Which check?" });
    return call(
      "dispatch_to_subject",
      target
        ? { exchangeId, subjectId: target }
        : { exchangeId, newTopic: { cwd: project, title: "Component" } },
    );
  });
  const first = await f.ask("Open " + project);
  await f.ask("Review " + first.subject);
  const [question] = f.db.snapshot().inbox;
  target = (await f.ask("Separate work in " + project)).subject!;
  const result = await f.done(f.answer(question, { text: "Lint" }).exchangeId!);
  assert.equal(result.clarify, "subject");
  assert.deepEqual(result.candidates, [first.subject]);
  assert.equal(f.db.snapshot().runs.length, 2);
});

test("a legacy waiting run without a question ID remains inspectable but cannot consume an unbound answer", async (t) => {
  const f = consoleFixture(t, ({ text }, exchangeId) =>
    text === "List"
      ? call("subject_list", {})
      : call("dispatch_to_subject", {
          exchangeId,
          newTopic: { title: "Target", cwd: project },
        }),
  );
  const task = await f.ask("Review " + project);
  const run = f.db.run(task.run!);
  f.db.put("runs", { ...run, status: "waiting", question: "Proceed?" });
  const status = await f.ask("List");
  assert(status.answer!.includes(run.id + " · Proceed?"));
  const refused = await f.ask("answer " + run.id + " Yes");
  assert.equal(refused.kind, "failed");
  assert.equal(f.db.run(run.id).status, "waiting");
  assert.equal(f.db.run(run.id).answer, undefined);
  assert.equal(f.requests.length, 2);
});

test(
  "a verified resubmission with its directory retires only the matching clarification",
  { todo: "Phase 5 retires a provably replaced clarification at dispatch" },
  async (t) => {
    const f = consoleFixture(t, ({ text }, exchangeId) =>
      call("dispatch_to_subject", {
        exchangeId,
        newTopic: {
          title: "Settings review",
          cwd: text.includes(project) ? project : undefined,
        },
      }),
    );
    const missing = await f.ask("Review settings");
    assert.equal(missing.clarify, "project");
    const unrelated = await f.ask("Check the build");
    assert.equal(unrelated.clarify, "project");
    assert.equal(f.db.snapshot().inbox.length, 2);
    const accepted = await f.ask("Review settings " + project);
    assert.equal(accepted.kind, "dispatch", accepted.answer);
    const left = f.db.snapshot().inbox;
    assert.deepEqual(
      left.map((i: Notice) => i.source),
      [unrelated.id],
    );
  },
);
