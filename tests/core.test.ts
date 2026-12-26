import { test, after } from "node:test";
import {
  fstatSync,
  readFileSync,
  readdirSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { withPrivateInputs } from "../src/core/launch.ts";
import type { Run, Subject, NativeInput } from "../src/core/db.ts";

const root = mkdtempSync(join(tmpdir(), "ae-core-"));
process.env.AEOLUS_HOME = join(root, "state");
process.env.AEOLUS_CONFIG = join(root, "config", "config.json");
const { config, workspace, id, identity, home } =
  await import("../src/core/config.ts");
const { Store, earlierRoles } = await import("../src/core/db.ts");
const { testDispatcher } = await import("./runtime.ts");
const { base, reconcile } = await import("../src/control/inputs.ts");
const { rotate, prepare } = await import("../src/modules/sessions/index.ts");
mkdirSync(home + "/workers", { recursive: true });
mkdirSync(root + "/config");
mkdirSync(root + "/project");
after(() => rmSync(root, { recursive: true, force: true }));
test("private inputs have no directory entry and close even when spawning fails", () => {
  const dir = mkdtempSync(join(root, "inputs-"));
  const inputs = ["first", "second".repeat(32768)];
  let descriptors: number[] = [];
  assert.throws(
    () =>
      withPrivateInputs(dir, inputs, (fds) => {
        descriptors = fds;
        assert.deepEqual(readdirSync(dir), []);
        assert.deepEqual(
          fds.map((fd) => readFileSync(fd, "utf8")),
          inputs,
        );
        for (const fd of fds) {
          assert.equal(fstatSync(fd).nlink, 0);
          assert.throws(() => writeFileSync(fd, "change"), { code: "EBADF" });
        }
        throw Error("Launch failed");
      }),
    /Launch failed/,
  );
  for (const fd of descriptors)
    assert.throws(() => fstatSync(fd), { code: "EBADF" });
  assert.deepEqual(readdirSync(dir), []);
});
test("validate configuration and private directories including symlinks", () => {
  assert.equal(config().architect.adapter, "claude");
  assert.equal(identity(-1), undefined);
  const path = process.env.AEOLUS_CONFIG!;
  for (const bad of [
    null,
    [],
    { extra: "x" },
    { timeoutMs: 0 },
    { architect: null },
    { architect: { adapter: "claude", enabled: "claude" } },
    { architect: { adapter: "claude", enabled: ["codex"] } },
    { architect: { adapter: "claude", enabled: ["claude", "claude"] } },
    { architect: { adapter: "claude", autoHandoff: 1 } },
    { architect: { adapter: "claude", agentProgressSummaries: "true" } },
    { architect: { adapter: "a", model: 1 } },
    { executors: null },
    { executors: { bad: { command: "relative", args: [] } } },
    { executors: { bad: { command: "/x", args: [1] } } },
  ]) {
    writeFileSync(path, JSON.stringify(bad));
    assert.throws(() => config());
  }
  writeFileSync(
    path,
    JSON.stringify({
      architect: {
        adapter: "test",
        model: "local",
        agentProgressSummaries: true,
      },
      models: { fast: { model: "x", baseUrl: "https://localhost" } },
    }),
  );
  assert.equal(config().models?.fast.model, "x");
  assert.equal(config().architect.agentProgressSummaries, true);
  symlinkSync(home, root + "/link");
  for (const bad of [
    root + "/link",
    "relative",
    path,
    root + "/config",
    root + "/none",
  ])
    assert.throws(() => workspace(bad));
  assert.equal(workspace(root + "/project").cwd, root + "/project");
  writeFileSync(path, "{}");
});

test("schema migration preserves native handles and quarantines unverifiable legacy runs", () => {
  const legacy = new DatabaseSync(join(home, "state.sqlite"));
  legacy.exec(
    "CREATE TABLE subjects(id TEXT PRIMARY KEY,body TEXT);CREATE TABLE runs(id TEXT PRIMARY KEY,body TEXT);PRAGMA user_version=1;",
  );
  legacy
    .prepare("INSERT INTO subjects VALUES(?,?)")
    .run("old", JSON.stringify({ architect: "legacy", session: "native" }));
  for (const status of [
    "running",
    "queued",
    "delegated",
    "waiting",
    "completed",
  ])
    legacy
      .prepare("INSERT INTO runs VALUES(?,?)")
      .run(status, JSON.stringify({ id: status, status, mode: "legacy" }));
  legacy.close();
  const store = new Store();
  try {
    assert.deepEqual(store.subject("old"), {
      adapter: "claude",
      session: "native",
    });
    assert.equal(store.run("waiting").questionId, "waiting");
    for (const r of store.active().filter((r) => r.id !== "waiting"))
      assert.equal(r.status, "uncertain");
    assert.equal(store.run("completed").status, "completed");
    assert.throws(() => new Store(), /running/);
    assert.throws(() =>
      store.tx(() =>
        store.once("id", "a", () => {
          throw Error("rollback");
        }),
      ),
    );
    assert.deepEqual(
      store.once("id", "b", () => ({ ok: true })),
      { ok: true },
    );
    assert.throws(() => store.once("", "", () => true));
    assert.deepEqual(store.events(0), []);
  } finally {
    store.db.close();
  }
  rmSync(join(home, "state.sqlite"));
});

test("recover lost workers without retry, reconcile inputs, reject stale rotations", () => {
  const db = new Store();
  try {
    const d = testDispatcher(db, config());
    const s: Subject = {
      id: id(),
      title: "project",
      adapter: "claude",
      session: id(),
      turns: 1,
      resume: true,
      ...workspace(root + "/project"),
    };
    db.create(s);
    const r: Run = {
      id: id(),
      subject: s.id,
      session: s.session,
      status: "running",
      attempt: id(),
      text: "original",
      notify: true,
    };
    db.put("runs", r);
    const a = { id: r.attempt!, started: 0 };
    db.put("attempts", a);
    const input: NativeInput = {
      id: id(),
      text: "follow",
      attempt: r.attempt,
      run: r.id,
      subject: s.id,
      status: "sending",
    };
    db.put("inputs", input);
    assert.throws(() => base({ ...r, attempt: "../bad" }));
    for (const status of ["queued", "started", "unknown"]) {
      writeFileSync(
        base(r) + ".inputs",
        JSON.stringify({ [input.id]: status }),
      );
      reconcile(db, r, false);
      assert.equal(db.get<NativeInput>("inputs", input.id).status, status);
    }
    writeFileSync(base(r) + ".inputs", "{}");
    d.tick();
    assert.equal(db.get<NativeInput>("inputs", input.id).status, "unknown");
    assert.throws(() => rotate(db, s), /Verify outstanding inputs/);
    assert.equal(db.run(r.id).status, "uncertain");
    assert.throws(() => d.action("/v1/runs/" + r.id + "/resolve", {}));
    d.action("/v1/runs/" + r.id + "/resolve", { confirmStopped: true });
    assert.equal(db.run(r.id).status, "failed");
    db.entry(s.id, "You", "long".repeat(2000), r.id);
    const beforeRotation = s.session;
    rotate(db, s);
    assert.notEqual(s.session, beforeRotation);
    assert.equal(db.subject(s.id).session, s.session);
    s.rotatePending = true;
    db.put("subjects", s);
    d.tick();
    assert.equal(db.subject(s.id).rotatePending, false);
    const queued = db.enqueue(s, "missing");
    db.put("subjects", { ...s, adapter: "unknown" });
    d.tick();
    assert.equal(db.run(queued.runId).status, "failed");
    assert.throws(() => d.action("/v1/unknown", {}));
    assert.throws(() => d.action("/v1/mainstage/send", { text: "?" }));
  } finally {
    db.db.exec("DELETE FROM owner");
    db.db.close();
  }
});

test("late cancel preserves a published result, unresolved startup archives the handle", () => {
  const db = new Store();
  try {
    const cfg = config();
    const d = testDispatcher(db, cfg);
    const s: Subject = {
      id: id(),
      title: "late",
      adapter: "claude",
      session: id(),
      resume: false,
      turns: 0,
      ...workspace(root + "/project"),
    };
    db.create(s);
    const start = () => {
      const run: Run = {
        id: id(),
        attempt: id(),
        session: s.session,
        subject: s.id,
        status: "running",
        text: "one",
      };
      db.put("attempts", { id: run.attempt!, started: 0 });
      db.put("runs", run);
      return run;
    };
    const a = start();
    writeFileSync(
      base(a) + ".done",
      JSON.stringify({ result: "already saved" }),
    );
    d.action("/v1/runs/" + a.id + "/cancel", {});
    d.observe(db.run(a.id));
    assert.equal(db.run(a.id).status, "completed");
    assert.equal(db.run(a.id).result, "already saved");
    db.put("subjects", s);
    const b = start();
    writeFileSync(
      base(b) + ".done",
      JSON.stringify({ unconfirmed: true, error: "unverified" }),
    );
    d.observe(b);
    assert.equal(db.run(b.id).status, "uncertain");
    d.action("/v1/runs/" + b.id + "/resolve", { confirmStopped: true });
    assert.notEqual(db.subject(s.id).session, s.session);
    const c = start();
    writeFileSync(base(c) + ".done", JSON.stringify({ result: "final" }));
    // Exercise a console dispatch whose result appeared before admission.
    d.action("/v1/subjects/" + s.id + "/send", { text: "another" }, true);
    assert.equal(db.run(c.id).status, "completed");
    assert.equal(db.active().filter((r) => r.subject === s.id).length, 1);
  } finally {
    db.db.exec("DELETE FROM owner");
    db.db.close();
  }
});

test("native channel failures never invent acknowledgements or run a second writer", async () => {
  const db = new Store();
  try {
    const d = testDispatcher(db, config());
    const s: Subject = {
      id: id(),
      title: "test",
      adapter: "claude",
      session: id(),
      resume: true,
      turns: 1,
      ...workspace(root + "/project"),
    };
    db.create(s);
    const run: Run = {
      id: id(),
      attempt: id(),
      session: s.session,
      subject: s.id,
      status: "running",
      text: "one",
    };
    db.put("runs", run);
    const send = () =>
      d.action("/v1/subjects/" + s.id + "/send", { text: "follow" }, true)
        .inputId!;
    const early = send();
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(db.get<NativeInput>("inputs", early).status, "sending");
    const first = send();
    writeFileSync(base(run) + ".sock", "");
    const status = (key: string) => db.get<NativeInput>("inputs", key).status;
    const refused = async (key: string) => {
      for (let n = 0; n < 1000 && status(key) === "sending"; n++)
        await new Promise((r) => setTimeout(r, 10));
      assert.equal(status(key), "rejected");
    };
    await refused(early);
    await refused(first);
    const second = send();
    run.cancel = true;
    db.put("runs", run);
    await refused(second);
    run.cancel = false;
    db.put("runs", run);
    const third = send();
    writeFileSync(base(run) + ".inputs", "{}");
    reconcile(db, run, true);
    assert.equal(status(third), "rejected");
    assert.equal(db.run(run.id).status, "running");
  } finally {
    db.db.exec("DELETE FROM owner");
    db.db.close();
  }
});

test("legacy role labels are translated without renaming user-defined subject titles", () => {
  const db = new Store();
  const legacy = [...earlierRoles].find(([, role]) => role === "Console")![0];
  try {
    db.db.exec("BEGIN");
    db.db.prepare("INSERT INTO exchanges VALUES (?, ?)").run("old-turn", "{}");
    db.entry("old-project", legacy, "A project reply");
    db.entry("main", legacy, "A console reply", "old-turn");
    db.entry("main", legacy, "A subject notification", "old-run");
    assert.deepEqual(
      db
        .all<{ role: string }>("entries")
        .slice(-3)
        .map((e) => e.role),
      ["Console", "Console", legacy],
    );
  } finally {
    db.db.exec("ROLLBACK; DELETE FROM owner");
    db.db.close();
  }
});

test("a historical escaped report reads as Markdown in both transcripts without rewriting storage", async () => {
  const { finish } = await import("../src/modules/sessions/index.ts");
  const db = new Store();
  try {
    db.db.exec("BEGIN");
    const s: Subject = {
      id: id(),
      title: "You",
      session: id(),
      turns: 1,
      resume: true,
      adapter: "agy",
      ...workspace(root + "/project"),
    };
    db.create(s);
    const body = "## Report\n\n| A \\| B | C |\n" + "长段落。".repeat(1000);
    const raw = JSON.stringify({ report: body, summary: "short" }).replace(
      "\\\\|",
      "\\|",
    );
    const r = db.run(db.enqueue(s, raw, true).runId);
    r.architect = s.adapter;
    db.entry(
      s.id,
      { role: "Example", architect: s.adapter, kind: "status" },
      raw,
      r.id,
    );
    db.entry(s.id, { role: "You", architect: s.adapter }, raw, r.id, id());
    finish(db, r, "completed", raw);
    const snapshot = db.snapshot();
    const entries = snapshot.entries.filter((e) => e.run === r.id);
    assert.deepEqual(
      entries.filter((e) => e.text === body).map((e) => e.subject),
      [s.id, "main"],
    );
    assert(entries.filter((e) => e.text === raw).length >= 3);
    assert.equal(snapshot.runs.find((v) => v.id === r.id)?.result, body);
    assert.equal(
      snapshot.inbox.find((i) => i.source === r.id)?.text,
      body.slice(0, 320),
    );
    assert.equal(db.run(r.id).result, raw);
    assert(
      db
        .all<{ run?: string; text: string }>("entries")
        .filter((e) => e.run === r.id)
        .every((e) => e.text === raw),
    );
  } finally {
    db.db.exec("ROLLBACK; DELETE FROM owner");
    db.db.close();
  }
});

test("historical trailing questions are readable without reopening completed work", async () => {
  const { finish } = await import("../src/modules/sessions/index.ts");
  const db = new Store();
  try {
    db.db.exec("BEGIN");
    const subject: Subject = {
      id: id(),
      title: "Review",
      session: id(),
      turns: 1,
      resume: true,
      adapter: "claude",
      ...workspace(root + "/project"),
    };
    db.create(subject);
    const context = "Review passed.\n\n";
    const question = "Which target?\nChoose one.";
    const raw =
      context +
      JSON.stringify({
        question,
        choices: ["Library", "Terminal", "Worker"],
        custom: true,
      });
    const visible =
      context + question + "\n\n1. Library\n2. Terminal\n3. Worker";
    const run = db.run(db.enqueue(subject, raw, true).runId);
    run.architect = subject.adapter;
    db.entry(
      subject.id,
      { role: "Architect", architect: "other" },
      raw,
      run.id,
    );
    db.entry(
      subject.id,
      { role: "Architect", architect: subject.adapter, kind: "status" },
      raw,
      run.id,
    );
    finish(db, run, "completed", raw);
    const notice = db.pendingNotices().find((item) => item.source === run.id)!;
    const before = db.db.prepare("SELECT total_changes() AS n").get();
    for (let i = 0; i < 2; i++) {
      const snapshot = db.snapshot();
      const shown = snapshot.runs.find((r) => r.id === run.id)!;
      assert.equal(shown.status, "completed");
      assert.equal(shown.questionId, undefined);
      assert.equal(shown.form, undefined);
      assert.equal(shown.result, visible);
      const entries = snapshot.entries.filter((e) => e.run === run.id);
      assert.deepEqual(
        entries.filter((e) => e.text === visible).map((e) => e.subject),
        [subject.id, "main"],
      );
      assert.equal(entries.filter((e) => e.text === raw).length, 3);
      assert.deepEqual(
        snapshot.inbox.filter((item) => item.source === run.id),
        [{ ...notice, text: visible }],
      );
      assert.equal(notice.kind, "unread");
      assert.equal(notice.questionId, undefined);
    }
    assert.deepEqual(
      db.db.prepare("SELECT total_changes() AS n").get(),
      before,
    );
    assert.equal(db.run(run.id).result, raw);
    assert.deepEqual(
      db.pendingNotices().find((item) => item.id === notice.id),
      notice,
    );
    assert.equal(notice.text, raw);
    assert(
      db
        .all<{ run?: string; text: string }>("entries")
        .filter((e) => e.run === run.id)
        .every((e) => e.text === raw),
    );
  } finally {
    db.db.exec("ROLLBACK; DELETE FROM owner");
    db.db.close();
  }
});

test("legacy child provenance requires the linked subject, role and recorded payload", () => {
  const db = new Store();
  try {
    db.db.exec("BEGIN");
    const s: Subject = {
      id: id(),
      title: "Delegated task",
      session: id(),
      turns: 1,
      resume: true,
      adapter: "claude",
      ...workspace(root + "/project"),
    };
    db.create(s);
    const parentId = id();
    const childId = id();
    db.put("runs", {
      id: parentId,
      subject: s.id,
      text: "Execution result",
      status: "completed",
      ended: Date.now(),
      result: "Delegated task",
    });
    db.put("runs", {
      id: childId,
      parent: parentId,
      subject: s.id,
      text: "same text",
      status: "completed",
      ended: Date.now(),
      result: "same text",
    });
    // Legacy rows lack `kind`.
    db.entry(s.id, "You", "Execution result", parentId);
    db.entry(s.id, "You", "same text", childId);
    db.entry(s.id, "Supervision", "same text", childId);
    db.entry(s.id, "Delegated task", "same text", childId, id());
    db.entry(s.id, "Delegated task", "same text", childId);
    db.entry(s.id, "Supervision", "Still waiting?", childId);
    db.entry(s.id, "Execution result", "same text", childId);
    db.entry(s.id, "Architect", "Delegated task", parentId);
    db.entry("main", s.title, "Delegated task", parentId);
    const snap = db.snapshot();
    const subjectEntries = snap.entries.filter((e) => e.subject === s.id);
    assert.deepEqual(
      subjectEntries.map((e) => e.kind),
      [
        undefined,
        undefined,
        undefined,
        undefined,
        "assignment",
        undefined,
        "job_result",
        undefined,
      ],
    );
    const mirrored = snap.entries.find(
      (e) => e.subject === "main" && e.run === parentId,
    );
    assert.equal(mirrored?.role, "Delegated task");
    assert.equal(mirrored?.kind, undefined);
  } finally {
    db.db.exec("ROLLBACK; DELETE FROM owner");
    db.db.close();
  }
});

test("rotation retains constraints when dropping old evidence and reopening a newer schema fails closed", async () => {
  const { homedir } = await import("node:os");
  assert.throws(() => workspace(undefined as unknown as string));
  const cfg = process.env.AEOLUS_CONFIG!;
  delete process.env.AEOLUS_CONFIG;
  try {
    assert.equal(workspace("~/").cwd, homedir());
  } finally {
    process.env.AEOLUS_CONFIG = cfg;
  }
  const db = new Store();
  const s: Subject = {
    id: id(),
    title: "retain",
    session: id(),
    turns: 4,
    resume: true,
    adapter: "claude",
    ...workspace(root + "/project"),
  };
  db.create(s);
  for (let k = 0; k < 5; k++) {
    const run = db.run(db.enqueue(s, "rule " + k).runId);
    db.put("runs", {
      ...run,
      status: "completed",
      session: s.session,
      ended: Date.now(),
      result: "✓".repeat(550),
    });
  }
  rotate(db, s);
  const { prompt, packet } = prepare(
    db,
    s,
    db.run(db.enqueue(s, "next").runId),
    id(),
    64000,
  );
  assert.equal(packet.mode, "checkpoint");
  for (let k = 0; k < 5; k++) assert(prompt.includes("rule " + k));
  assert(prompt.includes("✓"));
  assert(packet.references.length < packet.through);
  db.db.exec("DELETE FROM owner;PRAGMA user_version=99");
  db.db.close();
  assert.throws(() => new Store(), /newer version/);
});
