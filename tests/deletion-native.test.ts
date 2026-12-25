// The native sessions of a deleted conversation, with scripted clients.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { renameSync, symlinkSync } from "node:fs";
import { setImmediate as turn } from "node:timers/promises";
import { deletionFixture, git, secret } from "./deletion-fixture.ts";
import type { Run, Subject } from "../src/core/db.ts";
import type { Candidate } from "../src/contracts/session.ts";
const { SessionOccupied } = await import("../src/contracts/session.ts");
const { identity } = await import("../src/core/config.ts");
const { attach, discover, loadSelected } =
  await import("../src/modules/sessions/external.ts");
const { replace, select } = await import("../src/modules/sessions/bindings.ts");
const uuid = () => crypto.randomUUID();

function fixture(t: TestContext) {
  const d = deletionFixture(t);
  const { f, native, catalog } = d;
  const subject = (s: Subject) => f.db.subject(s.id);
  const lookup = (cwd: string) =>
    discover(f.db, f.cfg, catalog, new AbortController().signal, { cwd });
  const candidate = (cwd: string, id: string = uuid()): Candidate => ({
    adapter: "claude",
    profile: d.profile,
    id,
    title: "Adopted",
    revision: "revision " + id,
    updatedAt: 42,
    cwd,
    key: cwd,
  });
  // The session that the user opened in the client and connected.
  function adopt(cwd: string) {
    const c = candidate(cwd);
    native.stored.set(c.id, { adapter: "claude", cwd });
    const messages = [{ role: "user" as const, text: secret }];
    return attach(f.db, f.cfg, { candidate: c, messages });
  }
  // What the dispatcher records for a turn. A client that chooses the ID
  // itself reports it. Only a finished turn confirms the binding.
  function launch(s: Subject, reported?: string, finished = true) {
    const profile = catalog.get(s.adapter).sessions?.profile();
    const { runId } = f.db.enqueue(s, "Go on");
    const attempt = uuid();
    const session = reported ?? s.session;
    f.db.put("attempts", {
      id: attempt,
      run: runId,
      generation: s.generation,
      nativeSession: reported,
      started: 1,
      finished: 2,
    } as { id: string });
    f.db.put("runs", {
      ...f.db.run(runId),
      status: finished ? "completed" : "cancelled",
      attempt,
      architect: s.adapter,
      generation: s.generation,
      session,
    } as Run);
    const change = finished ? { session, resume: true } : {};
    f.db.put("subjects", { ...subject(s), profile, ...change });
    native.stored.set(session, { adapter: s.adapter, cwd: s.cwd });
    return session;
  }
  // The daemon's loop without Git or files.
  async function pass(times = 6) {
    for (let n = 0; n < times; n++) {
      f.dispatcher.deletions.tick(d.clock());
      for (let i = 0; i < 20; i++) await turn();
    }
  }
  const reviews = () =>
    d
      .notices()
      .filter((n) => n.kind === "review")
      .map(d.message);
  const reserved = () =>
    f.db.db
      .prepare("SELECT id,body FROM deletion_journal WHERE kind='session'")
      .all()
      .map(({ id, body }) => [id, JSON.parse(String(body)).state]);
  async function confirm(s: Subject, body: object = {}) {
    const { stamp } = await d.preview(s);
    const answer = await d.remove(s, { stamp, ...body });
    assert.equal(answer.status, 202, answer.body.error);
  }
  // One conversation with several finished generations.
  function rotated(title: string, count: number) {
    const s = d.create(title, d.newProject(title.toLowerCase()), {
      resume: false,
      session: uuid(),
    });
    const ids = [launch(s)];
    while (ids.length < count) {
      replace(f.db, subject(s), "Rotation");
      ids.push(launch(subject(s)));
    }
    return { s: subject(s), ids };
  }
  return {
    ...d,
    subject,
    lookup,
    candidate,
    adopt,
    launch,
    pass,
    reviews,
    reserved,
    confirm,
    rotated,
  };
}

for (const adopted of [undefined, false, true])
  test(`all generations of all clients are deleted with adopted ${adopted}`, async (t) => {
    const d = fixture(t);
    const { f, native, subject, launch } = d;
    const cwd = d.newProject("compiler");
    const s = d.adopt(cwd);
    const first = s.session;
    launch(s);
    select(f.db, subject(s), "codex", null);
    const thread = launch(subject(s), uuid());
    replace(f.db, subject(s), "Rotation");
    // Codex reported an ID and the user cancelled the first turn.
    const cancelled = launch(subject(s), uuid(), false);
    const placeholder = subject(s).session;
    replace(f.db, subject(s), "Cancelled initial attempt");
    select(f.db, subject(s), "agy", null);
    const foreign = launch(subject(s), uuid());
    select(f.db, subject(s), "claude", null);
    assert.equal(subject(s).session, first);
    replace(f.db, subject(s), "Rotation");
    // A first turn that failed before the client confirmed anything.
    const failed = launch(subject(s), undefined, false);
    replace(f.db, subject(s), "Rotation");
    const unused = subject(s).session;
    const { sessions } = await d.preview(s);
    assert.equal(native.finds.length, 0);
    assert.deepEqual(sessions, {
      client: "claude",
      created: 3,
      adopted: 1,
      unsupported: 1,
      clients: [
        { client: "codex", created: 2, adopted: 0, unsupported: 0 },
        { client: "agy", created: 0, adopted: 0, unsupported: 1 },
        { client: "claude", created: 1, adopted: 1, unsupported: 0 },
      ],
    });
    await d.confirm(s, { adopted });
    await d.settle();
    const expected = [thread, cancelled, failed, ...(adopted ? [first] : [])];
    assert.deepEqual(native.removals.toSorted(), expected.toSorted());
    assert(
      ![placeholder, unused, foreign].some((x) => native.finds.includes(x)),
    );
    assert.deepEqual(d.reviews(), []);
    assert.deepEqual(d.reserved(), []);
    // The user kept the adopted session, so a lookup can offer it again.
    const { options } = await d.lookup(cwd);
    assert.deepEqual(
      options.map((o) => o.id),
      adopted ? [] : [first],
    );
    assert.equal(f.db.snapshot().subjects.length, 0);
  });

test("a session of another conversation is never deleted", async (t) => {
  const d = fixture(t);
  const { f, native } = d;
  const { s, ids } = d.rotated("Compiler", 5);
  const [current, parked, ran, reported, own] = ids;
  const other = d.create("Parser", d.newProject("parser"), {
    session: current,
  });
  f.db.put("sessions", {
    id: uuid(),
    subject: other.id,
    adapter: "claude",
    session: parked,
  } as { id: string });
  const run = f.db.run(f.db.enqueue(other, "Work").runId);
  f.db.put("runs", { ...run, session: ran, status: "completed" });
  f.db.put("attempts", {
    id: uuid(),
    run: run.id,
    nativeSession: reported,
  } as { id: string });
  assert.equal((await d.preview(s)).sessions.created, 1);
  await d.confirm(s);
  await d.settle();
  assert.deepEqual(native.removals, [own]);
  assert.deepEqual(d.reviews(), []);

  // An older daemon does not know the journal and can connect the session.
  const later = d.rotated("Linker", 1);
  await d.confirm(later.s);
  d.create("Later", later.s.cwd, { session: later.ids[0] });
  await d.settle();
  assert.deepEqual(native.removals, [own]);
  assert.deepEqual(d.reserved(), []);
  assert.deepEqual(d.reviews(), []);
});

test("a new session after the preview refuses the confirmation", async (t) => {
  const d = fixture(t);
  const { s } = d.rotated("Compiler", 1);
  const { stamp } = await d.preview(s);
  // A worker that is still settling reports the ID of its client.
  const run = d.f.db.all<Run>("runs")[0];
  const attempt = d.f.db.get<{ id: string }>("attempts", run.attempt!);
  d.f.db.put("attempts", { ...attempt, nativeSession: uuid() } as {
    id: string;
  });
  const { status, body } = await d.remove(s, { stamp });
  assert.equal(status, 409);
  assert.match(body.error, /Nothing was deleted/);
});

test("a session that only an old run names is reported and not deleted", async (t) => {
  const d = fixture(t);
  const { f, native } = d;
  const { s, ids } = d.rotated("Compiler", 1);
  // Early releases stored no generation and no profile with a run.
  const old = uuid();
  native.stored.set(old, { adapter: "claude", cwd: s.cwd });
  const run = f.db.run(f.db.enqueue(s, "Early work").runId);
  f.db.put("runs", { ...run, session: old, status: "completed" });
  assert.equal((await d.preview(s)).sessions.created, 2);
  await d.confirm(s);
  await d.settle();
  assert.deepEqual(native.removals, ids);
  const [text, ...more] = d.reviews();
  assert.equal(more.length, 0);
  assert(text.includes(`claude · ${old} · The client is not enabled or`));
});

test("a restart never repeats a request and looks for its effect", async (t) => {
  const d = fixture(t);
  const { f, native } = d;
  const { s, ids } = d.rotated("Compiler", 4);
  await d.confirm(s);
  // Stopped before anything was sent.
  f.restart();
  assert.equal(native.removals.length, 0);
  assert.deepEqual(
    d.reserved().map(([, state]) => state),
    Array(4).fill("pending"),
  );
  // Each daemon stops at the same point: the request has no answer yet.
  const effects = [true, false, true];
  for (const applied of effects) {
    const sent = Promise.withResolvers<string>();
    native.remove = (id) => {
      sent.resolve(id);
      return new Promise(() => {});
    };
    f.dispatcher.deletions.tick(d.clock());
    const id = await sent.promise;
    assert.equal(
      d.reserved().find(([key]) => key === "claude/" + id)![1],
      "sent",
    );
    if (applied) native.stored.delete(id);
    native.remove = undefined;
    f.restart();
    await d.pass(1);
  }
  await d.settle();
  assert.equal(native.removals.length, 4);
  assert.deepEqual(native.removals.toSorted(), ids.toSorted());
  const kept = native.removals[1];
  assert.deepEqual([...native.stored.keys()], [kept]);
  const [text, ...more] = d.reviews();
  assert.equal(more.length, 0);
  assert(text.includes(`claude · ${kept} · The client did not confirm`));
  for (const id of ids) assert.equal(text.includes(id), id === kept);
  assert.deepEqual(d.reserved(), [["claude/" + kept, undefined]]);
  f.restart();
  await d.pass();
  assert.equal(native.removals.length, 4);
  assert.equal(d.reviews().length, 1);
});

test("a lost answer is checked once and a failure is reported once", async (t) => {
  const d = fixture(t);
  const { native, f } = d;
  const { s, ids } = d.rotated("Compiler", 7);
  const [lost, refused, open, busy, broken, unreadable, gone] = ids;
  native.stored.delete(gone);
  native.stored.delete(unreadable);
  native.unreadable.add(unreadable);
  native.remove = (id) => {
    if (id === lost) native.stored.delete(id);
    if (id === lost || id === refused) throw Error("Lost " + secret);
  };
  const activity = { status: "busy" as const };
  native.look = (id) => {
    if (id === open) throw new SessionOccupied({ status: "open" });
    if (id === broken) throw Error("Failed " + secret);
    if (id === busy)
      return [{ id, title: secret, updatedAt: 1, revision: "1", activity }];
  };
  await d.confirm(s);
  await d.settle();
  assert.deepEqual(native.removals.toSorted(), [lost, refused].toSorted());
  const [text, ...more] = d.reviews();
  assert.equal(more.length, 0);
  const [head, ...lines] = text.split("\n");
  assert.match(head, /^Deleted · Compiler\. Aeolus could not delete/);
  assert.deepEqual(
    lines.toSorted(),
    [
      `claude · ${refused} · The client did not confirm the deletion.`,
      `claude · ${open} · The session is open in another client.`,
      `claude · ${busy} · The session is open in another client.`,
      `claude · ${broken} · The client could not check the session.`,
      `claude · ${unreadable} · The client could not check the session.`,
    ].toSorted(),
  );
  assert(!JSON.stringify(d.rows()).includes(secret));
  assert.equal(f.db.snapshot().subjects.length, 0);
  // They can remain, but they do not come back on their own.
  native.look = undefined;
  const left = [refused, open, busy, broken, unreadable];
  assert.deepEqual(
    d.reserved().toSorted(),
    left.map((id) => ["claude/" + id, undefined]).toSorted(),
  );
  native.stored.set(uuid(), { adapter: "claude", cwd: s.cwd });
  const { options } = await d.lookup(s.cwd);
  assert.equal(options.length, 1);
  assert(!ids.includes(options[0].id));
  const c = d.candidate(s.cwd, open);
  await assert.rejects(
    loadSelected(f.db, f.cfg, d.catalog, new AbortController().signal, c),
    /belongs to a deleted conversation/,
  );
  assert.throws(
    () => attach(f.db, f.cfg, { candidate: c, messages: [] }),
    /belongs to a deleted conversation/,
  );
  const requests = native.finds.length;
  f.restart();
  await d.pass();
  assert.equal(native.finds.length, requests);
  assert.equal(d.reviews().length, 1);
});

test("files of a session without a transcript go too", async (t) => {
  const d = fixture(t);
  const { native } = d;
  const { s, ids } = d.rotated("Compiler", 3);
  const [clean, stuck, gone] = ids;
  for (const id of ids) native.stored.delete(id);
  native.data.add(clean).add(stuck);
  native.remove = (id) => {
    if (id === stuck) throw Error("Failed");
  };
  await d.confirm(s);
  await d.settle();
  assert.deepEqual(native.removals.toSorted(), [clean, stuck].toSorted());
  const [text, ...more] = d.reviews();
  assert.equal(more.length, 0);
  assert(text.includes(`claude · ${stuck} · The client did not confirm`));
  assert(!text.includes(clean) && !text.includes(gone));
});

test("a changed client or project keeps the session", async (t) => {
  const d = fixture(t);
  const { native, f } = d;
  const cases: [string, RegExp, (s: Subject) => void][] = [
    [
      "Profile",
      /uses another profile/,
      (s) => f.db.put("subjects", { ...s, profile: "other" }),
    ],
    [
      "Unknown",
      /uses another profile/,
      (s) => f.db.put("subjects", { ...s, profile: undefined }),
    ],
    ["Disabled", /not enabled/, () => (f.cfg.architect.enabled = ["codex"])],
    ["Missing", /directory changed/, (s) => renameSync(s.cwd, s.cwd + "-old")],
    [
      "Linked",
      /directory changed/,
      (s) => {
        renameSync(s.cwd, s.cwd + "-old");
        symlinkSync(s.cwd + "-old", s.cwd);
      },
    ],
    [
      "Nested",
      /directory changed/,
      (s) => {
        renameSync(s.cwd + "/.git", s.cwd + "-git");
        git(s.cwd + "/..", "init", "-q");
      },
    ],
  ];
  for (const [n, [title, reason, change]] of cases.entries()) {
    const { s, ids } = d.rotated(title, 1);
    change(s);
    await d.confirm(s);
    await d.settle();
    f.cfg.architect.enabled = undefined;
    const texts = d.reviews().filter((text) => text.includes(ids[0]));
    assert.equal(texts.length, 1, title);
    assert.match(texts[0], reason, title);
    assert.equal(d.reviews().length, n + 1);
    assert(native.stored.has(ids[0]));
  }
  assert.deepEqual(native.finds, []);
  assert.deepEqual(native.removals, []);
});

test(
  "native sessions wait for the processes and worktrees of the conversation",
  { skip: process.platform !== "linux" && "Linux evidence required" },
  async (t) => {
    const d = fixture(t);
    const { native, f } = d;
    const c = await d.seed("Compiler", secret);
    const other = d.rotated("Parser", 1);
    const worker = spawn("sleep", ["600"], { stdio: "ignore" });
    t.after(() => worker.kill("SIGKILL"));
    await once(worker, "spawn");
    f.db.put("attempts", {
      ...f.db.get<{ id: string }>("attempts", c.attempt),
      pid: worker.pid,
      birth: identity(worker.pid!),
    } as { id: string });
    await d.confirm(c.s);
    await d.confirm(other.s);
    // Another conversation does not have to wait.
    await d.pass();
    assert.deepEqual(native.removals, other.ids);
    const exit = once(worker, "exit");
    worker.kill("SIGKILL");
    await exit;
    await d.pass();
    assert.deepEqual(
      new Set(d.unfinished().map((row) => row.kind)),
      new Set(["scratch", "session", "worktree"]),
    );
    assert.deepEqual(native.finds, other.ids);
    await d.settle();
    assert.deepEqual(
      native.removals.toSorted(),
      [...other.ids, ...c.sessions].toSorted(),
    );
  },
);

test("a stopping daemon ends a look and waits for a sent request", async (t) => {
  const d = fixture(t);
  const { native, f } = d;
  const { s, ids } = d.rotated("Compiler", 1);
  await d.confirm(s);
  const looking = Promise.withResolvers<void>();
  native.look = (_, signal) => {
    looking.resolve();
    return new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason)),
    );
  };
  f.dispatcher.deletions.tick(d.clock());
  f.dispatcher.deletions.tick(d.clock());
  await looking.promise;
  await f.dispatcher.deletions.shutdown();
  assert.deepEqual(d.reserved(), [["claude/" + ids[0], "pending"]]);
  f.dispatcher.deletions.tick(d.clock());
  assert.equal(native.finds.length, 1);
  native.look = undefined;
  f.restart();
  const sent = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  native.remove = () => {
    sent.resolve();
    return answer.promise;
  };
  f.dispatcher.deletions.tick(d.clock());
  await sent.promise;
  let stopped = false;
  const stop = f.dispatcher.deletions.shutdown().then(() => (stopped = true));
  for (let i = 0; i < 20; i++) await turn();
  assert.equal(stopped, false);
  assert.deepEqual(d.reserved(), [["claude/" + ids[0], "sent"]]);
  answer.resolve();
  await stop;
  assert.deepEqual(d.reserved(), []);
  f.restart();
  await d.pass();
  assert.deepEqual(native.removals, ids);
  assert.deepEqual(d.reviews(), []);
});

test("a lookup that a deletion overtakes does not offer its session", async (t) => {
  const d = fixture(t);
  const { native, f } = d;
  const { s, ids } = d.rotated("Compiler", 1);
  const listed = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  native.look = (id) => {
    if (id !== "list") return;
    listed.resolve();
    return gate.promise;
  };
  const found = d.lookup(s.cwd);
  await listed.promise;
  await d.confirm(s);
  await d.settle();
  assert.deepEqual(native.removals, ids);
  assert.deepEqual(d.reserved(), []);
  gate.resolve();
  assert.deepEqual((await found).options, []);
  assert.equal(f.db.snapshot().subjects.length, 0);
});
