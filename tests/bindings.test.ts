import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  mkdirSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { setup, calls } from "./fixture.ts";
import type { Subject, Run } from "../src/core/db.ts";

const root = mkdtempSync("/tmp/ae-bind-");
process.env.AEOLUS_HOME = root;
mkdirSync(root + "/workers");
afterEach(() => rmSync(root + "/state.sqlite", { force: true }));
after(() => rmSync(root, { recursive: true, force: true }));
const { Store } = await import("../src/core/db.ts");
const { select, advance, rotate } =
  await import("../src/modules/sessions/index.ts");
const { record } = await import("../src/modules/sessions/work.ts");
const { architect } = await import("../src/modules/architects/index.ts");
const { testDispatcher } = await import("./runtime.ts");
const { config } = await import("../src/core/config.ts");
function close(db: InstanceType<typeof Store>) {
  db.db.exec("DELETE FROM owner");
  db.db.close();
}

test("bindings survive restart, isolate usage and stop at the first unseen position", () => {
  let db = new Store();
  const s: Subject = {
    id: "s",
    cwd: root,
    key: root,
    title: "project",
    adapter: "first",
    session: "C1",
    generation: "c",
    through: 0,
    turns: 82,
    nativeUsage: { input_tokens: 55 },
    workRevision: "first-profile",
    context: 99000,
    resume: true,
    model: "original",
  };
  const r: Run = {
    id: "r",
    subject: s.id,
    status: "running",
    text: "test",
    attempt: "first",
    generation: s.generation,
  };
  db.create(s);
  db.put("runs", r);
  for (const [source, owner] of [
    ["one", "c"],
    ["two", "x"],
    ["three", "c"],
  ]) {
    record(db, r, {
      source,
      owner,
      kind: "finding",
      origin: "author",
      text: source,
    });
  }
  advance(db, s);
  assert.equal(s.through, 1);
  select(db, s, "second", null);
  assert.equal(s.through, 0);
  assert.equal(s.nativeUsage, undefined);
  assert.equal(s.workRevision, undefined);
  s.workRevision = "second-profile";
  assert.equal(s.context, undefined);
  const second = s.generation;
  s.resume = true;
  s.session = "X1";
  advance(db, s, 2);
  close(db);
  db = new Store();
  try {
    const reopened = db.subject(s.id);
    select(db, reopened, "first", null);
    assert.equal(reopened.session, "C1");
    assert.equal(reopened.generation, "c");
    assert.equal(reopened.model, "original");
    assert.equal(reopened.workRevision, "first-profile");
    assert.equal(reopened.through, 1);
    assert.deepEqual(reopened.nativeUsage, { input_tokens: 55 });
    advance(db, reopened, 2);
    assert.equal(reopened.through, 3);
    advance(db, reopened, 1);
    assert.equal(reopened.through, 3);
    reopened.rotateTarget = "second";
    reopened.rotatePending = true;
    rotate(db, reopened);
    assert.equal(reopened.session, "C1");
    assert.equal(reopened.through, 3);
    select(db, reopened, "second", null);
    assert.notEqual(reopened.generation, second);
    assert.notEqual(reopened.session, "X1");
    assert.equal(reopened.workRevision, undefined);
    assert.equal(reopened.resume, false);
    assert.equal(reopened.through, 0);
    assert.equal(
      db.get<{ reason: string }>("sessions", "X1").reason,
      "Manual rotation",
    );
  } finally {
    close(db);
  }
});

test("late attempts and receipts for a retired generation cannot change the current binding", () => {
  const db = new Store();
  try {
    const d = testDispatcher(db, config());
    const s: Subject = {
      id: "late",
      title: "late",
      session: "X",
      adapter: "codex",
      generation: "current",
      through: 3,
      turns: 1,
      cwd: root,
      key: root,
      resume: true,
    };
    db.create(s);
    const run: Run = {
      id: "late",
      subject: s.id,
      status: "running",
      attempt: "other",
      text: "task",
    };
    db.put("runs", run);
    db.put("attempts", { id: "other", run: run.id, generation: "old" });
    writeFileSync(
      root + "/workers/other.done",
      '{"result":"late","nativeSession":"old"}',
    );
    d.observe({ ...run, attempt: "previous" });
    d.observe(run);
    assert.equal(db.run(run.id).status, "running");
    assert.deepEqual(db.subject(s.id), s);
  } finally {
    close(db);
  }
});

test("a legacy Codex binding receives the current guidance once even without personal preferences", async (t) => {
  const { follow, until, dir, cwd, api, close, restart } = await setup({
    architect: { adapter: "codex" },
    modules: { quota: { enabled: false } },
  });
  t.after(close);
  writeFileSync(
    dir + "/codex",
    "#!/usr/bin/env node\n" + readFileSync("tests/fixtures/codex.cjs", "utf8"),
    { mode: 0o700 },
  );
  const { subjectId } = await follow("First");
  const initial = await until((s) => s.runs[0].status === "completed");
  const db = new DatabaseSync(dir + "/state/state.sqlite");
  try {
    db.prepare(
      "UPDATE subjects SET body=json_remove(body,'$.workRevision') WHERE id=?",
    ).run(subjectId);
  } finally {
    db.close();
  }
  await restart();
  for (const text of ["Next", "Again"]) {
    const { runId } = await api("subjects/" + subjectId + "/send", { text });
    const snapshot = await until((s) =>
      s.runs.some((r: Run) => r.id === runId && r.status === "completed"),
    );
    assert.equal(snapshot.subjects[0].session, initial.subjects[0].session);
  }
  const calls = readFileSync(cwd + "/codex-calls", "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line).method);
  assert.deepEqual(calls, [
    "thread/start",
    "thread/resume",
    "thread/inject_items",
    "thread/resume",
  ]);
  assert.equal(
    readFileSync(cwd + "/codex-inputs", "utf8")
      .trim()
      .split("\n").length,
    3,
  );
});

test("a long session survives large past usage and a confirmed missing session is replaced once", async (t) => {
  const { follow, until, dir, cwd, api, close, restart } = await setup({
    rotateAfterTurns: 1,
    contextWindow: 4000,
  });
  t.after(close);
  const { subjectId } = await follow("first request");
  const first = (await until((s) => s.runs[0].status === "completed"))
    .subjects[0];
  const db = new DatabaseSync(dir + "/state/state.sqlite");
  db.prepare(
    "UPDATE subjects SET body=json_set(body,'$.context',50000,'$.turns',100) WHERE id=?",
  ).run(subjectId);
  db.close();
  await restart();
  const send = (text: string) =>
    api("subjects/" + subjectId + "/send", { text });
  await send("next");
  const second = (await until((s) => s.runs[1].status === "completed"))
    .subjects[0];
  assert.equal(second.session, first.session);
  assert.equal(second.generation, first.generation);
  assert(second.through > first.through);
  writeFileSync(cwd + "/missing-session", "");
  await send("finish the work");
  const final = await until((s) => s.runs[2].status === "completed");
  const next = final.subjects[0];
  assert.notEqual(next.session, first.session);
  assert.notEqual(next.generation, first.generation);
  assert.equal(calls(cwd).length, 3);
  assert.match(calls(cwd)[2].input, /first request/);
  assert.match(calls(cwd)[2].input, /finish the work/);
  assert.equal(readFileSync(cwd + "/missing-session", "utf8"), first.session);
  assert.equal(
    final.events.filter((e: any) => e.topic === "session.replaced").length,
    1,
  );
});

test("only exact native resume failures before work are eligible for replacement", () => {
  const session = crypto.randomUUID();
  const spec = {
    session,
    resume: true,
    commandId: "start",
    timeoutMs: 5000,
    prompt: "probe",
  };
  const missing = {
    type: "result",
    session_id: session,
    subtype: "error_during_execution",
    is_error: true,
    num_turns: 0,
    errors: ["No conversation found with session ID: " + session],
  };
  for (const [frame, active] of [
    [missing, true],
    [{ ...missing, num_turns: 1 }, false],
    [{ ...missing, errors: ["timeout"] }, false],
    [missing, false],
  ] as const) {
    const cli = architect({ ...spec, adapter: "claude" });
    if (active)
      cli.read(
        JSON.stringify({
          type: "command_lifecycle",
          command_uuid: "start",
          state: "started",
        }),
      );
    const result = cli.read(JSON.stringify(frame));
    assert(result?.type === "reply");
    assert.equal(
      result.outcome.resumeFailure,
      !active && frame === missing ? "missing" : undefined,
    );
  }
  for (const code of [-32600, -1]) {
    const cli = architect({ ...spec, adapter: "codex" });
    cli.bind!(
      () => {},
      () => {},
    );
    cli.read('{"id":"init","result":{}}');
    const result = cli.read(
      JSON.stringify({
        id: "thread",
        error: { code, message: "no rollout found for thread id " + session },
      }),
    );
    assert(result?.type === "reply");
    assert.equal(
      result.outcome.resumeFailure,
      code === -32600 ? "missing" : undefined,
    );
  }
});

test("failed deferred rotation restores the selected binding and keeps a legacy cursor conservative", () => {
  const db = new Store();
  try {
    const d = testDispatcher(db, config());
    const s: Subject = {
      id: "rotate",
      title: "project",
      cwd: root,
      key: root,
      adapter: "claude",
      session: "rotate-old",
      resume: true,
      turns: 3,
    };
    db.create(s);
    advance(db, s);
    assert.equal(s.through, undefined);
    s.generation = "old-generation";
    advance(db, s);
    assert.equal(s.through, 0);
    db.put("runs", {
      id: "prior",
      subject: s.id,
      status: "failed",
      session: s.session,
      text: "prior",
    });
    db.put("inputs", { id: "unseen", run: "prior", status: "unknown" });
    select(db, s, "codex", null);
    const current = s.session;
    s.rotateTarget = "claude";
    s.rotatePending = true;
    db.put("subjects", s);
    d.tick();
    const after = db.subject(s.id);
    assert.equal(after.session, current);
    assert.equal(after.adapter, "codex");
    assert.equal(after.rotatePending, false);
    assert.equal(after.rotateTarget, undefined);
    assert(
      db
        .snapshot()
        .entries.some(
          (e) => e.subject === s.id && e.role === "Rotation failed",
        ),
    );
  } finally {
    close(db);
  }
});

test("new subjects pin configured models while parked, native and legacy bindings survive restart", async () => {
  const { targetModel, boundModel } =
    await import("../src/modules/sessions/bindings.ts");
  const cfg = config();
  cfg.architect.models = { claude: "new-default", codex: "new-secondary" };
  let db = new Store();
  try {
    const dispatcher = testDispatcher(db, cfg);
    function create() {
      const { subjectId } = dispatcher.action("/v1/subjects", {
        cwd: process.cwd(),
        text: "start",
      });
      return db.subject(subjectId!);
    }
    const pinned = create();
    assert.equal(pinned.model, "new-default");
    assert.equal(targetModel(db, cfg, pinned, "codex"), "new-secondary");
    delete cfg.architect.models.claude;
    const native = create();
    assert.equal(native.model, null);
    cfg.architect.model = "legacy";
    assert.equal(create().model, "legacy");
    const legacy = create();
    delete legacy.model;
    db.put("subjects", legacy);
    for (const subject of [pinned, native, legacy])
      select(db, subject, "codex", null);
    close(db);
    db = new Store();
    cfg.architect.model = "changed";
    cfg.architect.models = { claude: "changed", codex: "changed-secondary" };
    for (const original of [pinned, native, legacy]) {
      const subject = db.subject(original.id);
      const expected =
        original === pinned
          ? "new-default"
          : original === native
            ? undefined
            : "changed";
      assert.equal(boundModel(subject, cfg), undefined);
      assert.equal(targetModel(db, cfg, subject, "claude"), expected);
      assert.equal(db.subject(original.id).adapter, "codex");
      select(db, subject, "claude", "ignored");
      assert.equal(boundModel(subject, cfg), expected);
      rotate(db, subject);
      assert.equal(boundModel(subject, cfg), expected);
      assert.equal(targetModel(db, cfg, subject, "codex"), undefined);
      if (original === legacy) {
        delete cfg.architect.model;
        assert.equal(boundModel(subject, cfg), undefined);
        cfg.architect.adapter = "codex";
        assert.equal(boundModel(subject, cfg), undefined);
      }
    }
  } finally {
    close(db);
  }
});
