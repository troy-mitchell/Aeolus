import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  deletionFixture,
  safe,
  secret,
  stateFiles,
} from "./deletion-fixture.ts";
import { calls, setup } from "./fixture.ts";
import type { Run, Subject } from "../src/core/db.ts";
import type { Inference } from "../src/contracts/model.ts";
// @ts-expect-error Shared, uncompiled client module.
import { merge } from "../client/snapshot.js";
const { home } = await import("../src/core/config.ts");
const { artifacts, forget } = await import("../src/core/cleanup.ts");
const { startWeb } = await import("../src/server/web.ts");
const uuid = () => crypto.randomUUID();
const word = "0".repeat(64);

test("two clients and a lost response end with one deletion", async (t) => {
  const d = deletionFixture(t);
  const { f } = d;
  const c = await d.seed("Compiler", secret);
  await d.seed("Parser", safe);
  const { stamp } = await d.preview(c.s);
  const request = { requestId: uuid(), stamp };
  const [first, second, other] = await Promise.all([
    d.remove(c.s, request),
    d.remove(c.s, request),
    d.remove(c.s, { stamp }),
  ]);
  for (const { status, body } of [first, second, other]) {
    assert.equal(status, 202, body.error);
    assert.equal(body.subjectId, c.s.id);
  }
  assert.deepEqual(first.body, second.body);
  const after = f.db.seq();
  const rows = d.rows();
  f.restart();
  // The same request, also with another preview, answers from its receipt.
  assert.deepEqual(await d.remove(c.s, request), first);
  assert.equal(f.db.seq(), after);
  assert.equal((await d.remove(c.s, { ...request, stamp: word })).status, 409);
  const late = await d.remove(c.s, { stamp: word });
  assert.equal(late.status, 202);
  assert.deepEqual(late.body, { subjectId: c.s.id, throughSeq: after });
  assert.equal(f.db.snapshot().deleted.length, 1);
  assert.equal(
    d.rows().filter((row) => /"subject.deleted"/.test(row)).length,
    1,
  );
  const grown = d.rows().filter((row) => !rows.includes(row));
  assert(
    grown.every((row) => /^(receipts|owner) /.test(row)),
    grown.join("\n"),
  );
  const { status, body } = await d.http(`subjects/${c.s.id}/deletion`);
  assert.equal(status, 409);
  assert.match(body.error, /already deleted/);
});

test("a change after the preview refuses the confirmation", async (t) => {
  const d = deletionFixture(t);
  const { f } = d;
  const c = await d.seed("Compiler", secret, true);
  const changes: Record<string, () => void> = {
    "a new message": () => f.db.enqueue(f.db.subject(c.s.id), "One more"),
    "a held message": () =>
      f.db.put("inputs", {
        id: uuid(),
        subject: c.s.id,
        run: c.runId,
        status: "held",
        text: "Later",
      } as never),
    "a result": () => f.db.entry(c.s.id, "Architect", "Finished", c.runId),
    "a new name": () =>
      f.db.put("subjects", { ...f.db.subject(c.s.id), title: "Renamed" }),
    "another binding": () =>
      f.db.put("subjects", { ...f.db.subject(c.s.id), session: uuid() }),
    "new work in a worktree": () =>
      writeFileSync(join(c.clean.path, "new"), "edit"),
  };
  for (const [name, change] of Object.entries(changes)) {
    const { stamp } = await d.preview(c.s);
    assert.equal((await d.preview(c.s)).stamp, stamp);
    change();
    const before = [d.rows(), [...stateFiles()]];
    const { status, body } = await d.remove(c.s, { stamp });
    assert.equal(status, 409, name);
    assert.match(body.error, /changed. Nothing was deleted. Review it/, name);
    assert.deepEqual([d.rows(), [...stateFiles()]], before, name);
  }
  assert.equal((await d.preview(c.s)).worktrees.length, 2);
});

test("work, a rotation and a running operation refuse without a change", async (t) => {
  const d = deletionFixture(t);
  const { f } = d;
  const c = await d.seed("Compiler", secret, true);
  const run = f.db.run(c.runId);
  const child = f.db.run(c.child);
  const s = f.db.subject(c.s.id);
  const status = (r: Run, status: Run["status"]) => ({
    set: () => f.db.put("runs", { ...r, status }),
    undo: () => f.db.put("runs", r),
  });
  const subject = (fields: Partial<Subject>) => ({
    set: () => f.db.put("subjects", { ...s, ...fields }),
    undo: () => f.db.put("subjects", s),
  });
  const tree = f.db.run(c.clean.run);
  const cases = [
    ["active", /Stop it/, status(run, "running")],
    ["active", /Stop it/, status(run, "delegated")],
    ["active", /Stop it/, status(child, "running")],
    ["uncertain", /Resolve it/, status(run, "uncertain")],
    ["uncertain", /Resolve it/, status(child, "uncertain")],
    ["rotating", /rotation is pending/, subject({ rotatePending: true })],
    ["busy", /another deletion/, subject({ removing: "elsewhere" })],
    [
      "busy",
      /worktree operation/,
      {
        set: () =>
          f.db.put("runs", {
            ...tree,
            checkout: { ...tree.checkout!, state: "creating" },
          }),
        undo: () => f.db.put("runs", tree),
      },
    ],
  ] as const;
  for (const [blocked, message, { set, undo }] of cases) {
    set();
    const shown = await d.preview(c.s);
    assert.equal(shown.blocked, blocked);
    const before = [d.rows(), [...stateFiles()]];
    const { status, body } = await d.remove(c.s, { stamp: shown.stamp });
    assert.equal(status, 409);
    assert.match(body.error, message);
    assert.deepEqual([d.rows(), [...stateFiles()]], before);
    undo();
  }
  const before = d.rows();
  for (const [id, message] of [
    ["main", /console cannot be deleted/],
    [uuid(), /Unknown conversation/],
  ] as const) {
    const answers = [
      await d.http(`subjects/${id}/deletion`),
      await d.remove({ id }, { stamp: word }),
    ];
    for (const { status, body } of answers) {
      assert.equal(status, 409);
      assert.match(body.error, message);
    }
  }
  assert.deepEqual(d.rows(), before);
});

test("a detached conversation is deleted without a restore", async (t) => {
  const d = deletionFixture(t);
  const { f } = d;
  const c = await d.seed("Compiler", secret, true);
  const open = await d.preview(c.s);
  f.db.put("subjects", { ...f.db.subject(c.s.id), detached: true });
  const { stamp, ...shown } = await d.preview(c.s);
  assert.deepEqual({ ...shown, stamp: open.stamp }, open);
  const { status, body } = await d.remove(c.s, { stamp });
  assert.equal(status, 202, body.error);
  await d.settle();
  assert.deepEqual(d.native.removals.toSorted(), c.sessions.toSorted());
  assert(!JSON.stringify(d.rows()).includes(secret));
  assert.equal(d.stored(c).length, 1);
  assert.deepEqual(
    f.db.snapshot().deleted.map((x) => x.id),
    [c.s.id],
  );
});

test("the interface refuses malformed requests", async (t) => {
  const d = deletionFixture(t);
  const c = await d.seed("Compiler", secret);
  const { stamp } = await d.preview(c.s);
  const path = `subjects/${c.s.id}/delete`;
  const requestId = uuid();
  const before = d.rows();
  const shape = /Review the deletion first/;
  const cases: [string, object | string | undefined, number, RegExp?][] = [
    [path, undefined, 404],
    [path, "{", 409],
    [path, "[]", 409],
    [path, { stamp }, 409],
    [path, { requestId: "ms:" + requestId, stamp }, 409],
    [path, { requestId: "", stamp }, 409],
    [path, { requestId }, 409, shape],
    [path, { requestId, stamp: stamp.slice(1) }, 409, shape],
    [path, { requestId, stamp: stamp.toUpperCase() + "\n" }, 409, shape],
    [path, { requestId, stamp: [stamp] }, 409, shape],
    [path, { requestId, stamp, text: "Delete" }, 409],
    [path, { requestId, stamp, force: true }, 409],
    [path, { requestId, stamp, adopted: "yes" }, 409, /adopted sessions/],
    [path, { requestId, stamp, adopted: null }, 409, /adopted sessions/],
    [path + "?now", { requestId, stamp }, 404],
    [`subjects/${c.s.id}/deletion`, { requestId, stamp }, 404],
    [`subjects/${c.s.id}/deletion?full`, undefined, 404],
    [`subjects/..%2f${c.s.id}/deletion`, undefined, 404],
  ];
  for (const [target, body, status, reason] of cases) {
    const answer = await d.http(target, body);
    assert.equal(answer.status, status, target + JSON.stringify(body));
    assert.match(answer.body.error, reason ?? /./);
  }
  assert.deepEqual(d.rows(), before);
});

test("nothing happens after a deletion that cancelled waiting work", async (t) => {
  const d = deletionFixture(t);
  const { f } = d;
  const c = await d.seed("Compiler", secret, true);
  const queued = f.db.all<Run>("runs").filter((r) => r.status === "queued");
  // The dispatcher shows why a job waits and announces a change of that.
  for (const r of queued) f.dispatcher.slotWait.set(r.id, "capacity");
  const { stamp } = await d.preview(c.s);
  assert.equal((await d.remove(c.s, { stamp })).status, 202);
  // The daemon's own loop finishes the rest.
  const open = () =>
    f.db.db.prepare("SELECT count(*) AS n FROM deletion_journal").get()!.n;
  assert.equal(open(), 7);
  for (let n = 0; n < 400 && open(); n++) {
    f.dispatcher.tick();
    await delay(20);
  }
  assert.equal(open(), 0);
  assert.equal(d.stored(c).length, 1);
  const rows = () => d.rows().filter((row) => !row.startsWith("events "));
  const before = rows();
  // A late worker report finds no attempt to belong to.
  writeFileSync(
    join(home, "workers", c.attempt + ".done"),
    JSON.stringify({ result: secret }),
  );
  for (let n = 0; n < 3; n++) f.dispatcher.tick();
  f.restart();
  f.dispatcher.tick();
  assert.deepEqual(rows(), before);
  assert.equal(f.db.all("runs").length, 0);
  assert.deepEqual(d.recorded({ ...c, ids: c.ids.slice(1) }).length, 1);
  assert(!JSON.stringify(f.db.snapshot()).includes(secret));
});

for (const phase of ["turn", "summary"] as const)
  test(`a client deletes a conversation while the console runs a ${phase}`, async (t) => {
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    let requests = 0;
    const d = deletionFixture(t, {}, (req) => {
      requests++;
      if (req.kind !== phase || !(req.text + req.history).includes(secret))
        return;
      started.resolve();
      return gate.promise.then((): Inference => ({
        text: `The ${secret} work is done.`,
      }));
    });
    const { f } = d;
    const c = await d.seed("Compiler", secret);
    if (phase === "summary") {
      const fast = f.cfg.models!.fast!;
      f.cfg.models!.fast = { ...fast, threshold: 1, retain: 0 };
    }
    const pending = f.ask("What is next?");
    await started.promise;
    const { stamp } = await d.preview(c.s);
    const { status, body } = await d.remove(c.s, { stamp });
    assert.equal(status, 202, body.error);
    const count = requests;
    gate.resolve();
    const x = await pending;
    assert.equal(x.kind, "failed");
    assert.match(x.answer!, /deleted while/);
    assert.equal(requests, count);
    assert.equal(f.stage.history.current().summary, "");
    await d.settle();
    assert(!JSON.stringify(d.rows()).includes(secret));
  });

test("the snapshot lists the newest 200 deletions without titles", async (t) => {
  const d = deletionFixture(t);
  const { f } = d;
  const ids: string[] = [];
  f.db.tx(() => {
    for (let n = 0; n < 203; n++) {
      const s = d.create("Private title " + n, home + "-project");
      forget(f.db, s.id, artifacts(f.db, s.id));
      ids.push(s.id);
    }
  });
  const { deleted, features } = f.db.snapshot();
  assert.deepEqual(
    deleted.map((x) => x.id),
    ids.slice(-200),
  );
  assert(deleted.every((x) => Object.keys(x).join() === "id,at" && x.at > 0));
  assert.deepEqual(features.subjects, [
    "configure",
    "delete",
    "archive",
    "restore",
  ]);
  assert(!JSON.stringify(deleted).includes("Private"));
});

test("a browser needs its token and origin, and its update lists the deletion", async (t) => {
  const d = deletionFixture(t);
  const { f } = d;
  const c = await d.seed("Compiler", secret);
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const listen = "127.0.0.1:" + (probe.address() as AddressInfo).port;
  probe.close();
  await once(probe, "close");
  const web = await startWeb(f.dispatcher, listen);
  t.after(() => web.close());
  const origin = "http://" + listen;
  const token = readFileSync(join(home, "web.token"), "utf8").trim();
  const headers = {
    authorization: "Bearer " + token,
    origin,
    "content-type": "application/json",
  };
  const url = origin + "/v1/subjects/" + c.s.id;
  const get = async (path: string) =>
    (await (await fetch(origin + path, { headers })).json()) as any;
  const initial = await get("/v1/snapshot");
  assert.deepEqual(initial.state.deleted, []);
  assert(initial.state.features.subjects.includes("delete"));
  const before = d.rows();
  assert.equal((await fetch(url + "/deletion")).status, 401);
  assert.equal(
    (
      await fetch(url + "/deletion", {
        headers: { ...headers, origin: "http://elsewhere" },
      })
    ).status,
    403,
  );
  const { stamp, ...shown } = await get(`/v1/subjects/${c.s.id}/deletion`);
  assert.equal(shown.title, "Compiler");
  const body = JSON.stringify({ requestId: uuid(), stamp });
  const post = async (changed: object) => {
    const response = await fetch(url + "/delete", {
      method: "POST",
      headers: Object.fromEntries(
        Object.entries({ ...headers, ...changed }).filter(([, v]) => v),
      ) as Record<string, string>,
      body,
    });
    return response.status;
  };
  assert.equal(await post({ authorization: undefined }), 401);
  assert.equal(await post({ authorization: "Bearer " + word }), 401);
  assert.equal(await post({ origin: undefined }), 403);
  assert.equal(await post({ origin: "http://elsewhere" }), 403);
  assert.equal(await post({ "content-type": "text/plain" }), 403);
  assert.deepEqual(d.rows(), before);
  assert.equal(await post({}), 202);
  const delta = await get("/v1/snapshot?since=" + initial.revision);
  assert.equal(delta.base, initial.revision);
  const full = await get("/v1/snapshot");
  assert.deepEqual(merge(initial, delta), full);
  const [entry, ...more] = full.state.deleted;
  assert.equal(more.length, 0);
  assert.deepEqual(Object.keys(entry), ["id", "at"]);
  assert.equal(entry.id, c.s.id);
  assert(!full.state.subjects.some((s: Subject) => s.id === c.s.id));
  assert(!JSON.stringify(full).includes(secret));
});

type Daemon = Awaited<ReturnType<typeof setup>>;
// The client keeps one transcript for each session of the project.
function native(f: Daemon, sessionId: string) {
  const slug = f.cwd.replace(/[^a-zA-Z0-9]/g, "-");
  const dir = join(f.dir, ".claude", "projects", slug);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, sessionId + ".jsonl");
  const message = { role: "user", content: secret };
  const line = { type: "user", sessionId, cwd: f.cwd, message };
  writeFileSync(path, JSON.stringify(line));
  // The client also keeps files under the session ID elsewhere.
  const files = join(f.dir, ".claude", "file-history", sessionId);
  mkdirSync(files, { recursive: true });
  writeFileSync(join(files, "copy"), secret);
  return path;
}

test("a daemon that stops first finishes a native deletion it has started", async (t) => {
  const f = await setup({}, { ...process.env, CLAUDE_CONFIG_DIR: undefined });
  t.after(f.close);
  const { subjectId } = await f.follow("remember the " + secret);
  await f.until((s) => s.runs[0]?.status === "completed");
  const transcript = native(f, calls(f.cwd)[0].session_id);
  // The client is asked once to look and once more before it deletes.
  const hold = join(f.dir, "hold-lookup");
  writeFileSync(hold, "2");
  const { stamp } = await f.api(`subjects/${subjectId}/deletion`);
  await f.api(`subjects/${subjectId}/delete`, { stamp });
  const lookups = () => {
    const file = join(f.dir, "lookups");
    return existsSync(file) ? readFileSync(file, "utf8").split("\n").length : 0;
  };
  for (let n = 0; lookups() < 3; n++) {
    assert(n < 400, "No request");
    await delay(20);
  }
  const stopped = f.stop("SIGTERM");
  for (let n = 0; await f.api().catch(() => false); n++) {
    assert(n < 400, "Still running");
    await delay(20);
  }
  assert(existsSync(transcript));
  rmSync(hold);
  await stopped;
  assert(!existsSync(transcript));
  await f.restart();
  const state = await f.until((s) => !s.subjects.length);
  assert.deepEqual(state.inbox, []);
  assert.equal(lookups(), 3);
});

test("a daemon without the console deletes a real conversation and starts a new one empty", async (t) => {
  const f = await setup({}, { ...process.env, CLAUDE_CONFIG_DIR: undefined });
  t.after(f.close);
  const hold = join(f.dir, "hold-lookup");
  const file = join(f.dir, "config", "config.json");
  const settings = readFileSync(file, "utf8");
  const modules = { mainstage: { enabled: false } };
  const text = "remember the " + secret;
  const { subjectId } = await f.follow(text);
  await f.until((s) => s.runs[0]?.status === "completed");
  const [turn] = calls(f.cwd);
  assert.equal(turn.input, text);
  await f.restart(() =>
    writeFileSync(file, JSON.stringify({ ...JSON.parse(settings), modules })),
  );
  assert.equal((await f.api()).mainstage, false);
  const transcript = native(f, turn.session_id);
  const foreign = native(f, uuid());
  writeFileSync(hold, "1");
  const shown = await f.api(`subjects/${subjectId}/deletion`);
  const { stamp, waiting, sessions } = shown;
  assert.equal(waiting, 0);
  assert.equal(sessions.created, 1);
  const requestId = uuid();
  const command = () =>
    f.api(`subjects/${subjectId}/delete`, { requestId, stamp });
  const receipt = await command();
  assert.equal(receipt.subjectId, subjectId);
  // The daemon is killed before the first client reads the answer, at the
  // latest while it looks for the native session.
  await f.restart(() => rmSync(hold));
  assert.deepEqual(await command(), receipt);
  const state = await f.until(
    (s) =>
      !s.subjects.length &&
      !readdirSync(join(f.dir, "state/workers")).length &&
      !existsSync(transcript),
  );
  assert(existsSync(foreign));
  assert.deepEqual(readdirSync(join(f.dir, ".claude", "file-history")), [
    basename(foreign, ".jsonl"),
  ]);
  assert.deepEqual(state.inbox, []);
  assert.deepEqual(
    state.deleted.map((x: { id: string }) => x.id),
    [subjectId],
  );
  await assert.rejects(
    f.api(`subjects/${subjectId}/send`, { text: "go on" }),
    /unknown subjects/,
  );
  await f.restart(() => writeFileSync(file, settings));
  const next = await f.follow("start again");
  assert.notEqual(next.subjectId, subjectId);
  const done = await f.until((s) => s.runs[0]?.status === "completed");
  assert.equal(done.runs.length, 1);
  const all = calls(f.cwd);
  assert.equal(all.length, 2);
  assert.notEqual(all[1].session_id, turn.session_id);
  assert(!JSON.stringify(all[1]).includes(secret));
});
