import { test } from "node:test";
import assert from "node:assert/strict";
import { router } from "./router-fixture.ts";
import { setup, calls } from "./fixture.ts";
import { answerText, parseQuestion } from "../src/contracts/question.ts";
import { decode, rules } from "../src/modules/architects/protocol.ts";
import { codex } from "../src/modules/architects/codex/adapter.ts";
import { createHash } from "node:crypto";

test("question options are bounded, unambiguous and backward compatible", () => {
  const question = "Select targets";
  const choices = ["One", "Two"];
  assert.deepEqual(parseQuestion({ question }), { question });
  assert.deepEqual(decode(JSON.stringify({ question, choices })).form, {
    choices,
    multiple: undefined,
    custom: undefined,
  });
  for (const invalid of [
    { question: " " },
    { question: 1 },
    { question: "x".repeat(4097) },
    { question, choices: ["One"] },
    { question, choices: ["One", "One"] },
    { question, choices: ["One", "Two\nThree"] },
    { question, choices: ["One", " Two"] },
    { question, choices: ["One", "x".repeat(161)] },
    { question, choices: Array(13).fill("x") },
    { question, choices, multiple: "yes" },
    { question, custom: true },
    { question, choices, delegate: {} },
  ])
    assert.match(decode(JSON.stringify(invalid)).error!, /Invalid/);
  const single = { choices },
    multi = { choices, multiple: true };
  assert.equal(answerText(single, { choices: [1] }), "Two");
  assert.equal(answerText(multi, { choices: [1, 0] }), "Two\nOne");
  assert.equal(answerText(multi, { text: "Two\nOne" }), "Two\nOne");
  assert.equal(
    answerText({ ...single, custom: true }, { text: "Other" }),
    "Other",
  );
  assert.equal(answerText(undefined, { text: "Three" }), "Three");
  for (const body of [
    { choices: [] },
    { choices: [0, 0] },
    { choices: [1, 0] },
    { choices: [2] },
    { choices: "Two" },
    { choices: [1.5] },
    { choices: [-1] },
    { choices: [0], text: "One" },
    { text: "One\nTwo" },
    { text: "Other" },
    { text: " " },
  ]) {
    assert.throws(() => answerText(single, body));
  }
  assert.throws(() => answerText(undefined, { choices: [0] }));
  assert.throws(() => answerText(multi, { choices: [1, 1] }));
  assert.throws(() => answerText(multi, { text: "One\nOne" }));
  assert.match(rules(), /milestones.*revision.*checks.*open risk/);
  assert.match(rules(), /multiple/);
  assert.match(rules(), /Review i\/n.*source ID/);
  assert.match(rules(), /do not grant consent/);
  const legacy = rules().split("\nFor a choice")[0];
  assert.equal(
    codex.sessionKey!(),
    createHash("sha256").update(legacy).digest("hex"),
  );
});

test("a trailing architect question keeps the review outside the question and form", () => {
  const context = "## Review\n\n- Passed {a, b}\n- 阅读完毕。";
  const question = 'Use "A" or {B}?\nChoose a target.';
  const choices = ["A", 'B } \\"', "Both"];
  for (const separator of ["\n", "\n\n", "\r\n\r\n"]) {
    const json = JSON.stringify(
      { choices, custom: true, question, multiple: true },
      null,
      2,
    );
    const out = decode(context + separator + json + "\n");
    assert.equal(out.question, question);
    assert.equal(out.questionContext, context);
    assert.deepEqual(out.form, { choices, custom: true, multiple: true });
    assert.equal(out.delegate, undefined);
    assert.equal(out.error, undefined);
  }
  const free = decode("Checks passed.\n\n" + JSON.stringify({ question }));
  assert.equal(free.question, question);
  assert.equal(free.form, undefined);
  assert.equal(decode(JSON.stringify({ question })).questionContext, undefined);
  const example = '```json\n{"question":"Example?"}\n```\n\nTests passed.';
  const withCode = decode(example + "\n\n" + JSON.stringify({ question }));
  assert.equal(withCode.question, question);
  assert.equal(withCode.questionContext, example);
});

test("quoted, ambiguous and malformed trailing questions stay inert", () => {
  const prefix = "Review complete.\n\n";
  const json = '{"question":"Which?","choices":["A","B"]}';
  for (const text of [
    "Inline " + json,
    prefix + "> " + json,
    prefix + "    " + json,
    prefix + "```json\n" + json + "\n```",
    prefix + "~~~~json\n" + json,
    prefix + "```json\n" + json,
    prefix + json + "\nMore text",
    prefix + json + "\n\n" + json,
    prefix + '{"delegate":{"task":"do it"}}\n' + json,
    prefix + '{"report":"example","summary":"short"}\n' + json,
    prefix + "[\n" + json,
    prefix + '{"nested":\n' + json,
    prefix + json.slice(0, -1),
    prefix + '{"question":"bad \\| escape"}',
    prefix + '{"question":"first","question":"other"}',
    prefix + '{"question":"first","\\u0071uestion":"other"}',
    prefix +
      '{"choices":["a","b"],"custom":false,"question":"?","custom":true}',
    prefix + '{"question":"?","choices":["A","A"]}',
    prefix + '{"question":"?","custom":true}',
    prefix + '{"question":"?","delegate":{"category":"code","task":"change"}}',
    prefix + '{"question":"?","summary":"hidden"}',
    prefix + JSON.stringify({ question: "x".repeat(4097) }),
  ])
    assert.deepEqual(decode(text), { result: text });
  const report = prefix + json;
  assert.deepEqual(decode(JSON.stringify({ report, summary: "Example" })), {
    result: report,
    summary: "Example",
  });
});

test("a review and its trailing choice wait once, mirror once and resume after restart", async (t) => {
  const service = await router();
  t.after(service.close);
  const f = await setup({ models: service.models });
  t.after(f.close);
  await f.api("mainstage/send", { text: "Review with choices in " + f.cwd });
  const view = await f.until((v) =>
    v.inbox.some((i: any) => i.kind === "question" || i.kind === "unread"),
  );
  const [run] = view.runs;
  assert.equal(run.status, "waiting");
  assert.equal(run.question, "Which target?\nSelect one.");
  const [notice] = view.inbox;
  assert.equal(view.inbox.length, 1);
  assert.equal(notice.kind, "question");
  assert.equal(notice.text, run.question);
  assert.equal(notice.questionId, run.questionId);
  assert(run.questionId);
  assert.deepEqual(notice.form, {
    choices: ["Library", "Terminal", "Worker"],
    custom: true,
  });
  const context =
    "Review complete.\n\n" + "All checks passed. ".repeat(24).trim();
  for (const subject of [run.subject, "main"]) {
    const replies = view.entries.filter(
      (e: any) => e.subject === subject && e.run === run.id && e.architect,
    );
    assert.deepEqual(
      replies.map((e: any) => e.text),
      [context, run.question],
    );
    assert.equal(replies[1].id, notice.id);
    assert.notEqual(replies[0].id, notice.id);
    if (subject === "main") assert.equal(replies[0].routing, null);
  }
  await f.restart();
  assert.deepEqual((await f.api()).inbox, [notice]);
  const path = "inbox/" + notice.id + "/answer";
  await assert.rejects(
    f.api(path, { questionId: run.questionId, choices: [5] }),
  );
  await f.api(path, { questionId: run.questionId, choices: [1] });
  const done = await f.until((v) => v.runs[0].status === "completed");
  assert.equal(done.runs.length, 1);
  assert(!done.inbox.some((i: any) => i.questionId));
  await assert.rejects(
    f.api(path, { questionId: run.questionId, text: "Again" }),
  );
  const sent = calls(f.cwd);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].input, "Terminal");
  assert.equal(sent[1].session_id, sent[0].session_id);
});

test("two clients race a choice after restart and only the original question consumes it", async (t) => {
  const { follow, api, until, close, cwd, restart } = await setup();
  t.after(close);
  const first = await follow("select");
  const snapshot = await until((v) => v.inbox[0]?.kind === "question");
  const { id, questionId, form } = snapshot.inbox[0];
  const path = "inbox/" + id + "/answer";
  assert.equal(form.multiple, true);
  assert.deepEqual(form.choices, ["Library", "Terminal", "Worker"]);
  await restart();
  await assert.rejects(
    api(path, { questionId: "stale", choices: [0] }),
    /changed/,
  );
  await assert.rejects(api(path, { questionId, text: "Other" }), /listed/);
  await assert.rejects(
    api("runs/" + first.runId + "/answer", { questionId, choices: [3] }),
    /Invalid/,
  );
  assert.equal((await api()).inbox[0].id, id);
  const settled = await Promise.allSettled(
    [0, 1].map(() => api(path, { questionId, choices: [2, 0] })),
  );
  assert.equal(settled.filter((r) => r.status === "fulfilled").length, 1);
  const done = await until((v) => v.runs[0]?.status === "completed");
  assert.equal(done.inbox.length, 1);
  assert.equal(done.inbox[0].kind, "unread");
  assert.equal(done.runs[0].form, undefined);
  assert.deepEqual(
    calls(cwd).map((c) => c.input),
    ["select", "Worker\nLibrary"],
  );
  await assert.rejects(
    api("inbox/" + done.inbox[0].id + "/answer", { text: "stale" }),
    /changed/,
  );
});

test("console clarification and project supplement return to one decision through restarts", async (t) => {
  const service = await router();
  t.after(() => service.close());
  const f = await setup({
    models: service.models,
    architect: { adapter: "claude" },
  });
  t.after(f.close);
  await f.api("mainstage/send", { text: "Offer a decision in " + f.cwd });
  const first = await f.until((v) => v.runs[0]?.status === "waiting");
  const original = first.runs[0];
  await f.api("mainstage/send", { text: "Continue" });
  const preview = await f.until((v) =>
    v.inbox.some((i: any) => i.kind === "confirmation"),
  );
  const item = preview.inbox.find((i: any) => i.kind === "confirmation");
  assert(item.replyOptions);
  await f.restart();
  const path = "inbox/" + item.id + "/answer";
  const request = {
    requestId: crypto.randomUUID(),
    questionId: item.questionId,
    decision: "approve",
    mode: "clarify",
  };
  await f.api(path, request);
  await f.api(path, request);
  const next = await f.until(
    (v) =>
      v.runs[0].status === "waiting" &&
      v.runs[0].questionId !== original.questionId,
  );
  assert(
    next.entries.some(
      (e: any) =>
        e.subject === "main" && e.text.includes("Decision still pending"),
    ),
  );
  const notice = next.inbox.find((i: any) => i.kind === "question");
  await f.api("inbox/" + notice.id + "/answer", {
    questionId: notice.questionId,
    mode: "supplement",
    text: "Extra context",
  });
  const ready = await f.until(
    (v) =>
      v.runs[0].status === "waiting" &&
      v.runs[0].questionId !== notice.questionId,
  );
  assert.deepEqual(ready.runs[0].form, original.form);
  await f.restart();
  const answer = "runs/" + original.id + "/answer";
  await assert.rejects(
    f.api(answer, { questionId: notice.questionId, choices: [0] }),
  );
  await f.api(answer, { questionId: ready.runs[0].questionId, choices: [1] });
  const done = await f.until((v) => v.runs[0].status === "completed");
  assert.equal(done.runs.length, 1);
  assert.equal(
    done.entries.filter((e: any) => e.role === "You" && e.text === "No").length,
    1,
  );
  assert(
    done.entries.some(
      (e: any) => e.subject === "main" && e.text.endsWith("No"),
    ),
  );
  const sent = calls(f.cwd);
  assert.equal(sent.length, 4);
  assert(sent[1].input.endsWith("Continue"));
  assert(sent[2].input.endsWith("Extra context"));
  assert(sent[3].input.endsWith("No"));
  assert.equal(new Set(sent.map((e) => e.session_id)).size, 1);
});
