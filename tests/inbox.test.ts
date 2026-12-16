import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup } from "./fixture.ts";
import type { Run, Subject } from "../src/core/db.ts";

const home = mkdtempSync(join(tmpdir(), "aeolus-inbox-"));
process.env.AEOLUS_HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));
const { Store } = await import("../src/core/db.ts");
const { finish } = await import("../src/modules/sessions/index.ts");
const { markRead } = await import("../src/core/inbox.ts");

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
    db.db.close();
  }
});
