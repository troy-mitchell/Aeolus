import { test } from "node:test";
import assert from "node:assert/strict";
import { inChinese } from "./client-language.ts";
// @ts-expect-error Shared modules run directly without a compilation step.
import { job, jobActions, withText, workers } from "../client/job.js";

const parent = {
  id: "p",
  subject: "s",
  status: "delegated",
  attempt: "review",
  group: { jobs: ["one", "two"] },
};
const one = {
  id: "one",
  subject: "s",
  parent: "p",
  status: "queued",
  text: "Prepare the interface",
  category: "code",
  canAmend: true,
  member: { name: "writer", revision: 2 },
};
const two = {
  ...one,
  id: "two",
  status: "running",
  attempt: "worker",
  canAmend: false,
  canDirectJob: true,
  member: { name: "reader" },
};
const state = {
  features: { jobs: ["amend", "redirect", "cancel"] },
  runs: [parent, one, two],
};

test("worker counts name the smaller limit and only what is there", () => {
  const limits = { global: 3, project: 2, account: 1 };
  const parallel = {
    limits,
    running: 1,
    peak: 2,
    queued: 0,
    quota: 1,
    consecutiveSerial: 2,
    serialReason: "shared_state",
  };
  assert.deepEqual(workers({ parallel }), {
    total: "Workers 1/2",
    notes: [
      { key: "peak", text: "Peak 2" },
      { key: "quota", text: "Waiting for quota 1" },
      { key: "serial", text: "Serial ×2 · Shared writes" },
    ],
  });
  const later = { ...parallel, serialReason: "new_reason" };
  assert.equal(workers({ parallel: later }).notes.at(-1).text, "Serial ×2");
  assert.equal(workers({}), undefined);
  assert.equal(workers({ parallel: { running: 1 } }), undefined);
});

test("a job offers its actions in order with a fixed address", () => {
  const actions = jobActions(state, one);
  assert.deepEqual(
    actions.map((a: any) => [a.key, a.label]),
    [
      ["amend", "Amend job"],
      ["cancel", "Stop job"],
    ],
  );
  const [amend, cancel] = actions;
  assert.deepEqual(amend.input, {
    title: "writer",
    hint: "Add instructions before this job starts.",
    limit: 2000,
  });
  assert.equal(amend.confirm, undefined);
  assert.deepEqual(amend.recipient, {
    detail: "Subject · code",
    queued: true,
    task: "Prepare the interface",
  });
  assert.equal(cancel.recipient, undefined);
  const guard = {
    expectedParent: "p",
    expectedStatus: "queued",
    expectedAttempt: null,
    expectedRevision: 2,
  };
  assert.deepEqual(withText(amend, " Keep ABI \n"), {
    path: "runs/one/amend",
    body: { ...guard, text: "Keep ABI" },
  });
  assert.equal(withText(amend, " \n"), undefined);
  assert.deepEqual(cancel.confirm, {
    title: "Stop job “writer”?",
    text: one.text,
  });
  assert.equal(cancel.danger, true);
  assert.deepEqual(cancel.request, { path: "runs/one/cancel", body: guard });

  const [redirect] = jobActions(state, two);
  assert.equal(redirect.input.limit, 8000);
  assert.equal(redirect.recipient.queued, false);
  assert.equal(redirect.input.hint, "The architect may stop this job.");
  const { path, body } = withText(redirect, "Stop");
  assert.equal(path, "subjects/s/send");
  assert.equal(body.expectedJobAttempt, "worker");
  assert.equal(body.text, "Stop");
  assert(!("recipient" in body));

  // An older daemon advertises nothing and a settled job takes nothing.
  assert.deepEqual(jobActions({ runs: state.runs }, one), []);
  const reviewed = { ...one, member: { ...one.member, review: "pending" } };
  assert.deepEqual(jobActions(state, reviewed), []);
  assert.equal(
    inChinese(() => jobActions(state, one)[1].confirm.title),
    "停止子任务“writer”？",
  );
});

test("the message keeps the selected job even when another executor takes its place", () => {
  const task = { ...two, executor: "worker-a" };
  const project = { id: "s", title: "Atlas" };
  const open = () => jobActions({ ...state, subjects: [project] }, task)[0];
  const selected = open();
  project.title = "Renamed";
  Object.assign(task, {
    text: "Other work",
    attempt: "next",
    executor: "worker-b",
  });
  assert.equal(selected.recipient.detail, "Atlas · worker-a · code");
  assert.equal(selected.recipient.task, "Prepare the interface");
  assert.equal(open().recipient.detail, "Renamed · worker-b · code");
  assert.equal(withText(selected, "Wait").body.expectedJobAttempt, "worker");
});

test("a job explains its state, dependencies and resource holders", () => {
  const view = job({
    ...one,
    member: {
      ...one.member,
      verificationOnly: true,
      blocked: "resources",
      replaces: "abcdefabcdef",
      resources: ["test-rig", "board"],
    },
    isolation: { state: "ready" },
    dependencies: [
      { id: "dependency-one", accepted: true },
      { id: "two", name: "reader" },
    ],
    resourceHolders: [
      { resource: "test-rig", name: "writer", job: "holder-long-id" },
      { resource: "board", job: "holder-long-id" },
    ],
  });
  assert.equal(
    view.state,
    // The state of its run says that it waits.
    "Verification only · Isolated worktree",
  );
  assert.deepEqual(
    view.facts.map((l: any) => [l.label, l.text]),
    [
      ["Depends on", "✓ dependen, reader"],
      ["Revision of", "abcdefab"],
      ["Exclusive resources", "test-rig, board"],
      ["Blocked by", "test-rig · writer · holder-l"],
      ["Blocked by", "board · holder-l"],
    ],
  );
  assert.equal(
    new Set(view.facts.map((l: any) => l.key)).size,
    view.facts.length,
  );
  const plain = job(one);
  assert.deepEqual([plain.state, plain.facts], ["", []]);
  assert.equal(job(parent), undefined);
});
