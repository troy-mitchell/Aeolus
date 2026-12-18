import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { consoleFixture, call, project } from "./console-fixture.ts";
import { finish } from "../src/modules/sessions/index.ts";
import { publish, type Notice } from "../src/core/inbox.ts";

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

test("addressed project prose uses inference while literal choices stay local", async (t) => {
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
  assert.equal(f.requests.length, 4);
  await f.ask("Second " + project);
  await f.ask("Pick one");
  const choice = f.db.snapshot().inbox.at(-1)!;
  assert.equal(choice.form?.choices.length, 2);
  const chosen = await f.done(f.answer(choice, { choices: [0] }).exchangeId!);
  assert.equal(chosen.subject, accepted.subject);
  assert.equal(f.requests.length, 6);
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

for (const race of ["ignored", "declined", "replaced"] as const) {
  test(
    "a pending answer preview expires if the question was " +
      race +
      " during routing",
    async (t) => {
      let questionId = "";
      const f = consoleFixture(t, ({ text }, exchangeId) =>
        text === "Ask"
          ? call("ask_user", { exchangeId, question: "Which target?" })
          : call("answer_question", { exchangeId, questionId }),
      );
      questionId = (await f.ask("Ask")).id;
      const [item] = f.db.snapshot().inbox;
      const merge = f.stage.merge.bind(f.stage);
      let intercepted = false;
      f.stage.merge = (key, plan) => {
        if (plan.action?.type === "send") {
          intercepted = true;
          if (race === "ignored")
            f.dispatcher.action("/v1/inbox/" + item.id + "/ignore", {
              questionId,
            });
          if (race === "declined") f.answer(item, { decision: "decline" });
          if (race === "replaced")
            publish(f.db, { ...item, id: crypto.randomUUID() });
        }
        merge(key, plan);
      };
      const result = await f.ask("Build the desktop release");
      assert(intercepted);
      assert.equal(result.kind, "failed", result.answer);
      f.restart();
      const inbox = f.db.snapshot().inbox;
      assert(!inbox.some((i) => i.kind === "confirmation"));
      assert.equal(
        inbox.filter((i) => i.kind === "question").length,
        race === "declined" ? 0 : 1,
      );
      assert.equal(f.db.snapshot().runs.length, 0);
    },
  );
}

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

test("a verified resubmission with its directory retires only the matching clarification", async (t) => {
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
});

test("a muted confirmation retains its private target and needs explicit approval after restart", async (t) => {
  const questionId = crypto.randomUUID();
  const f = consoleFixture(t, ({ text }, exchangeId) =>
    text.startsWith("Inspect")
      ? call("dispatch_to_subject", {
          exchangeId,
          newTopic: { title: "Library", cwd: project },
        })
      : text === "List"
        ? call("inbox_list", {})
        : call("answer_question", { exchangeId, questionId }),
  );
  const x = await f.ask("Inspect " + project);
  const run = f.db.run(x.run!);
  run.questionId = questionId;
  run.question = "Choose a build target";
  finish(f.db, run, "waiting", run.question);
  const prompt = await f.ask("Build the desktop release");
  assert.equal(prompt.kind, "confirm", prompt.answer);
  const [question, confirmation] = f.db.snapshot().inbox;
  for (const item of [confirmation, question]) {
    f.db.tx(() =>
      f.dispatcher.action("/v1/inbox/" + item.id + "/ignore", {
        questionId: item.questionId,
      }),
    );
  }
  f.restart();
  const saved = f.db.snapshot().inbox;
  assert.deepEqual(saved, [
    { ...question, muted: true },
    { ...confirmation, muted: true },
  ]);
  assert(saved.every((i) => !("action" in i)));
  assert.equal(f.db.get<Notice>("inbox", confirmation.id).action?.type, "send");
  assert.equal(f.db.run(run.id).status, "waiting");
  assert.equal(f.db.run(run.id).answer, undefined);
  assert.equal((await f.ask("List")).answer, "No pending items");
  assert.equal((await f.ask("Reply again")).clarify, "question");
  assert.equal(f.db.run(run.id).status, "waiting");
  assert.equal(f.answer(confirmation, { decision: "approve" }).runId, run.id);
  assert.equal(f.db.run(run.id).answer, "Build the desktop release");
  assert(
    !f.db
      .snapshot()
      .inbox.some((i) => i.id === confirmation.id || i.id === question.id),
  );
  assert.throws(
    () =>
      f.dispatcher.action("/v1/inbox/" + question.id + "/restore", {
        questionId,
      }),
    /unknown inbox/,
  );
});

function projectFixture(t: TestContext) {
  return consoleFixture(t, ({ text }, exchangeId) =>
    call("dispatch_to_subject", {
      exchangeId,
      newTopic: {
        title: "Validation",
        cwd: text.includes(project) ? project : undefined,
      },
    }),
  );
}

test("repeating an exact request with a quoted directory retires the linked preview and never repeats the task", async (t) => {
  const f = projectFixture(t);
  const original = await f.ask("Review settings");
  const [item] = f.db.snapshot().inbox;
  publish(f.db, {
    id: crypto.randomUUID(),
    source: crypto.randomUUID(),
    subject: "main",
    kind: "confirmation",
    questionId: crypto.randomUUID(),
    text: "Send?",
    action: { type: "send", target: item.id },
  });
  f.restart();
  const repeated = await f.ask("Review settings\n“" + project + "”");
  assert.equal(repeated.kind, "dispatch", repeated.answer);
  assert.deepEqual(repeated.sources, [repeated.id]);
  assert.equal(f.db.run(repeated.run!).text, repeated.text);
  assert.equal(f.db.snapshot().inbox.length, 0);
  assert.throws(() => f.answer(item, { text: project }), /unknown inbox/);
  f.restart();
  assert.equal(f.db.snapshot().runs.length, 1);
  assert.equal(f.db.snapshot().inbox.length, 0);
  assert(
    f.db
      .snapshot()
      .entries.some((e) => e.run === original.id && e.id === item.id),
  );
});

test("an identical full request retires its directory question once the directory exists", async (t) => {
  const cwd = join(project, crypto.randomUUID());
  const text = "Review settings in " + cwd;
  const f = consoleFixture(t, (_, exchangeId) =>
    call("dispatch_to_subject", {
      exchangeId,
      newTopic: { title: "Settings", cwd },
    }),
  );
  const original = await f.ask(text);
  assert.equal(original.clarify, "project", original.answer);
  const [item] = f.db.snapshot().inbox;
  assert.equal(item.source, original.id);
  mkdirSync(cwd);
  const repeated = await f.ask(text);
  assert.equal(repeated.kind, "dispatch", repeated.answer);
  assert.deepEqual(repeated.sources, [repeated.id]);
  assert.equal(f.db.run(repeated.run!).text, text);
  f.restart();
  assert.equal(f.db.snapshot().inbox.length, 0);
  assert.equal(f.db.snapshot().runs.length, 1);
  assert.throws(() => f.answer(item, { text: cwd }), /unknown inbox/);
});

test("ambiguous and merely similar requests preserve every independent question", async (t) => {
  const f = projectFixture(t);
  await f.ask("Review settings");
  await f.ask("Review settings");
  await f.ask("Run checks");
  const questions = f.db.snapshot().inbox;
  assert.equal(questions.length, 3);
  f.dispatcher.action("/v1/inbox/" + questions[0].id + "/ignore", {
    questionId: questions[0].questionId,
  });
  for (const text of [
    "Review settings " + project,
    "Run checks " + project + " later",
    "run checks " + project,
  ]) {
    const result = await f.ask(text);
    assert.equal(result.kind, "dispatch", result.answer);
    assert.deepEqual(
      f.db.snapshot().inbox.map((i) => i.id),
      questions.map((i) => i.id),
    );
  }
  assert.equal(f.db.snapshot().inbox[0].muted, true);
});

for (const race of [
  "changed address",
  "accepted reply",
  "failed dispatch",
  "rejected dispatch",
  "replaced during dispatch",
  "changed source",
  "lost uniqueness",
] as const) {
  test("project resubmission rolls back on " + race, async (t) => {
    const f = projectFixture(t);
    const old = await f.ask("Review settings");
    const [item] = f.db.snapshot().inbox;
    const merge = f.stage.merge.bind(f.stage);
    let intercepted = false;
    f.stage.merge = (key, plan) => {
      if (plan.kind === "dispatch" && !intercepted) {
        intercepted = true;
        if (race === "changed address")
          publish(f.db, { ...item, id: crypto.randomUUID() });
        if (race === "accepted reply") f.answer(item, { text: project });
        if (race === "changed source")
          f.db.put("exchanges", { ...old, text: "Another request" });
        if (race === "lost uniqueness") {
          const other = crypto.randomUUID();
          f.db.put("exchanges", {
            ...old,
            id: other,
            seq: old.seq + 2,
            sources: [other],
          });
          publish(f.db, {
            ...item,
            id: crypto.randomUUID(),
            source: other,
            questionId: other,
          });
        }
        if (race.endsWith("dispatch")) {
          const action = f.stage.action;
          f.stage.action = (path, body) => {
            const receipt = action(path, body);
            if (race === "failed dispatch")
              throw Error("fixture failure after enqueue");
            if (race === "replaced during dispatch") {
              publish(f.db, { ...item, id: crypto.randomUUID() });
              return receipt;
            }
            return { ...receipt, delivery: "rejected" };
          };
        }
      }
      merge(key, plan);
    };
    const result = await f.ask("Review settings " + project);
    assert(intercepted);
    assert.equal(result.kind, "failed", result.answer);
    assert.equal(f.db.snapshot().subjects.length, 0);
    assert.equal(f.db.snapshot().runs.length, 0);
    assert.equal(
      f.db.db
        .prepare("SELECT 1 FROM receipts WHERE id=?")
        .get("ms:" + result.id),
      undefined,
    );
    const current = f.db.snapshot().inbox.filter((i) => i.kind === "question");
    assert.equal(
      current.length,
      race === "accepted reply" ? 0 : race === "lost uniqueness" ? 2 : 1,
    );
    if (race === "changed address") assert.notEqual(current[0].id, item.id);
    if (race.endsWith("dispatch")) assert.deepEqual(current[0], item);
  });
}

test("two resubmissions prepared against one address can enqueue only one job", async (t) => {
  const ready = Promise.withResolvers<void>();
  let count = 0;
  const f = consoleFixture(t, async ({ text }, exchangeId) => {
    const explicit = text.includes(project);
    if (explicit) {
      if (++count === 2) ready.resolve();
      await ready.promise;
    }
    return call("dispatch_to_subject", {
      exchangeId,
      newTopic: { title: "Check", cwd: explicit ? project : undefined },
    });
  });
  await f.ask("Run checks");
  const ids = [
    f.stage.accept("Run checks " + project).exchangeId,
    f.stage.accept("Run checks " + project).exchangeId,
  ];
  const results = await Promise.all(ids.map((id) => f.done(id)));
  assert.deepEqual(results.map((x) => x.kind).sort(), ["dispatch", "failed"]);
  assert.equal(f.db.snapshot().runs.length, 1);
  assert.equal(f.db.snapshot().subjects.length, 1);
  assert.equal(
    f.db.snapshot().inbox.filter((i) => i.kind === "question").length,
    0,
  );
});

const task = "Investigate the demo driver";
const directoryQuestion = (exchangeId: string, custom = true) =>
  call("ask_user", {
    exchangeId,
    question: "Which directory?",
    choices: ["Select a directory", "Other"],
    custom,
  });
const directoryProposal = (
  exchangeId: string,
  replyTo: string,
  cwd = project,
  directoryAnswer = true,
) =>
  call("dispatch_to_subject", {
    exchangeId,
    replyTo,
    directoryAnswer,
    newTopic: { title: "Driver", cwd },
  });

for (const mechanism of ["ask_user", "clarify_target"]) {
  for (const reply of [
    "~/project",
    "放到~/project里面",
    "就用~/project吧",
    "新建一个会话，在~/project下面做",
  ]) {
    test(mechanism + " links a directory answer: " + reply, async (t) => {
      const home = process.env.HOME;
      process.env.HOME = join(project, "..");
      t.after(() => {
        if (home === undefined) delete process.env.HOME;
        else process.env.HOME = home;
      });
      let id = "";
      const f = consoleFixture(t, ({ text, history, system }, exchangeId) => {
        if (text === task)
          return mechanism === "ask_user"
            ? directoryQuestion(exchangeId)
            : call("clarify_target", { exchangeId, field: "project" });
        assert(history.includes(id));
        assert(system.includes("directoryAnswer"));
        return directoryProposal(
          exchangeId,
          id,
          "~/project",
          reply !== "~/project",
        );
      });
      id = (await f.ask(task)).id;
      const result = await f.ask(reply);
      assert.equal(result.kind, "dispatch", result.answer);
      assert.equal(f.db.subject(result.subject!).cwd, project);
      assert.equal(f.db.run(result.run!).text, task + "\n" + reply);
      assert(!f.db.snapshot().inbox.some((i) => i.source === id));
    });
  }
}

test("an open question survives a failed link and restart, then accepts one correction", async (t) => {
  let id = "";
  const f = consoleFixture(t, ({ text, system }, exchangeId) => {
    if (text === task) return directoryQuestion(exchangeId);
    if (text.startsWith("First")) return directoryProposal(exchangeId, "stale");
    if (!system.includes("Correct the invalid"))
      return call("dispatch_to_subject", {
        exchangeId,
        replyTo: id,
        newTopic: { cwd: project },
      });
    return directoryProposal(exchangeId, id);
  });
  id = (await f.ask(task)).id;
  const failed = await f.ask("First " + project);
  assert.equal(failed.kind, "failed");
  assert.doesNotMatch(failed.answer!, /Stale clarification/);
  f.restart();
  const reply = "Use " + project + " please";
  const result = await f.ask(reply);
  assert.equal(result.kind, "dispatch", result.answer);
  assert.equal(f.db.run(result.run!).text, task + "\n" + reply);
  assert.equal(f.requests.length, 4);
});

test("a rejected answer becomes a project clarification without forwarding the rejected text", async (t) => {
  let id = "";
  const f = consoleFixture(t, ({ text }, exchangeId) =>
    text === task
      ? directoryQuestion(exchangeId)
      : directoryProposal(exchangeId, id),
  );
  id = (await f.ask(task)).id;
  const retry = await f.ask("Use " + project + " or /other");
  assert.equal(retry.clarify, "project", retry.answer);
  assert.equal(f.requests.length, 3);
  assert.equal(f.db.active().length, 0);
  id = retry.id;
  const item = f.db.snapshot().inbox.find((i) => i.source === id)!;
  const text = "Use " + project + " instead";
  const done = await f.done(f.answer(item, { text }).exchangeId!);
  assert.equal(done.kind, "dispatch", done.answer);
  assert.equal(f.db.run(done.run!).text, task + "\n" + text);
});

test("a fixed menu cannot authorize a directory dispatch", async (t) => {
  let id = "";
  const f = consoleFixture(t, ({ text }, exchangeId) =>
    text === task
      ? directoryQuestion(exchangeId, false)
      : directoryProposal(exchangeId, id),
  );
  id = (await f.ask(task)).id;
  assert.equal((await f.ask(project)).kind, "failed");
  assert.equal(f.db.active().length, 0);
  assert.equal(f.db.snapshot().inbox[0].source, id);
});

test("concurrent directory answers consume a console question once", async (t) => {
  let id = "";
  const f = consoleFixture(t, ({ text }, exchangeId) =>
    text === task
      ? directoryQuestion(exchangeId)
      : directoryProposal(exchangeId, id),
  );
  id = (await f.ask(task)).id;
  const ids = ["Use ", "Go with "].map(
    (prefix) => f.stage.accept(prefix + project).exchangeId,
  );
  const results = await Promise.all(ids.map(f.done));
  assert.deepEqual(results.map((x) => x.kind).sort(), ["dispatch", "failed"]);
  assert.equal(f.db.active().length, 1);
});

for (const race of ["question", "directory"]) {
  test(
    "a changed " + race + " before commit blocks a linked directory reply",
    async (t) => {
      const link = join(project, crypto.randomUUID());
      symlinkSync(project, link);
      let id = "";
      const f = consoleFixture(t, ({ text }, exchangeId) =>
        text === task
          ? directoryQuestion(exchangeId)
          : directoryProposal(exchangeId, id, link),
      );
      const q = await f.ask(task);
      id = q.id;
      const merge = f.stage.merge.bind(f.stage);
      f.stage.merge = (key, plan) => {
        if (plan.kind === "dispatch") {
          if (race === "question")
            f.db.put("exchanges", { ...q, text: "Different request" });
          else {
            renameSync(link, link + ".old");
            mkdirSync(link);
          }
        }
        merge(key, plan);
      };
      assert.equal((await f.ask("Use " + link)).kind, "failed");
      assert.equal(f.db.active().length, 0);
      assert(f.db.snapshot().inbox.some((i) => i.source === id));
    },
  );
}
for (const text of [
  "See https://example.test" + project,
  "Use " + project + "-sibling",
  "Use " + project + "?",
  "Use " + project + "\nWait",
]) {
  test(
    "a directory proposal cannot release a request with ambiguous evidence: " +
      text,
    async (t) => {
      let id = "";
      const f = consoleFixture(t, ({ text }, exchangeId) =>
        text === task
          ? directoryQuestion(exchangeId)
          : directoryProposal(exchangeId, id),
      );
      id = (await f.ask(task)).id;
      assert.notEqual((await f.ask(text)).kind, "dispatch");
      assert.equal(f.db.active().length, 0);
    },
  );
}
