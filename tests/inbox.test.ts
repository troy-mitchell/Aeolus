import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Notice } from "../src/core/inbox.ts";
import { setup, calls } from "./fixture.ts";
import type { Run, Subject } from "../src/core/db.ts";

const home = mkdtempSync(join(tmpdir(), "aeolus-inbox-"));
process.env.AEOLUS_HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));
const { Store } = await import("../src/core/db.ts");
const { finish } = await import("../src/modules/sessions/index.ts");
const { markRead, disposition, publish } = await import("../src/core/inbox.ts");

test("opening one result preserves another in the same subject across clients and restart", async (t) => {
  const { follow, api, until, close, restart } = await setup();
  t.after(close);
  const a = await follow("first");
  const first = await until((v) => v.inbox.length === 1);
  const item = first.inbox[0];
  assert.equal(item.text, "ok first");
  assert.equal(item.kind, "unread");
  assert.equal(
    first.entries.find((e: any) => e.id === item.id).text,
    item.text,
  );
  await api("subjects/" + a.subjectId + "/send", { text: "second" });
  const second = await until((v) => v.inbox.length === 2);
  assert.equal(second.inbox[1].text, "ok second");
  const body = { requestId: "stable-read" };
  const path = "inbox/" + item.id + "/read";
  assert.deepEqual(await api(path, body), { itemId: item.id });
  await restart();
  assert.deepEqual((await api()).inbox, [second.inbox[1]]);
  assert.deepEqual(await api(path, body), { itemId: item.id });
  await assert.rejects(api(path, {}), /unknown inbox/);
  await assert.rejects(
    api("inbox/" + second.inbox[1].id + "/read", body),
    /conflict/,
  );
  assert.equal((await api()).entries.length, 4);
});

test("a mirrored report has one address and a review cannot clear an uncertainty", () => {
  const db = new Store();
  const s: Subject = {
    id: "task",
    adapter: "fake",
    cwd: "/project",
    key: "/project",
    turns: 0,
    title: "Sample",
    resume: false,
    session: "sid",
  };
  try {
    db.create(s);
    const r = db.run(db.enqueue(s, "request", true).runId);
    finish(db, r, "uncertain", "Lost worker");
    const { inbox, entries } = db.snapshot();
    assert.equal(inbox.length, 1);
    assert.equal(entries.filter((e) => e.id === inbox[0].id).length, 2);
    assert.throws(() => markRead(db, inbox[0].id), /resolution/);
    finish(db, r, "failed", "Stopped");
    const review = db.snapshot().inbox[0];
    assert.equal(review.kind, "review");
    assert.throws(
      () =>
        db.tx(() => {
          markRead(db, review.id);
          throw Error("rollback");
        }),
      /rollback/,
    );
    assert.deepEqual(db.snapshot().inbox, [review]);
    markRead(db, review.id);
    finish(db, { ...r, id: "job", parent: r.id }, "completed", "internal");
    assert.equal(db.snapshot().inbox.length, 0);
  } finally {
    db.db.exec("DELETE FROM owner");
    db.db.close();
  }
});

test("upgrade recovers outstanding decisions once without replaying all transcripts", () => {
  let db = new Store();
  try {
    db.db.exec(
      "DELETE FROM runs; DELETE FROM entries; DROP TABLE inbox; PRAGMA user_version=4",
    );
    const add = (subject: string, status: Run["status"], parent?: string) => {
      const r: Run = {
        id: crypto.randomUUID(),
        subject,
        status,
        text: "task",
        parent,
      };
      if (status === "waiting") {
        r.questionId = "q";
        r.question = "Choose";
      }
      db.put("runs", r);
      db.entry(subject, "Architect", r.question ?? status, r.id);
    };
    add("one", "failed");
    add("one", "completed");
    add("two", "waiting");
    add("three", "uncertain", "parent");
    add("four", "failed");
    db.db.exec("DELETE FROM owner");
    db.db.close();
    db = new Store();
    const { inbox, entries } = db.snapshot();
    assert.deepEqual(inbox.map((i) => i.text).sort(), [
      "Choose",
      "failed",
      "uncertain",
    ]);
    for (const item of inbox)
      assert(entries.some((e) => e.id === item.id && e.run === item.source));
    db.db.exec("DELETE FROM owner");
    db.db.close();
    db = new Store();
    assert.deepEqual(db.snapshot().inbox, inbox);
  } finally {
    db.db.exec("DELETE FROM owner");
    db.db.close();
  }
});

test("two clients ignore one question by revision without answering or launching work", async (t) => {
  const { api, follow, until, cwd, restart, close } = await setup();
  t.after(close);
  const { runId } = await follow("ask");
  const before = await until((s) => s.inbox[0]?.kind === "question");
  const [question] = before.inbox;
  const path = "inbox/" + question.id;
  const body = { questionId: question.questionId };
  assert.deepEqual(before.features.inbox, ["ignore", "restore"]);
  await assert.rejects(api(path + "/ignore", {}), /Question changed/);
  await assert.rejects(
    api(path + "/ignore", { questionId: "different" }),
    /Question changed/,
  );
  for (const extra of [
    { decision: "approve" },
    { text: "Yes" },
    { choices: [0] },
    { subject: "main" },
    { action: {} },
  ]) {
    await assert.rejects(
      api(path + "/ignore", { ...body, ...extra }),
      /Unexpected/,
    );
  }
  await assert.rejects(api(path + "/restore", body), /not ignored/);
  const attempts = ["client-one", "client-two"].map((requestId) => ({
    requestId,
    ...body,
  }));
  const receipts = await Promise.allSettled(
    attempts.map((b) => api(path + "/ignore", b)),
  );
  assert.equal(receipts.filter((r) => r.status === "fulfilled").length, 1);
  const winner = attempts[receipts.findIndex((r) => r.status === "fulfilled")];
  const ignored = await api(path + "/ignore", winner);
  const after = await api();
  assert.equal(ignored.itemId, question.id);
  assert(
    ignored.throughSeq > before.throughSeq &&
      ignored.throughSeq <= after.throughSeq,
  );
  assert.deepEqual(after.inbox, [{ ...question, muted: true }]);
  assert.equal(after.runs.find((r: any) => r.id === runId).status, "waiting");
  assert.deepEqual(after.inputs, before.inputs);
  assert.equal(calls(cwd).length, 1);
  await restart();
  assert.deepEqual((await api()).inbox, after.inbox);
  await assert.rejects(api(path + "/restore", winner), /conflict/);
  const restored = await api(path + "/restore", body);
  assert.equal(restored.itemId, question.id);
  assert(restored.throughSeq > ignored.throughSeq);
  assert.deepEqual((await api()).inbox, [question]);
  // The earlier receipt is repeatable and cannot mute the restored revision.
  assert.deepEqual(await api(path + "/ignore", winner), ignored);
  assert.deepEqual((await api()).inbox, [question]);
  await api(path + "/ignore", body);
  await api(path + "/answer", { ...body, text: "Use fixtures" });
  await assert.rejects(api(path + "/restore", body), /unknown inbox/);
  await assert.rejects(api(path + "/ignore", body), /unknown inbox/);
  const done = await until((s) =>
    s.inbox.some((i: any) => i.kind === "unread"),
  );
  assert.equal(done.inbox.length, 1);
  assert.equal(done.inbox[0].muted, undefined);
  assert.notEqual(done.inbox[0].id, question.id);
  assert.equal(calls(cwd).length, 2);
  await api("inbox/" + done.inbox[0].id + "/ignore", {});
  assert.deepEqual((await api()).inbox, []);
  await assert.rejects(
    api("inbox/" + done.inbox[0].id + "/restore", {}),
    /unknown inbox/,
  );
});

test("muting is specific to an address and only a literal true can hide a reminder", () => {
  const db = new Store();
  try {
    db.db.exec("BEGIN");
    const item: Notice = {
      id: crypto.randomUUID(),
      source: "change",
      subject: "main",
      text: "Continue?",
      kind: "confirmation",
      questionId: "q",
      at: 0,
      action: { type: "send", target: "target" },
    };
    publish(db, item);
    disposition(db, item.id, "ignore", { questionId: "q" });
    const previous = db.get<Notice>("inbox", item.id);
    const next = { ...previous, id: crypto.randomUUID(), questionId: "new" };
    publish(db, next);
    assert(db.pendingNotices().some((n) => n.id === next.id && !n.muted));
    for (const value of [1, "true", {}, false]) {
      db.db
        .prepare(
          "UPDATE inbox SET body=json_set(body,'$.muted',json(?)) WHERE id=?",
        )
        .run(JSON.stringify(value), next.id);
      assert(db.pendingNotices().some((n) => n.id === next.id && !n.muted));
      assert.equal(
        db.snapshot().inbox.find((n) => n.id === next.id)?.muted,
        undefined,
      );
      assert.throws(
        () => disposition(db, next.id, "restore", { questionId: "new" }),
        /not ignored/,
      );
      disposition(db, next.id, "ignore", { questionId: "new" });
      assert(!db.pendingNotices().some((n) => n.id === next.id));
    }
    assert.deepEqual(db.get<Notice>("inbox", next.id).action, item.action);
    assert.throws(
      () => disposition(db, item.id, "restore", { questionId: "q" }),
      /unknown inbox/,
    );
  } finally {
    db.db.exec("ROLLBACK; DELETE FROM owner");
    db.db.close();
  }
});

test("ignoring a safety review preserves the writer and its address across detachment", () => {
  const db = new Store();
  try {
    db.db.exec("BEGIN");
    const s: Subject = {
      id: "writer",
      adapter: "fake",
      cwd: "/project",
      key: "/project",
      turns: 0,
      title: "Writer",
      resume: false,
      session: "sid",
    };
    db.create(s);
    const job = db.run(db.enqueue(s, "publish", true).runId);
    finish(db, job, "uncertain", "Writer may still be active");
    const review = db.snapshot().inbox.find((i) => i.source === job.id)!;
    assert.equal(review.requiresResolution, true);
    assert.throws(
      () =>
        db.tx(() => {
          disposition(db, review.id, "ignore", {});
          throw Error("rollback");
        }),
      /rollback/,
    );
    assert.deepEqual(db.get("inbox", review.id), review);
    disposition(db, review.id, "ignore", {});
    assert.throws(() => markRead(db, review.id), /resolution/);
    assert.equal(db.get<Notice>("inbox", review.id).muted, true);
    assert.equal(db.run(job.id).status, "uncertain");
    assert(db.active().some((r) => r.id === job.id));
    db.put("subjects", { ...s, detached: true });
    assert(!db.snapshot().inbox.some((i) => i.id === review.id));
    assert.throws(() => disposition(db, review.id, "restore", {}), /detached/);
    db.put("subjects", s);
    assert(db.snapshot().inbox.find((i) => i.id === review.id)?.muted);
    disposition(db, review.id, "restore", {});
    assert.deepEqual(db.get("inbox", review.id), review);
    finish(db, job, "failed", "Confirmed stopped");
    const advisory = db.snapshot().inbox.find((i) => i.source === job.id)!;
    assert.notEqual(advisory.id, review.id);
    assert.throws(
      () => disposition(db, review.id, "ignore", {}),
      /unknown inbox/,
    );
    disposition(db, advisory.id, "ignore", {});
    assert(!db.snapshot().inbox.some((i) => i.source === job.id));
  } finally {
    db.db.exec("ROLLBACK; DELETE FROM owner");
    db.db.close();
  }
});
