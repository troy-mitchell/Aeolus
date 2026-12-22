import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setImmediate as settle } from "node:timers/promises";
import { consoleFixture, project, call } from "./console-fixture.ts";
import type { Subject, Exchange } from "../src/core/db.ts";
import type { Confirmation, Removal } from "../src/contracts/session.ts";
import type { Notice } from "../src/core/inbox.ts";
const { Architects } = await import("../src/modules/architects/index.ts");
const { home } = await import("../src/core/config.ts");
const { artifacts, cleanFiles } = await import("../src/core/cleanup.ts");
const { finish } = await import("../src/modules/sessions/index.ts");
const { prepareRemoval, release } =
  await import("../src/modules/mainstage/removal.ts");

function setup(t: TestContext, summary?: Promise<{ text: string }>) {
  const catalog = new Architects();
  const access = catalog.get("claude").sessions!;
  const s: Subject = {
    id: crypto.randomUUID(),
    adapter: "claude",
    session: crypto.randomUUID(),
    cwd: project,
    key: project,
    turns: 1,
    resume: true,
    profile: access.profile(),
    title: "Compiler",
  };
  const f = consoleFixture(t, (req, exchangeId) => {
    if (req.kind === "summary" && summary) return summary;
    const includeNative = req.text.includes("native") ? true : undefined;
    const operation = req.text.includes("Hide") ? "detach" : "delete";
    return call("manage_subject", { exchangeId, operation, includeNative });
  });
  f.db.create(s);
  const find = t.mock.method(access, "find", async () => [
    {
      id: s.session,
      revision: "old",
      title: "Native",
      updatedAt: 42,
      messages: [{ role: "user" as const, text: "Secret transcript" }],
    },
  ]);
  const remove = t.mock.method(access.removal!, "remove", async () => {});
  const item = (x: Exchange) => {
    assert.equal(x.kind, "confirm", x.answer);
    const q = f.db.snapshot().inbox.find((n) => n.source === x.id)!;
    assert.equal(q.kind, "confirmation");
    return q;
  };
  const confirm = (q: Pick<Notice, "id" | "questionId">) =>
    f.answer(q, { decision: "approve" }).exchangeId!;
  const review = async () =>
    item(await f.ask("Delete Compiler and its native session"));
  const approval = async () => item(await f.done(confirm(await review())));
  return {
    s,
    f,
    catalog,
    access,
    find,
    remove,
    item,
    confirm,
    review,
    approval,
  };
}

test("deleting one local conversation retires its draft and receipts and preserves other projects and native sessions", async (t) => {
  const { s, f, item, confirm, find, remove } = setup(t);
  const db = f.db;
  const other = {
    ...s,
    id: crypto.randomUUID(),
    title: "Another",
    session: crypto.randomUUID(),
  };
  db.create(other);
  const { runId } = db.enqueue(s, "Private text", true);
  const keep = db.enqueue(other, "Separate", true);
  finish(db, db.run(keep.runId), "completed", "Other result");
  finish(db, db.run(runId), "completed", "Private result");
  const resultId = db.pendingNotices().find((n) => n.source === runId)!.id;
  const ignorePath = "/v1/inbox/" + resultId + "/ignore";
  assert.deepEqual(
    db.once("ignore-result", "hash", () => f.dispatcher.action(ignorePath, {})),
    { itemId: resultId },
  );
  db.put("attempts", { id: "target", run: runId });
  db.put("attempts", { id: "keep", run: keep.runId });
  db.put("inputs", {
    id: "input",
    subject: s.id,
    run: runId,
    text: "Private input",
  });
  db.put("sessions", {
    id: "parked",
    subject: s.id,
    adapter: "codex",
    session: "thread",
  });
  db.put("sessions", { id: "elsewhere", subject: other.id });
  db.put("exchanges", {
    id: "routed",
    seq: 1,
    text: "Shared request",
    subject: s.id,
    run: runId,
    inputId: "input",
    status: "done",
    kind: "dispatch",
  });
  db.put("exchanges", {
    id: "options",
    seq: 2,
    text: "Shared question",
    candidates: [s.id, other.id],
    status: "done",
    kind: "clarify",
    clarify: "subject",
  });
  db.once("ms:routed", "Private input", () => ({ subjectId: s.id, runId }));
  db.once("append", "hash", () => ({ inputId: "input" }));
  db.once("other", "original", () => ({ subjectId: other.id }));
  db.db.exec("UPDATE main_summary SET summary='Private result'");
  for (const d of ["workers", "drafts", "instructions/" + runId])
    mkdirSync(join(home, d), { recursive: true, mode: 0o700 });
  const cleanup = [
    "workers/target.done",
    "workers/target.delegate.history",
    "workers/target.work",
    "workers/target.rules",
    "workers/target.activity",
    "workers/target.interim",
    "workers/target.stoppable",
    "drafts/draft-" + s.id + ".json",
    "drafts/draft-" + s.id + "." + crypto.randomUUID() + ".tmp",
    "instructions/" + runId + "/delegation.md",
  ];
  const untouched = [
    "workers/keep.done",
    "workers/keep.interim",
    "workers/target.notes",
    "drafts/draft-main.json",
    "drafts/draft-" + other.id + ".json",
    "instructions/" + runId + "/notes",
  ];
  for (const path of [...cleanup, ...untouched])
    writeFileSync(join(home, path), "contents");
  const projectFile = join(project, "owned.txt");
  writeFileSync(projectFile, "work");
  const q = item(await f.ask("Delete Compiler"));
  assert.match(q.text, /Keep all native/);
  assert.throws(
    () => f.answer(q, { decision: "approve", text: "also native" }),
    /confirmation/,
  );
  assert.throws(
    () => f.answer(q, { questionId: "other", decision: "approve" }),
    /changed/,
  );
  assert.equal(db.snapshot().subjects.length, 2);
  f.dispatcher.action("/v1/inbox/" + q.id + "/ignore", {
    questionId: q.questionId,
  });
  assert.equal(db.subject(s.id).removing, undefined);
  const earlier = db.seq();
  db.put("subjects", { ...s, naming: "ready" });
  const accepted = confirm(q);
  assert.equal(db.subject(s.id).naming, "failed");
  assert.throws(() => confirm(q), /unknown/);
  assert.throws(
    () =>
      f.dispatcher.action("/v1/subjects/" + s.id + "/send", { text: "late" }),
    /progress/,
  );
  const result = await f.done(accepted);
  assert.equal(result.kind, "managed", result.answer);
  assert.match(result.answer!, /Native sessions kept/);
  assert.equal(find.mock.callCount(), 0);
  assert.equal(remove.mock.callCount(), 0);
  for (const path of cleanup) assert(!existsSync(join(home, path)), path);
  for (const path of untouched)
    assert.equal(readFileSync(join(home, path), "utf8"), "contents");
  assert.equal(readFileSync(projectFile, "utf8"), "work");
  assert(existsSync(join(home, "drafts", "draft-" + s.id + ".retired")));
  assert.throws(() => db.subject(s.id));
  assert.throws(() => db.run(runId));
  assert.throws(() => db.get("attempts", "target"));
  assert.throws(() => db.get("inputs", "input"));
  assert.throws(() => db.get("sessions", "parked"));
  assert(db.get("attempts", "keep"));
  assert(db.get("sessions", "elsewhere"));
  assert.equal(
    db.db.prepare("SELECT count(*) n FROM work WHERE subject=?").get(s.id)!.n,
    0,
  );
  assert.throws(
    () => db.once("ms:routed", "Private input", () => assert.fail()),
    /conflict/,
  );
  assert.throws(
    () => db.once("append", "hash", () => assert.fail()),
    /conflict/,
  );
  assert.throws(
    () => db.once("ignore-result", "hash", () => assert.fail()),
    /conflict/,
  );
  assert.throws(() => f.dispatcher.action(ignorePath, {}), /unknown inbox/);
  assert.equal(
    db.db.prepare("SELECT 1 FROM events WHERE entity=?").get(resultId),
    undefined,
  );
  assert.deepEqual(
    db.once("other", "original", () => assert.fail()),
    { subjectId: other.id },
  );
  assert(
    !JSON.stringify(db.db.prepare("SELECT * FROM receipts").all()).includes(
      "Private",
    ),
  );
  assert(db.seq() > earlier);
  assert.equal(f.stage.history.current().summary, "");
  assert.equal(db.get<Exchange>("exchanges", "routed").subject, undefined);
  assert.deepEqual(db.get<Exchange>("exchanges", "options").candidates, [
    other.id,
  ]);
  assert.equal(
    db.db.prepare("SELECT count(*) n FROM local_cleanup").get()!.n,
    0,
  );
  f.restart();
  const snap = f.db.snapshot();
  assert.equal(snap.subjects[0].id, other.id);
  assert.equal(snap.runs[0].id, keep.runId);
  assert(!JSON.stringify(snap).includes("Private result"));
  assert(snap.inbox.some((n) => n.source === keep.runId));
});

test("native removal requires a second addressed confirmation and keeps the subject busy until completion", async (t) => {
  const { f, s, find, remove, review, confirm, item, approval } = setup(t);
  const first = await review();
  assert.equal(find.mock.callCount(), 0);
  assert.match(
    f.db.snapshot().entries.find((e) => e.id === first.id)!.text,
    /Nothing is deleted/,
  );
  const second = item(await f.done(confirm(first)));
  assert.match(second.text, new RegExp(s.session));
  assert.equal(remove.mock.callCount(), 0);
  assert.equal(find.mock.callCount(), 1);
  assert(!JSON.stringify(f.db.snapshot()).includes("Secret transcript"));
  f.answer(second, { decision: "decline" });
  assert.equal(remove.mock.callCount(), 0);
  const q = await approval();
  f.restart();
  const gate = Promise.withResolvers<void>();
  remove.mock.mockImplementation(async () => gate.promise);
  const receipt = confirm(q);
  f.stage.tick();
  await settle();
  assert.equal(remove.mock.callCount(), 1);
  assert.equal(f.db.subject(s.id).removing, receipt);
  assert.equal(remove.mock.calls[0].arguments[1], s.session);
  assert.equal(remove.mock.calls[0].arguments[2], "old");
  assert.throws(() => confirm(q));
  assert.equal((await f.ask("Delete Compiler")).kind, "failed");
  gate.resolve();
  const done = await f.done(receipt);
  assert.equal(done.kind, "managed", done.answer);
  assert.match(done.answer!, /Removed the selected native/);
  assert.equal(f.db.snapshot().subjects.length, 0);
  f.restart();
  f.stage.tick();
  assert.equal(remove.mock.callCount(), 1);
});

for (const running of [true, false])
  test(
    "restart never replays a " +
      (running ? "running" : "queued") +
      " native deletion",
    async (t) => {
      const { f, s, confirm, approval, remove } = setup(t);
      const gate = Promise.withResolvers<void>();
      remove.mock.mockImplementation(async () => gate.promise);
      const x = confirm(await approval());
      if (running) {
        f.stage.tick();
        await settle();
      }
      f.restart();
      gate.resolve();
      await settle();
      const done = await f.done(x);
      assert.equal(done.kind, "interrupted");
      assert.equal(f.db.subject(s.id).removing, undefined);
      assert.equal(f.db.subject(s.id).firstResume, true);
      assert.equal(remove.mock.callCount(), Number(running));
      assert(
        f.db
          .snapshot()
          .inbox.some((n) => n.kind === "review" && n.source === x),
      );
    },
  );

test("a profile change, duplicate binding or unavailable native record denies deletion without fallback", async (t) => {
  const { f, s, find, remove, confirm, review } = setup(t);
  const deny = async (pattern: RegExp) => {
    const x = await f.done(confirm(await review()));
    assert.equal(x.kind, "failed", x.answer);
    assert.match(x.answer!, pattern);
    assert.equal(f.db.subject(s.id).session, s.session);
  };
  f.db.put("subjects", { ...s, profile: "wrong" });
  await deny(/scope/);
  f.db.put("subjects", s);
  const sibling = { ...s, id: crypto.randomUUID(), title: "Related" };
  f.db.create(sibling);
  await deny(/another binding/);
  const r = f.db.enqueue(sibling, "Busy");
  await deny(/in use/);
  finish(f.db, f.db.run(r.runId), "completed", "Finished");
  f.db.put("subjects", { ...sibling, session: "different" });
  find.mock.mockImplementation(async () => [
    {
      id: s.session,
      revision: "old",
      title: "Native",
      updatedAt: 42,
      activity: { status: "busy" as const },
      messages: [{ role: "user" as const, text: "Active work" }],
    },
  ]);
  await deny(/busy/);
  find.mock.mockImplementation(async () => []);
  await deny(/unavailable/);
  assert.equal(remove.mock.callCount(), 0);
  assert.equal((await f.ask("Hide Compiler native")).kind, "failed");
});

test("native errors are surfaced once, with the local binding intact", async (t) => {
  const { f, s, approval, confirm, remove } = setup(t);
  const q = await approval();
  remove.mock.mockImplementation(async () => {
    throw Error("Lost client response");
  });
  const x = await f.done(confirm(q));
  assert.equal(x.kind, "failed");
  assert.match(
    x.answer!,
    /Local history kept.*Lost client response.*Check the native/,
  );
  f.restart();
  f.stage.tick();
  assert.equal(remove.mock.callCount(), 1);
  const current = f.db.subject(s.id);
  assert(!current.removing);
  assert.equal(current.session, s.session);
  assert(current.firstResume);
});

test("stale or incomplete confirmations and unrelated releases cannot change native ownership", async (t) => {
  const { f, s, catalog, confirm, review, remove } = setup(t);
  const q = await review();
  const request = f.db.get<Notice>("inbox", q.id).action as Confirmation;
  const job: Removal = { type: "remove", request };
  const invoke = () =>
    prepareRemoval(
      f.db,
      f.cfg,
      catalog,
      new AbortController().signal,
      job,
      "owner",
    );
  await assert.rejects(invoke(), /changed/);
  f.db.put("subjects", { ...s, removing: "owner" });
  release(f.db, job, "other");
  assert.equal(f.db.subject(s.id).removing, "owner");
  await assert.rejects(invoke(), /Missing/);
  f.db.put("subjects", { ...s, session: "changed" });
  assert.throws(() => confirm(q), /changed/);
  assert.equal(remove.mock.callCount(), 0);
});

test("unsafe cleanup paths block deletion before any external write and preserve the project", async (t) => {
  const { f, s, confirm, approval, remove, item } = setup(t);
  const outside = join(project, "user-data");
  writeFileSync(outside, "only copy");
  const drafts = join(home, "drafts");
  symlinkSync(project, drafts);
  assert.throws(() => artifacts(f.db, "../invalid"), /handle/);
  const native = await f.done(confirm(await approval()));
  assert.equal(native.kind, "failed");
  assert.match(native.answer!, /Unsafe state directory/);
  assert.equal(remove.mock.callCount(), 0);
  rmSync(drafts);
  mkdirSync(drafts, { mode: 0o700 });
  symlinkSync(outside, join(drafts, "draft-" + s.id + ".json"));
  const local = await f.done(confirm(item(await f.ask("Delete Compiler"))));
  assert.equal(local.kind, "failed");
  assert.match(local.answer!, /Unsafe state file/);
  assert.equal(readFileSync(outside, "utf8"), "only copy");
  assert(f.db.subject(s.id));
});

test("interrupted local cleanup recovers without a native write or following a substituted directory", async (t) => {
  const { f, s, find, remove } = setup(t);
  const file = join(home, "drafts");
  symlinkSync(project, file);
  const key = f.stage.accept("Shared question").exchangeId;
  f.db.db
    .prepare("INSERT INTO local_cleanup VALUES(?,?)")
    .run(key, JSON.stringify({ subject: "gone", runs: [], attempts: [] }));
  cleanFiles(f.db);
  assert(
    f.db.snapshot().inbox.some((i) => i.source === key && i.kind === "review"),
  );
  assert(!existsSync(join(project, "draft-gone.retired")));
  rmSync(file);
  f.restart();
  assert(existsSync(join(file, "draft-gone.retired")));
  assert.equal(
    f.db.db.prepare("SELECT count(*) n FROM local_cleanup").get()!.n,
    0,
  );
  assert.equal(f.db.subject(s.id).session, s.session);
  assert.equal(find.mock.callCount(), 0);
  assert.equal(remove.mock.callCount(), 0);
});

test("deletion invalidates a concurrent summary without resubmitting the deleted report", async (t) => {
  const gate = Promise.withResolvers<{ text: string }>();
  const { f, s, confirm, item } = setup(t, gate.promise);
  const { runId } = f.db.enqueue(s, "Private work", true);
  finish(f.db, f.db.run(runId), "completed", "Private result");
  const q = item(await f.ask("Delete Compiler"));
  const pending = f.stage.history.prepare(
    { ...f.cfg.models!.fast!, threshold: 1, retain: 0 },
    { id: "later", seq: 100, text: "Continue", status: "running" },
    f.db.all<Exchange>("exchanges"),
    "",
  );
  await settle();
  const summaries = () => f.requests.filter((req) => req.kind === "summary");
  assert.equal(summaries().length, 1);
  assert.match(summaries()[0].text, /Private result/);
  assert.equal((await f.done(confirm(q))).kind, "managed");
  gate.resolve({ text: "Private result" });
  await assert.rejects(pending, /history changed/);
  assert.equal(f.stage.history.current().summary, "");
  assert.equal(summaries().length, 1);
});
