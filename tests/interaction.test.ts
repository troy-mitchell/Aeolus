import { test } from "node:test";
import assert from "node:assert/strict";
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
  assert.match(rules(), /multiple/);
  const legacy = rules().split("\nFor a choice")[0];
  assert.equal(
    codex.sessionKey!(),
    createHash("sha256").update(legacy).digest("hex"),
  );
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
