import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { freeAddress } from "./client-fixture.ts";
import { deletionFixture, git, safe, secret } from "./deletion-fixture.ts";
import { calls, setup } from "./fixture.ts";
import type { Run, Subject } from "../src/core/db.ts";
// @ts-expect-error Shared, uncompiled client module.
import { merge } from "../client/snapshot.js";
// @ts-expect-error Shared, uncompiled client module.
import { outstanding, windowTitle } from "../client/navigation.js";
const { home, parseConfig } = await import("../src/core/config.ts");
const { lastActivity } = await import("../src/core/archive.ts");
const { publish } = await import("../src/core/inbox.ts");
const { finish } = await import("../src/modules/sessions/index.ts");
const { proposeChange } =
  await import("../src/modules/mainstage/management.ts");
const { startWeb } = await import("../src/server/web.ts");
const uuid = () => crypto.randomUUID();
const hour = 60 * 60 * 1000;
const day = 24 * hour;

type Fixture = ReturnType<typeof deletionFixture>;

// Move everything recorded for a conversation into the past.
function backdate({ f }: Fixture, s: Pick<Subject, "id">, days: number) {
  const at = Date.now() - days * day;
  const sql = f.db.db;
  const own = "WHERE json_extract(body,'$.subject')=?";
  sql
    .prepare(`UPDATE entries SET body=json_set(body,'$.at',?) ${own}`)
    .run(at, s.id);
  for (const key of ["started", "ended", "answerAt"])
    sql
      .prepare(
        `UPDATE runs SET body=json_set(body,'$.${key}',?) ${own}
        AND json_type(body,'$.${key}') IS NOT NULL`,
      )
      .run(at, s.id);
  sql.prepare("UPDATE events SET at=? WHERE entity=?").run(at, s.id);
}
// A conversation with one settled turn, `days` ago.
function quiet(d: Fixture, title: string, days: number, cwd: string) {
  const { f } = d;
  const s = d.create(title, cwd);
  const { runId } = f.db.enqueue(s, title + " request");
  const r = f.db.run(runId);
  r.started = Date.now();
  finish(f.db, r, "completed", title + " result");
  backdate(d, s, days);
  return f.db.subject(s.id);
}
const archived = (d: Fixture) => d.f.db.snapshot().archived;
const lines = (d: Fixture) =>
  d.f.db
    .snapshot()
    .entries.filter(
      (e) => e.subject === "main" && /archived after/.test(e.text),
    )
    .map((e) => e.text);
const change = (
  d: Fixture,
  operation: "archive" | "restore",
  id: string,
  body: object = {},
) => d.http(`subjects/${id}/${operation}`, { requestId: uuid(), ...body });
// Run hourly checks from `from` until `to`, and what each one found.
function pass(d: Fixture, from: number, to: number) {
  for (let now = from; now <= to; now += hour)
    for (let n = 0; n < 4; n++) d.f.dispatcher.archive.tick(now + n);
}
const week = (d: Fixture, now = Date.now()) => {
  pass(d, now, now + 7 * day);
  return now + 7 * day;
};

test("the first check waits a week and then archives one conversation per tick", (t) => {
  const d = deletionFixture(t);
  const { f } = d;
  const cwd = d.newProject("many");
  const old = f.db.tx(() =>
    Array.from({ length: 50 }, (_, n) => quiet(d, "Old " + n, 90 - n, cwd)),
  );
  const young = quiet(d, "Young", 20, cwd);
  const looked = t.mock.method(f.dispatcher.worktrees, "leftovers");
  const now = Date.now();
  const { archive } = f.dispatcher;
  for (let n = 0; n < 7 * 24; n++) archive.tick(now + n * hour);
  assert.equal(archived(d).length, 0);
  assert.equal(looked.mock.callCount(), 0);
  // One tick looks. Each of the next ones changes one conversation at most.
  let at = now + 7 * day;
  archive.tick(at);
  assert.equal(archived(d).length, 0);
  for (let n = 1; n <= 50; n++) {
    assert.deepEqual(lines(d), []);
    archive.tick(at + n);
    assert.equal(archived(d).length, n);
  }
  assert.deepEqual(
    archived(d).map((s) => s.id),
    old.map((s) => s.id),
  );
  assert(archived(d).every((s) => s.reason === "age"));
  assert.deepEqual(lines(d), [
    "50 conversations archived after 30 days without activity",
  ]);
  // Git was not asked about the young one, and no reminder appears.
  assert.equal(looked.mock.callCount(), 50);
  assert.deepEqual(d.notices(), []);
  assert.deepEqual(
    f.db.snapshot().subjects.map((s) => s.id),
    [young.id],
  );
  // Ticks before the next check write nothing.
  const writes = () => f.db.db.prepare("SELECT total_changes() AS n").get()!.n;
  const before = writes();
  archive.tick(at + hour - 1);
  assert.equal(writes(), before);
});

test("a clock that jumps, a long sleep and a new start never archive at once", (t) => {
  const d = deletionFixture(t);
  const { f } = d;
  const cwd = d.newProject("clock");
  quiet(d, "First", 60, cwd);
  const now = Date.now();
  const count = () => archived(d).length;
  pass(d, now, now + 6 * day);
  assert.equal(count(), 0);
  // Forward by 40 days. The clock returns, so the stored check is ahead.
  pass(d, now + 46 * day, now + 46 * day + 3 * hour);
  assert.equal(count(), 0);
  pass(d, now + 6 * day, now + 12 * day);
  assert.equal(count(), 0, "a check in the future");
  pass(d, now + 12 * day, now + 13 * day);
  assert.equal(count(), 1, "a week after the clock returned");
  quiet(d, "Second", 60, cwd);
  // The daemon was off for more than a week.
  f.restart();
  pass(d, now + 21 * day, now + 26 * day);
  assert.equal(count(), 1, "a long sleep");
  // Off and on again.
  f.cfg.archive = { afterDays: 0 };
  f.restart();
  pass(d, now + 26 * day, now + 27 * day);
  assert.equal(count(), 1, "off");
  f.cfg.archive = undefined;
  f.restart();
  pass(d, now + 27 * day, now + 33 * day);
  assert.equal(count(), 1, "on again");
  pass(d, now + 33 * day, now + 34 * day);
  assert.equal(count(), 2);
  const line = "1 conversation archived after 30 days without activity";
  assert.deepEqual(lines(d), [line, line]);
});

test("a restart in the middle keeps the wait and counts the batch once", (t) => {
  const d = deletionFixture(t);
  const { f } = d;
  const cwd = d.newProject("restart");
  for (const title of ["One", "Two", "Three"]) quiet(d, title, 40, cwd);
  f.cfg.archive = { afterDays: 1 };
  f.restart();
  const now = Date.now();
  pass(d, now, now + 6 * day);
  f.restart();
  const at = now + 7 * day;
  const { archive } = f.dispatcher;
  archive.tick(at);
  archive.tick(at);
  assert.equal(archived(d).length, 1);
  assert.deepEqual(lines(d), []);
  f.restart();
  pass(d, at, at + hour);
  assert.equal(archived(d).length, 3);
  assert.deepEqual(lines(d), [
    "3 conversations archived after 1 day without activity",
  ]);
  f.restart();
  pass(d, at + 2 * hour, at + 3 * hour);
  assert.equal(lines(d).length, 1);
});

test("work, a decision, a worktree and a running operation keep a conversation", async (t) => {
  const d = deletionFixture(t);
  const { f } = d;
  const cwd = d.newProject("busy");
  const s = quiet(d, "Compiler", 60, cwd);
  const settled = f.db.all<Run>("runs")[0];
  const job = await d.job(s, settled.id);
  backdate(d, s, 60);
  const run = (fields: Partial<Run>) => () => {
    f.db.put("runs", {
      id: "extra",
      subject: s.id,
      status: "queued",
      text: "Later",
      ...fields,
    } as Run);
    return () => f.db.db.exec("DELETE FROM runs WHERE id='extra'");
  };
  const subject = (fields: Partial<Subject>) => () => {
    f.db.put("subjects", { ...s, ...fields });
    return () => f.db.put("subjects", s);
  };
  const notice = (fields: object) => () => {
    publish(f.db, {
      id: "decision",
      source: "decision",
      subject: s.id,
      kind: "review",
      text: "Decide",
      ...fields,
    });
    return () => f.db.db.exec("DELETE FROM inbox WHERE id='decision'");
  };
  const checkout = (state: string) => () => {
    const r = f.db.run(job.run);
    f.db.put("runs", {
      ...r,
      checkout: { ...r.checkout!, state },
    } as Run);
    return () => f.db.put("runs", r);
  };
  const obstacles: [string, () => () => void, RegExp][] = [
    ["queued", run({}), /in progress or queued/],
    ["running", run({ status: "running", attempt: "a" }), /in progress/],
    ["quota", run({ status: "waiting_quota" }), /in progress/],
    ["a job", run({ status: "delegated", parent: "p" }), /in progress/],
    ["waiting", run({ status: "waiting" }), /open question/],
    ["uncertain", run({ status: "uncertain" }), /outcome .* unknown/],
    ["rotation", subject({ rotatePending: true }), /rotation is pending/],
    ["removal", subject({ removing: "x" }), /deletion is in progress/],
    [
      "a held message",
      () => {
        f.db.put("inputs", {
          id: "held",
          subject: s.id,
          run: settled.id,
          status: "held",
          text: "Later",
        });
        return () => f.db.db.exec("DELETE FROM inputs WHERE id='held'");
      },
      /in progress or queued/,
    ],
    ["a question", notice({ kind: "question" }), /open question/],
    ["a confirmation", notice({ kind: "confirmation" }), /open question/],
    ["a review", notice({ requiresResolution: true }), /needs your decision/],
    ["an operation", checkout("creating"), /worktree operation/],
    [
      "an uncommitted file",
      () => {
        writeFileSync(join(job.path, "new"), "edit");
        return () => rmSync(join(job.path, "new"));
      },
      /unmerged commits or local files/,
    ],
    [
      "an unmerged commit",
      () => {
        writeFileSync(join(job.path, "file"), "change");
        git(job.path, "commit", "-qam", "work");
        return () => git(job.path, "reset", "-q", "--hard", "HEAD~1");
      },
      /unmerged commits or local files/,
    ],
  ];
  let now = week(d, Date.now() - 8 * day);
  assert.deepEqual(archived(d).length, 1, "the plain conversation");
  await change(d, "restore", s.id);
  Object.assign(s, f.db.subject(s.id));
  backdate(d, s, 60);
  for (const [name, set, reason] of obstacles) {
    const undo = set();
    const before = d.rows();
    now += hour;
    pass(d, now, now);
    assert.deepEqual(d.rows(), before, name);
    const { status, body } = await change(d, "archive", s.id);
    assert.equal(status, 409, name);
    assert.match(body.error, reason, name);
    assert.deepEqual(d.rows(), before, name);
    undo();
  }
  // An open decision of the console names it. Only the user may drop that.
  const { action, answer } = proposeChange(f.db, s, "delete");
  publish(f.db, {
    id: "open",
    source: "open",
    subject: "main",
    kind: "confirmation",
    text: answer!,
    action,
  });
  now += hour;
  pass(d, now, now);
  assert.equal(archived(d).length, 0);
  const unread = f.db.pendingNotices().filter((n) => n.subject === s.id);
  assert.equal(unread.length, 1, "an unread result does not count");
  const { status, body } = await change(d, "archive", s.id);
  assert.equal(status, 202, body.error);
  assert.equal(d.notices().length, 0);
  assert.deepEqual(archived(d), [
    {
      id: s.id,
      title: "Compiler",
      cwd,
      at: f.db.subject(s.id).archived!.at,
      reason: "user",
      lastActivity: lastActivity(f.db, s.id),
      unread: 1,
    },
  ]);
});

test("a message or another client between the check and its turn wins", async (t) => {
  const d = deletionFixture(t);
  const { f } = d;
  const cwd = d.newProject("race");
  const names = ["Written", "Restored", "Deleted", "Hidden", "Quiet"];
  const [written, restored, deleted, hidden, calm] = names.map((title, n) =>
    quiet(d, title, 60 - n, cwd),
  );
  const now = Date.now();
  const { archive } = f.dispatcher;
  for (let n = 0; n < 7 * 24; n++) archive.tick(now + n * hour);
  const at = now + 7 * day;
  archive.tick(at);
  // The check has listed all five.
  const { runId } = f.db.enqueue(written, "One more");
  finish(f.db, f.db.run(runId), "completed", "Done");
  assert.equal((await change(d, "archive", restored.id)).status, 202);
  assert.equal((await change(d, "restore", restored.id)).status, 202);
  const { stamp } = await d.preview(deleted);
  assert.equal((await d.remove(deleted, { stamp })).status, 202);
  assert.equal((await change(d, "archive", hidden.id)).status, 202);
  for (let n = 1; n < 10; n++) archive.tick(at + n);
  assert.deepEqual(
    archived(d).map(({ id, reason }) => [id, reason]),
    [
      [hidden.id, "user"],
      [calm.id, "age"],
    ],
  );
  assert.deepEqual(lines(d), [
    "1 conversation archived after 30 days without activity",
  ]);
});

test("a check waits while the console routes a request", (t) => {
  const d = deletionFixture(t);
  const { f } = d;
  quiet(d, "Old", 60, d.newProject("routing"));
  const now = Date.now();
  const { archive } = f.dispatcher;
  for (let n = 0; n < 7 * 24; n++) archive.tick(now + n * hour);
  const at = now + 7 * day;
  archive.tick(at);
  const { exchangeId } = f.stage.accept("Old: go on");
  for (let n = 1; n < 5; n++) archive.tick(at + n);
  assert.equal(archived(d).length, 0);
  // Nothing routes it without the console module.
  f.dispatcher.stage = undefined;
  archive.tick(at + 5);
  assert.equal(archived(d).length, 1);
  assert.equal(f.db.pendingExchanges()[0].id, exchangeId);
});

test("a restored conversation survives the next check, also after an older daemon", async (t) => {
  const d = deletionFixture(t);
  const { f } = d;
  const cwd = d.newProject("restored");
  const [first, second, third] = ["One", "Two", "Three"].map((title) =>
    quiet(d, title, 60, cwd),
  );
  const start = Date.now() - 8 * day;
  let now = week(d, start);
  assert.equal(archived(d).length, 3);
  assert.equal((await change(d, "restore", first.id)).status, 202);
  // An older daemon clears only what it knows and records the event.
  const old = f.db.subject(second.id);
  delete old.detached;
  f.db.put("subjects", old);
  f.restart();
  assert.equal(f.db.subject(second.id).archived, undefined);
  const visible = () => f.db.snapshot().subjects.map((s) => s.id);
  pass(d, now + hour, now + 5 * hour);
  assert.deepEqual(visible(), [first.id, second.id]);
  assert.deepEqual(
    archived(d).map((s) => s.id),
    [third.id],
  );
  // After another 30 quiet days both return to the archive.
  pass(d, now + 5 * hour, now + 32 * day);
  assert.deepEqual(visible(), []);
});

test("a conversation that was hidden by hand has no reason and can return or go", async (t) => {
  const d = deletionFixture(t);
  const { f } = d;
  const cwd = d.newProject("hidden");
  const s = quiet(d, "Hidden", 5, cwd);
  const other = quiet(d, "Other", 5, cwd);
  for (const x of [s, other]) {
    f.db.put("subjects", { ...x, detached: true });
    f.db.event("subject.detached", x.id);
  }
  f.restart();
  week(d);
  const rows = archived(d);
  assert.deepEqual(
    rows.map((x) => [x.id, x.reason, x.lastActivity]),
    [s, other].map((x) => [x.id, undefined, lastActivity(f.db, x.id)]),
  );
  assert(rows.every((x) => x.at >= x.lastActivity));
  // Archiving it again changes nothing.
  const before = f.db.subject(s.id);
  assert.equal((await change(d, "archive", s.id)).status, 202);
  assert.deepEqual(f.db.subject(s.id), before);
  assert.equal((await change(d, "restore", s.id)).status, 202);
  assert.equal(f.db.snapshot().subjects[0].id, s.id);
  const { stamp } = await d.preview(other);
  assert.equal((await d.remove(other, { stamp })).status, 202);
  assert.deepEqual(archived(d), []);
});

test("the archive retains only known appearance fields across a restore", async (t) => {
  const d = deletionFixture(t);
  const { db } = d.f;
  const s = quiet(d, "Trace", 2, d.newProject("icons"));
  db.put("subjects", {
    ...s,
    titleIcon: "chip",
    appearance: { icon: "flask", color: "teal", future: secret },
  });
  assert.equal((await change(d, "archive", s.id)).status, 202);
  const [tile] = archived(d);
  assert.equal(tile.titleIcon, "chip");
  assert.deepEqual(tile.appearance, { icon: "flask", color: "teal" });
  assert(!JSON.stringify(tile).includes(secret));
  assert.equal((await change(d, "restore", s.id)).status, 202);
  assert.deepEqual(db.snapshot().subjects[0].appearance, tile.appearance);

  db.put("subjects", {
    ...db.subject(s.id),
    titleIcon: secret,
    appearance: { icon: secret, color: secret },
  });
  assert.equal((await change(d, "archive", s.id)).status, 202);
  const [unknown] = archived(d);
  assert(!("appearance" in unknown));
  assert(!("titleIcon" in unknown));
  assert(!JSON.stringify(unknown).includes(secret));
});

test("clients archive and restore once and an archived conversation can be deleted", async (t) => {
  const d = deletionFixture(t);
  const { f } = d;
  const c = await d.seed("Compiler", secret);
  // Merge the worktree, so that it holds no work.
  git(c.s.cwd, "merge", "-q", c.unmerged.branch);
  const request = { requestId: uuid() };
  const [first, retry, other] = await Promise.all([
    change(d, "archive", c.s.id, request),
    change(d, "archive", c.s.id, request),
    change(d, "archive", c.s.id),
  ]);
  for (const { status, body } of [first, retry, other]) {
    assert.equal(status, 202, body.error);
    assert.equal(body.subjectId, c.s.id);
  }
  assert.deepEqual(first.body, retry.body);
  const events = (topic: string) =>
    f.db.db.prepare("SELECT count(*) n FROM events WHERE topic=?").get(topic)!
      .n;
  assert.equal(events("subject.archived"), 1);
  const view = f.db.snapshot();
  assert.equal(view.subjects.length + view.runs.length, 0);
  assert.deepEqual(Object.keys(view.archived[0]).sort(), [
    "at",
    "cwd",
    "id",
    "lastActivity",
    "reason",
    "title",
    "unread",
  ]);
  assert(!JSON.stringify(view.archived).includes(secret));
  for (const [path, body] of [
    [`subjects/${c.s.id}/send`, { text: "Go on" }],
    [`subjects/${c.s.id}/rotate`, {}],
    [`subjects/${c.s.id}/configure`, { delegation: "off" }],
  ] as const) {
    const refused = await d.http(path, { requestId: uuid(), ...body });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /is archived. Restore it first/);
  }
  const { stamp } = await d.preview(c.s);
  assert.equal(
    (await change(d, "restore", c.s.id, { stamp: "0".repeat(64) })).status,
    409,
  );
  assert.equal((await change(d, "restore", c.s.id, { stamp })).status, 202);
  assert.equal(f.db.snapshot().runs.length, view.runs.length + 4);
  assert.equal((await change(d, "restore", c.s.id)).status, 202);
  assert.equal(events("subject.restored"), 1);
  for (const [id, body, error] of [
    ["main", {}, /console cannot be archived/],
    [uuid(), {}, /Unknown conversation/],
    [c.s.id, { force: true }, /Unexpected field/],
    [c.s.id, { stamp: 1 }, /Invalid conversation stamp/],
  ] as const) {
    const refused = await change(d, "archive", id, body);
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, error);
  }
  assert.equal((await change(d, "archive", c.s.id)).status, 202);
  const preview = await d.preview(c.s);
  assert.equal(preview.blocked, undefined);
  assert.equal((await d.remove(c.s, { stamp: preview.stamp })).status, 202);
  await d.settle();
  assert.deepEqual(archived(d), []);
  assert.deepEqual(
    d.stored(c).filter(([name]) => !/retired$/.test(name)),
    [],
  );
  const gone = await change(d, "restore", c.s.id);
  assert.match(gone.body.error, /is deleted/);
});

test("the replies of an archived conversation wait in no count until it returns", async (t) => {
  const d = deletionFixture(t);
  const cwd = d.newProject("counts");
  const [s] = ["Compiler", "Reader"].map((title) => quiet(d, title, 5, cwd));
  const seen = () => {
    const state = d.f.db.snapshot();
    return [
      outstanding(state).unread,
      windowTitle(state, "chat", "main").title,
      state.inbox.filter((i) => i.subject === s.id).length,
      state.archived.map((a) => a.unread),
    ];
  };
  assert.deepEqual(seen(), [2, "(2) Aeolus", 1, []]);
  await change(d, "archive", s.id);
  assert.deepEqual(seen(), [1, "(1) Aeolus", 0, [1]]);
  // A client that still has the old list cannot read it meanwhile.
  await change(d, "restore", s.id);
  assert.deepEqual(seen(), [2, "(2) Aeolus", 1, []]);
});

test("a browser receives the archive in full and in an update", async (t) => {
  const d = deletionFixture(t);
  const s = quiet(d, "Compiler", 5, d.newProject("browser"));
  const listen = await freeAddress();
  const web = await startWeb(d.f.dispatcher, listen);
  t.after(() => web.close());
  const origin = "http://" + listen;
  const headers = {
    authorization:
      "Bearer " + readFileSync(join(home, "web.token"), "utf8").trim(),
    origin,
    "content-type": "application/json",
  };
  const get = async (path: string) =>
    (await (await fetch(origin + path, { headers })).json()) as any;
  const initial = await get("/v1/snapshot");
  assert.deepEqual(initial.state.archived, []);
  assert.deepEqual(initial.state.features.subjects.slice(-2), [
    "archive",
    "restore",
  ]);
  const post = (init: object) =>
    fetch(`${origin}/v1/subjects/${s.id}/archive`, {
      method: "POST",
      headers,
      body: JSON.stringify({ requestId: uuid() }),
      ...init,
    });
  assert.equal((await post({ headers: { origin } })).status, 401);
  assert.equal(archived(d).length, 0);
  assert.equal((await post({})).status, 202);
  const delta = await get("/v1/snapshot?since=" + initial.revision);
  assert.equal(delta.base, initial.revision);
  const full = await get("/v1/snapshot");
  assert.deepEqual(merge(initial, delta), full);
  assert.deepEqual(full.state.archived, archived(d));
  assert.equal(full.state.archived[0].title, "Compiler");
  assert.equal(full.state.archived[0].reason, "user");
  // The settings page names the limit.
  assert.equal(full.state.archiveAfterDays, 30);
});

test("settings accept whole days and zero, and refuse anything else", () => {
  const parse = (archive: unknown) =>
    parseConfig({ archive }, "/example").archive;
  assert.equal(parse(undefined), undefined);
  assert.deepEqual(parse({ afterDays: 0 }), { afterDays: 0 });
  assert.deepEqual(parse({ afterDays: 90 }), { afterDays: 90 });
  for (const value of [
    null,
    [],
    30,
    {},
    { afterDays: -1 },
    { afterDays: 1.5 },
    { afterDays: "30" },
    { afterDays: null },
    { afterDays: 30, days: 1 },
  ])
    assert.throws(() => parse(value), /Set archive.afterDays to a whole/);
});

test("a daemon without the console archives and restores across a crash", async (t) => {
  const f = await setup();
  t.after(f.close);
  const { subjectId } = await f.follow("remember this");
  await f.until((s) => s.runs[0]?.status === "completed");
  const file = join(f.dir, "config", "config.json");
  const settings = readFileSync(file, "utf8");
  const modules = { mainstage: { enabled: false } };
  await f.restart(() =>
    writeFileSync(file, JSON.stringify({ ...JSON.parse(settings), modules })),
  );
  assert.equal((await f.api()).mainstage, false);
  const path = `subjects/${subjectId}/`;
  await f.api(path + "archive", {});
  await f.restart(() => {});
  const hidden = await f.api();
  assert.deepEqual(
    [hidden.subjects.length, hidden.runs.length, hidden.archived[0].id],
    [0, 0, subjectId],
  );
  await f.api(path + "restore", {});
  await f.restart(() => writeFileSync(file, settings));
  await f.api(path + "send", { text: "and this" });
  await f.until((s) => s.runs[1]?.status === "completed");
  // The native session was never touched, so it goes on.
  const [first, second] = calls(f.cwd);
  assert.equal(second.session_id, first.session_id);
});

// The released daemon reads and writes a copy of the state.
const earlier = "v0.1.6";
const root = fileURLToPath(new URL("..", import.meta.url));
const tagged =
  spawnSync("git", ["cat-file", "-e", earlier + "^{commit}"], { cwd: root })
    .status === 0;
test(
  "an older daemon hides archived conversations and its restore survives a check",
  { skip: tagged ? false : "git tag " + earlier + " is not available" },
  async (t) => {
    const d = deletionFixture(t);
    const cwd = d.newProject("older");
    const shown = quiet(d, "Parser " + safe, 5, cwd);
    const [kept, back] = ["Kept", "Back"].map((title) =>
      quiet(d, `${title} ${secret}`, 60, cwd),
    );
    // The older writer knows neither the suggested mark nor the override.
    const appearance = { icon: "radio", color: "grape" } as const;
    d.f.db.put("subjects", { ...back, titleIcon: "flask", appearance });
    week(d, Date.now() - 8 * day);
    assert.equal(archived(d).length, 2);
    const dir = mkdtempSync("/tmp/aeolus-archive-old-");
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync("sh", [
      "-c",
      'git -C "$1" archive "$2" src | tar -x -C "$3"',
      "sh",
      root,
      earlier,
      dir,
    ]);
    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
    const state = join(dir, "state");
    mkdirSync(state, { mode: 0o700 });
    const file = join(state, "state.sqlite");
    d.f.db.db.prepare("VACUUM INTO ?").run(file);
    const copy = new DatabaseSync(file);
    copy.exec("DELETE FROM owner");
    copy.close();
    const script = `
      const [current, older, dir, back] = process.argv.slice(1);
      const old = await import(older + "/src/core/db.ts");
      const { proposeChange, changeVisibility } = await import(older + "/src/modules/mainstage/management.ts");
      const o = new old.Store();
      const before = o.snapshot();
      let refused;
      try { o.managed(back); } catch (e) { refused = String(e); }
      o.tx(() => changeVisibility(o, proposeChange(o, o.subject(back), "restore").action));
      const after = o.snapshot();
      o.db.exec("DELETE FROM owner"); o.db.close();
      const { Store } = await import(current + "/src/core/db.ts");
      const { Architects } = await import(current + "/src/modules/architects/index.ts");
      const { Dispatcher } = await import(current + "/src/control/dispatcher.ts");
      const db = new Store();
      const cfg = { dir, architect: { adapter: "claude" }, executors: {} };
      const { archive } = new Dispatcher(db, cfg, new Architects(), {}, {});
      const hour = 60 * 60 * 1000;
      for (let n = 0; n <= 8 * 24; n++)
        for (let i = 0; i < 4; i++) archive.tick(Date.now() + n * hour + i);
      console.log(JSON.stringify({ before, refused, after, now: db.snapshot() }));
      db.db.close();
    `;
    const out = JSON.parse(
      execFileSync(
        process.execPath,
        ["--input-type=module", "-e", script, root, dir, dir, back.id],
        { env: { ...process.env, AEOLUS_HOME: state }, encoding: "utf8" },
      ),
    );
    const ids = (list: { id: string }[]) => list.map((s) => s.id);
    assert.deepEqual(ids(out.before.subjects), [shown.id]);
    assert(!JSON.stringify(out.before).includes(secret));
    assert.match(out.refused, /Restore it first/);
    assert.deepEqual(ids(out.after.subjects), [shown.id, back.id]);
    assert.deepEqual(ids(out.now.subjects), [shown.id, back.id]);
    const restored = out.now.subjects[1];
    assert.equal(restored.titleIcon, "flask");
    assert.deepEqual(restored.appearance, appearance);
    assert.deepEqual(ids(out.now.archived), [kept.id]);
  },
);
