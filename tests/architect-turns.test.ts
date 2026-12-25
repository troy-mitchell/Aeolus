import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { call, consoleFixture, project } from "./console-fixture.ts";
import { config } from "../src/core/config.ts";
import { base } from "../src/control/inputs.ts";
import {
  architect,
  Architects,
  type Update,
} from "../src/modules/architects/index.ts";
import { finish } from "../src/modules/sessions/index.ts";

test("a shell step reports its first line without a credential or its output", () => {
  const client = architect({
    adapter: "claude",
    session: crypto.randomUUID(),
    resume: false,
    prompt: "private prompt",
    commandId: crypto.randomUUID(),
  });
  try {
    const events: Update[] = [];
    client.bind!(
      () => {},
      (u) => events.push(u),
    );
    client.read(
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "first",
              name: "Bash",
              input: {
                command:
                  "git fetch https://example.org/work?token=hidden <<EOF\nsecret",
              },
            },
          ],
        },
      }),
    );
    client.read(
      JSON.stringify({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "first",
              content: "private output",
            },
          ],
        },
      }),
    );
    const steps = events.filter((u) => u.type === "activity");
    assert.equal(steps.length, 2);
    assert.match(JSON.stringify(steps), /git fetch/);
    assert.doesNotMatch(JSON.stringify(events), /private|secret|hidden/);
  } finally {
    client.dispose?.();
  }
});

test("the architect inactivity setting accepts a bounded duration", () => {
  const file = process.env.AEOLUS_CONFIG!;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({ architect: { adapter: "claude", idleTimeout: "10m" } }),
  );
  assert.deepEqual(config(file).architect, {
    adapter: "claude",
    idleTimeout: "10m",
  });
});

test("only clients with a verified native interrupt advertise it", () => {
  const clients = new Architects();
  const supported = clients
    .ids()
    .filter((id) => clients.get(id).capabilities.interrupt);
  assert.deepEqual(supported.sort(), ["agy", "claude", "codex"]);
});

function question(t: TestContext) {
  let subjectId = "";
  const f = consoleFixture(t, (_, exchangeId) =>
    call("dispatch_to_subject", { exchangeId, subjectId }),
  );
  const { runId } = f.dispatcher.action("/v1/subjects", {
    cwd: project,
    text: "Inspect the library",
  });
  const r = f.db.run(runId!);
  subjectId = r.subject;
  r.questionId = crypto.randomUUID();
  r.question = "Which platform?";
  finish(f.db, r, "waiting", r.question);
  return { f, r };
}

test("a submitted answer stays visible while delivery is pending", (t) => {
  const { f, r } = question(t);
  f.dispatcher.action("/v1/runs/" + r.id + "/answer", {
    questionId: r.questionId,
    text: "Linux",
  });
  const entries = f.db
    .snapshot()
    .entries.filter(
      (e) => e.run === r.id && e.role === "You" && e.text === "Linux",
    );
  assert.equal(entries.length, 1);
  assert.equal(entries[0].inputId, f.db.run(r.id).answerId);
});

test("dispatch to a waiting project explains the question without rejecting an input", async (t) => {
  const { f, r } = question(t);
  const before = f.db.snapshot();
  const waiting = f.db.run(r.id);
  const x = await f.ask("Continue inspecting the library");
  assert.match(x.answer ?? "", /This project is waiting for your answer/);
  assert.match(x.answer!, /Which platform\?/);
  assert.match(x.answer!, /Space n/);
  assert(x.answer!.includes("answer " + r.questionId));
  assert.deepEqual(f.db.snapshot().inputs, []);
  assert.equal(x.kind, "status");
  assert.equal(x.run, r.id);
  assert.equal(x.subject, r.subject);
  assert.deepEqual(f.db.snapshot().inbox, before.inbox);
  assert.deepEqual(f.db.run(r.id), waiting);
  assert.deepEqual(
    f.db.snapshot().entries.filter((e) => e.subject === r.subject),
    before.entries.filter((e) => e.subject === r.subject),
  );
  assert.equal(f.requests.length, 1);
  const answered = await f.ask("answer " + r.questionId + " Linux");
  assert.equal(answered.kind, "answer");
  assert.equal(f.db.run(r.id).status, "queued");
  assert.equal(f.requests.length, 1);
});

test("the waiting explanation bounds the excerpt and keeps an ignored reminder muted", async (t) => {
  const { f, r } = question(t);
  const pending = f.db.snapshot().inbox[0];
  f.dispatcher.action("/v1/inbox/" + pending.id + "/ignore", {
    questionId: r.questionId,
  });
  r.question =
    "Use API_TOKEN=privateValue?\n\t" +
    String.fromCharCode(27) +
    "`" +
    "x".repeat(500) +
    "tail";
  f.db.put("runs", r);
  const x = await f.ask("Continue inspecting the library");
  assert.match(x.answer!, /Use API_TOKEN=\*{3}/);
  assert.match(x.answer!, /Space n .*ignored/);
  assert.match(x.answer!, /\[excerpt\]/);
  assert.doesNotMatch(x.answer!, /privateValue|\x1b|tail/);
  assert(x.answer!.includes("answer " + r.questionId + " <text>"));
  assert(x.answer!.length < 360);
  f.restart();
  assert.deepEqual(f.db.snapshot().inbox, [{ ...pending, muted: true }]);
  assert.deepEqual(f.db.snapshot().inputs, []);
  assert.equal(f.db.run(r.id).question, r.question);
});

test("a question published just before console dispatch wins over an ordinary send", async (t) => {
  let subjectId = "";
  const f = consoleFixture(t, (_, exchangeId) =>
    call("dispatch_to_subject", { exchangeId, subjectId }),
  );
  const { runId } = f.dispatcher.action("/v1/subjects", {
    cwd: project,
    text: "Inspect the library",
  });
  const r = f.db.run(runId!);
  subjectId = r.subject;
  r.status = "running";
  r.attempt = crypto.randomUUID();
  r.started = Date.now();
  f.db.put("runs", r);
  f.db.put("attempts", { id: r.attempt, run: r.id, started: r.started });
  const file = base(r);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file + ".inputs", JSON.stringify({ [r.attempt]: "completed" }));
  writeFileSync(
    file + ".done",
    JSON.stringify({ result: "", question: "Which language?" }),
  );
  const x = await f.ask("Continue inspecting the library");
  const waiting = f.db.run(r.id);
  assert.equal(waiting.status, "waiting");
  assert(waiting.questionId);
  assert.equal(x.kind, "status");
  assert.match(x.answer!, /Which language\?/);
  assert(x.answer!.includes("answer " + waiting.questionId + " <text>"));
  assert.deepEqual(f.db.snapshot().inputs, []);
  assert.equal(f.db.snapshot().inbox.length, 1);
  assert.equal(f.db.snapshot().inbox[0].questionId, waiting.questionId);
  assert.equal(f.requests.length, 1);
  const direct = f.dispatcher.action("/v1/subjects/" + subjectId + "/send", {
    text: "ordinary send",
  });
  assert.equal(direct.delivery, "rejected");
  assert.equal(f.db.run(r.id).status, "waiting");
});

test("only runs predating the first successful start and lacking structured evidence get a history label", (t) => {
  const f = consoleFixture(t, () => assert.fail("Unexpected model call"));
  const start = f.dispatcher.action("/v1/subjects", {
    cwd: project,
    text: "First turn",
  });
  const original = f.db.run(start.runId!);
  const boundary = 1_800_000_000_000;
  const old = {
    subject: original.subject,
    parent: original.id,
    status: "failed",
    started: boundary - 1,
    ended: boundary + 1,
    issue: "timeout",
    progress: "Bash",
    activityAt: boundary + 1,
    text: "A historical job",
  };
  // Simulate a schema 7 writer that has never opened the new tables.
  f.db.db.exec("DROP TABLE turn_history; DROP INDEX attempt_activity");
  f.db.put("runs", {
    ...original,
    started: boundary - 100,
    status: "completed",
  });
  f.db.put("runs", { ...old, id: "legacy" });
  f.db.put("runs", { ...old, id: "limited", timeoutMs: 12345 });
  f.db.put("runs", { ...old, id: "same", started: boundary });
  f.db.put("runs", { ...old, id: "missing", started: undefined });
  f.db.put("runs", { ...old, id: "invalid", started: 0 });
  f.db.put("runs", {
    ...old,
    id: "future",
    started: boundary + 1,
    earlierVersion: true,
  });
  f.db.put("runs", {
    ...old,
    id: "supervised",
    supervision: { v: 1, attempt: "first", hardLimitMs: 5000 },
  });
  f.db.put("runs", {
    ...old,
    id: "active",
    activity: { completed: 1, operations: 0, failed: 0 },
  });
  f.db.put("runs", { ...old, id: "previous", attempt: "latest" });
  f.db.put("attempts", {
    id: "first",
    run: "previous",
    activity: { tail: [] },
  });
  f.db.put("attempts", { id: "latest", run: "previous" });
  const seq = f.db.seq();
  const stored = f.db.all("runs");
  let now = boundary;
  t.mock.method(Date, "now", () => now);
  const check = () => {
    const snap = f.db.snapshot();
    assert.deepEqual(
      snap.runs.filter((r) => r.earlierVersion).map((r) => r.id),
      [original.id, "legacy", "limited"],
    );
    assert.equal(snap.runs.find((r) => r.id === "limited")!.timeoutMs, 12345);
    assert.equal(snap.throughSeq, seq);
    assert.deepEqual(f.db.all("runs"), stored);
    assert.equal(f.db.db.prepare("PRAGMA user_version").get()?.user_version, 7);
  };
  f.restart();
  check();
  now += 10_000;
  f.restart();
  check();
  // A late attempt record can refine the display without rewriting the run.
  f.db.put("attempts", { id: "late", run: "legacy", activity: { tail: [] } });
  assert(!f.db.snapshot().runs.find((r) => r.id === "legacy")!.earlierVersion);
  f.restart();
  assert(!f.db.snapshot().runs.find((r) => r.id === "legacy")!.earlierVersion);
  assert.deepEqual(f.db.all("runs"), stored);
});

test("a failed history upgrade rolls back ownership and records the boundary only on retry", async (t) => {
  const f = consoleFixture(t, () => assert.fail("Unexpected model call"));
  const { Store } = await import("../src/core/db.ts");
  f.db.db.exec(
    "DELETE FROM owner; DELETE FROM turn_history; DROP INDEX attempt_activity; CREATE TRIGGER abort_upgrade BEFORE INSERT ON turn_history BEGIN SELECT RAISE(ABORT, 'blocked'); END",
  );
  assert.throws(() => new Store(), /blocked/);
  for (const table of ["owner", "turn_history"]) {
    assert.deepEqual(f.db.db.prepare("SELECT * FROM " + table).all(), []);
  }
  assert(
    !f.db.db
      .prepare("SELECT 1 FROM sqlite_master WHERE name='attempt_activity'")
      .get(),
  );
  f.db.db.exec("DROP TRIGGER abort_upgrade");
  t.mock.method(Date, "now", () => 123456);
  f.restart();
  assert.equal(
    f.db.db.prepare("SELECT first_start FROM turn_history").get()?.first_start,
    123456,
  );
});
