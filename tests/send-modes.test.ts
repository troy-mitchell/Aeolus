import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  rmSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { consoleFixture, project } from "./console-fixture.ts";
import { setup } from "./fixture.ts";
import { home, identity } from "../src/core/config.ts";
import type { NativeInput, Run, Entry } from "../src/core/db.ts";
import { base } from "../src/control/inputs.ts";
import { finish, prepare } from "../src/modules/sessions/index.ts";
import { history } from "../src/modules/sessions/work.ts";

function target(r: Run) {
  return { expectedRun: r.id, expectedAttempt: r.attempt };
}

async function daemon(t: TestContext, adapter: string) {
  const f = await setup({ architect: { adapter }, timeoutMs: 60000 });
  t.after(async () => {
    try {
      const active = (await f.api()).runs.filter(
        (r: Run) => r.status === "running",
      );
      for (const r of active) await f.api("runs/" + r.id + "/cancel", {});
      if (active.length)
        await f.until((s) => s.runs.every((r: Run) => r.status !== "running"));
    } finally {
      await f.close();
    }
  });
  writeFileSync(
    f.dir + "/" + adapter,
    readFileSync("tests/fixtures/interrupt.cjs"),
    { mode: 0o700 },
  );
  const { runId, subjectId } = await f.follow("hold step");
  const send = (b: object) => f.api("subjects/" + subjectId + "/send", b);
  const frames = () =>
    readFileSync(f.cwd + "/frames", "utf8")
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s));
  const start = await f.until((s) => s.runs[0]?.activity?.current);
  assert.equal(start.runs[0].canInterrupt, true);
  assert.equal(start.runs[0].timeoutMs, 60000);
  assert.equal(start.runs[0].earlierVersion, undefined);
  assert.equal(start.runs[0].id, runId);
  return { ...f, frames, send, run: start.runs[0] as Run };
}

for (const adapter of ["claude", "codex"]) {
  test(
    adapter +
      " orders step, interrupt and held turns across two daemon restarts",
    async (t) => {
      const { api, until, send, run, restart, dir, frames } = await daemon(
        t,
        adapter,
      );
      const step = await send({ text: "clarification" });
      const extra = {
        ...target(run),
        mode: "queue",
        text: "hold another",
        requestId: crypto.randomUUID(),
      };
      const first = await send(extra);
      assert.equal(first.delivery, "held");
      assert.deepEqual(await send(extra), first);
      await assert.rejects(send({ ...extra, mode: "interrupt" }), /conflict/);
      const last = await send({
        ...target(run),
        mode: "queue",
        text: "final request",
      });
      const before = await until((s) => s.inputs[0]?.status === "queued");
      assert.deepEqual(
        before.inputs.map((i: NativeInput) => i.mode),
        ["step", "queue", "queue"],
      );
      assert.deepEqual(
        before.inputs.map((i: NativeInput) => i.status),
        ["queued", "held", "held"],
      );
      assert.equal(before.runs.length, 1);
      assert(!JSON.stringify(frames()).includes("hold another"));
      assert(!JSON.stringify(frames()).includes("final request"));
      await restart();
      const held = await api();
      assert.deepEqual(held.inputs, before.inputs);
      for (const { inputId } of [first, last])
        assert.equal(
          held.entries.filter((e: Entry) => e.inputId === inputId).length,
          1,
        );
      const correction = {
        ...target(run),
        mode: "interrupt",
        text: "revised",
        requestId: crypto.randomUUID(),
      };
      const result = await send(correction);
      const next = await until((s) => s.runs[1]?.activity?.current);
      assert.equal(next.runs[0].status, "completed");
      assert(!next.runs[0].cancel);
      assert.equal(next.runs[1].text, extra.text);
      assert.deepEqual(
        next.inputs.map((i: NativeInput) => i.status),
        ["completed", "released", "held", "completed"],
      );
      assert.equal(next.inputs[0].id, step.inputId);
      assert.equal(next.inputs[1].run, next.runs[1].id);
      const interrupt = next.inputs[3];
      assert.equal(next.runs[0].interruptTimeline.segments[0].id, interrupt.id);
      assert(!next.runs[0].interruptTimeline.preview);
      assert.equal(interrupt.actor, "user");
      assert.equal(interrupt.mode, "interrupt");
      assert(
        Number.isSafeInteger(interrupt.at) && interrupt.at >= run.started!,
      );
      assert(
        !existsSync(join(dir, "state", "workers", run.attempt + ".cancel")),
      );
      assert(
        !existsSync(join(dir, "state", "workers", run.attempt + ".interrupt")),
      );
      assert.deepEqual(
        JSON.parse(
          readFileSync(
            join(dir, "state", "workers", run.attempt + ".inputs"),
            "utf8",
          ),
        ),
        {
          [run.attempt!]: "interrupted",
          [step.inputId]: "completed",
          [result.inputId]: "completed",
        },
      );
      await restart();
      assert.deepEqual(await send(correction), result);
      await assert.rejects(
        send({ ...correction, requestId: crypto.randomUUID() }),
        /turn changed/,
      );
      assert(!JSON.stringify(frames()).includes("final request"));
      await send({
        ...target(next.runs[1]),
        mode: "interrupt",
        text: "continue now",
      });
      const end = await until((s) => s.runs[2]?.status === "completed");
      assert.equal(end.runs.length, 3);
      assert.deepEqual(
        end.runs.map((r: Run) => r.text),
        ["hold step", "hold another", "final request"],
      );
      for (const { inputId } of [first, last]) {
        const item = end.inputs.find((i: NativeInput) => i.id === inputId);
        assert.equal(item.status, "released");
        assert.deepEqual(
          end.entries
            .filter((e: Entry) => e.id === inputId)
            .map((e: Entry) => e.run),
          [item.run],
        );
      }
      const sent = frames();
      const prompts = sent.filter((e) => e.text);
      assert.equal(new Set(prompts.map((e) => e.session)).size, 1);
      assert.equal(sent.filter((e) => e.interrupt).length, 2);
      assert.deepEqual(
        prompts.map((e) => e.text),
        [
          "hold step",
          ...(adapter === "claude"
            ? ["clarification", "revised"]
            : ["clarification\n\nrevised"]),
          "hold another",
          "continue now",
          "final request",
        ],
      );
      await assert.rejects(
        send({ ...target(run), mode: "interrupt", text: "stale" }),
        /turn changed/,
      );
      assert.equal((await api()).runs.length, 3);
    },
  );
}

test("cancellation visibly discards every held turn without starting a new worker", async (t) => {
  const { api, until, send, run, restart, frames } = await daemon(t, "claude");
  for (const text of ["next one", "next two"])
    await send({ ...target(run), mode: "queue", text });
  await restart();
  await api("runs/" + run.id + "/cancel", {});
  const end = await until((s) => s.runs[0].status === "cancelled");
  assert.deepEqual(
    end.inputs.map((i: NativeInput) => i.status),
    ["rejected", "rejected"],
  );
  assert.deepEqual(
    end.entries
      .filter((e: Entry) => e.role === "Not delivered")
      .map((e: Entry) => e.text),
    ["next one", "next two"],
  );
  await restart();
  assert.equal((await api()).runs.length, 1);
  assert.equal(frames().length, 1);
});

function running(t: TestContext) {
  const f = consoleFixture(t, () => {
    throw Error("Unexpected model call");
  });
  const start = f.dispatcher.action("/v1/subjects", {
    cwd: project,
    text: "request",
  });
  const run = f.db.run(start.runId!);
  run.status = "running";
  run.attempt = crypto.randomUUID();
  run.started = Date.now();
  f.db.put("runs", run);
  f.db.put("attempts", {
    id: run.attempt,
    run: run.id,
    pid: process.pid,
    birth: identity(process.pid),
    started: run.started,
  });
  mkdirSync(join(home, "workers"), { recursive: true });
  const send = (data: object) =>
    f.dispatcher.action("/v1/subjects/" + run.subject + "/send", {
      text: "new request",
      ...data,
    });
  const version = () =>
    f.db.db.prepare("PRAGMA user_version").get()?.user_version;
  return { f, run, send, version };
}

test("older workers including Agy cannot receive a disguised interrupt", (t) => {
  const { f, run, send, version } = running(t);
  const body = { mode: "interrupt", ...target(run) };
  assert.throws(() => send(body), /cannot interrupt/);
  assert.throws(() => send({ mode: "queue" }), /turn changed/);
  assert.throws(
    () => send({ ...body, expectedAttempt: "other" }),
    /turn changed/,
  );
  assert.throws(() => send({ mode: "other" }), /cannot be overridden/);
  assert.throws(
    () => f.dispatcher.action("/v1/mainstage/send", body),
    /cannot be overridden/,
  );
  assert.throws(
    () =>
      f.dispatcher.action("/v1/subjects/" + run.subject + "/send", body, true),
    /cannot be overridden/,
  );
  // An older writer can retain an unfamiliar field while replacing the worker.
  f.db.put("runs", { ...run, interruptAttempt: "previous" });
  assert(!f.db.snapshot().runs[0].canInterrupt);
  assert.throws(() => send(body), /cannot interrupt/);
  f.db.put("subjects", { ...f.db.subject(run.subject), adapter: "agy" });
  f.db.put("runs", { ...run, interruptAttempt: undefined });
  assert.throws(() => send(body), /cannot interrupt/);
  assert.deepEqual(f.db.snapshot().inputs, []);
  assert.equal(version(), 7);
  assert.equal(send({ ...body, mode: "queue" }).delivery, "held");
  assert.equal(version(), 8);
});

test("held turns and the minimum writer version commit together, including rollback and restart", (t) => {
  const { f, run, send, version } = running(t);
  const stage = () => send({ ...target(run), mode: "queue" });
  assert.throws(
    () =>
      f.db.tx(() => {
        stage();
        throw Error("rollback");
      }),
    /rollback/,
  );
  assert.equal(version(), 7);
  assert.deepEqual(f.db.snapshot().inputs, []);
  const key = stage().inputId!;
  assert.equal(version(), 8);
  assert.equal(history(f.db, run.subject).length, 0);
  assert.equal(f.db.all<Entry>("entries").length, 1);
  const before = f.db.snapshot();
  f.restart();
  assert.equal(version(), 8);
  assert.deepEqual(f.db.snapshot().inputs, before.inputs);
  assert.deepEqual(f.db.snapshot().entries, before.entries);
  const settle = () =>
    f.dispatcher.end(f.db.run(run.id), "completed", "finished");
  assert.throws(
    () =>
      f.db.tx(() => {
        settle();
        throw Error("rollback release");
      }),
    /rollback/,
  );
  assert.equal(f.db.run(run.id).status, "running");
  assert.equal(f.db.snapshot().inputs[0].status, "held");
  f.db.tx(settle);
  f.restart();
  const after = f.db.snapshot();
  assert.equal(after.runs.length, 2);
  assert.equal(after.runs[1].status, "queued");
  assert.equal(after.runs[1].id, after.inputs[0].run);
  assert.equal(after.inputs[0].status, "released");
  assert.deepEqual(
    after.entries.map((e) => e.text),
    ["request", "finished", "new request"],
  );
  assert.equal(after.entries.at(-1)?.id, key);
});

test("a newer database is refused without changing the journal, tables or owner", async (t) => {
  mkdirSync(home);
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const path = join(home, "state.sqlite");
  const db = new DatabaseSync(path);
  db.exec(
    "PRAGMA journal_mode=DELETE; CREATE TABLE owner(pid INTEGER,birth TEXT); INSERT INTO owner VALUES(2,'original'); PRAGMA user_version=13",
  );
  db.close();
  const original = readFileSync(path);
  const { Store } = await import("../src/core/db.ts");
  assert.throws(() => new Store(), /newer version/);
  assert.deepEqual(readFileSync(path), original);
  assert(!existsSync(path + "-wal"));
});

test("a held turn waits across delegation, quota, a question and an unconfirmed stop", (t) => {
  const { f, run, send } = running(t);
  const first = send({ mode: "queue", ...target(run) });
  const second = send({ mode: "queue", ...target(run), text: "last request" });
  const check = () => {
    f.restart();
    assert.deepEqual(
      f.db.snapshot().inputs.map((i) => i.status),
      ["held", "held"],
    );
    assert(
      !history(f.db, run.subject).some(
        (e) => e.text === "new request" || e.text === "last request",
      ),
    );
    assert.equal(f.db.snapshot().runs.filter((r) => !r.parent).length, 1);
  };
  const parent = f.db.run(run.id);
  parent.status = "delegated";
  const child: Run = {
    id: crypto.randomUUID(),
    parent: parent.id,
    status: "running",
    subject: parent.subject,
    text: "job",
  };
  parent.child = child.id;
  f.db.put("runs", parent);
  f.db.put("runs", child);
  f.db.tx(() => f.dispatcher.end(child, "completed", "report"));
  assert.equal(f.db.run(parent.id).status, "queued");
  check();
  f.db.put("runs", { ...f.db.run(parent.id), status: "waiting_quota" });
  check();
  const question = {
    ...f.db.run(parent.id),
    questionId: crypto.randomUUID(),
    question: "Continue?",
  };
  f.db.tx(() => finish(f.db, question, "waiting", "Continue?"));
  check();
  f.dispatcher.action("/v1/runs/" + parent.id + "/answer", {
    questionId: question.questionId,
    text: "Go ahead",
  });
  check();
  f.db.tx(() =>
    finish(f.db, f.db.run(parent.id), "uncertain", "Check the result"),
  );
  check();
  f.db.tx(() =>
    f.dispatcher.end(f.db.run(parent.id), "failed", "Confirmed stopped"),
  );
  const next = f.db.active()[0];
  assert.equal(next.text, "new request");
  assert.equal(f.db.get<NativeInput>("inputs", first.inputId!).run, next.id);
  assert.deepEqual(next.queuedTurns, [second.inputId]);
  f.dispatcher.action("/v1/runs/" + next.id + "/cancel", {});
  f.restart();
  assert.equal(f.db.active().length, 0);
  assert.deepEqual(
    f.db.snapshot().inputs.map((i) => i.status),
    ["released", "rejected"],
  );
});

test("cancelling a delegated parent immediately rejects the held work", (t) => {
  const { f, run, send } = running(t);
  send({ mode: "queue", ...target(run) });
  const child: Run = {
    id: crypto.randomUUID(),
    parent: run.id,
    status: "running",
    subject: run.subject,
    text: "job",
  };
  f.db.put("runs", {
    ...f.db.run(run.id),
    status: "delegated",
    child: child.id,
  });
  f.db.put("runs", child);
  f.dispatcher.action("/v1/runs/" + run.id + "/cancel", {});
  assert.equal(f.db.snapshot().inputs[0].status, "rejected");
  assert.equal(f.db.run(child.id).cancel, true);
  f.db.tx(() =>
    f.dispatcher.end(f.db.run(child.id), "completed", "already finished"),
  );
  f.restart();
  assert.equal(f.db.active().length, 0);
  assert.deepEqual(
    f.db
      .snapshot()
      .entries.filter((e) => e.text === "new request")
      .map((e) => e.role),
    ["Not delivered"],
  );
});

test("an interrupt in flight cannot authorize cancellation or retry on an unknown receipt", (t) => {
  const { f, run, send } = running(t);
  f.db.put("runs", { ...run, interruptAttempt: run.attempt });
  const { inputId } = send({ mode: "interrupt", ...target(run) });
  send({ mode: "queue", ...target(run), text: "later" });
  const file = base(run);
  writeFileSync(
    file + ".inputs",
    JSON.stringify({ [run.attempt!]: "interrupted", [inputId!]: "unknown" }),
  );
  writeFileSync(
    file + ".done",
    JSON.stringify({ result: "partial", unconfirmed: true }),
  );
  f.dispatcher.observe(run);
  f.restart();
  const snapshot = f.db.snapshot();
  assert.equal(snapshot.runs[0].status, "uncertain");
  assert(!snapshot.runs[0].cancel);
  assert.deepEqual(
    snapshot.inputs.map((i) => i.status),
    ["unknown", "held"],
  );
  assert.equal(
    snapshot.entries.filter((e) => e.text === "new request").length,
    1,
  );
  assert.equal(snapshot.runs.length, 1);
  assert(!existsSync(file + ".cancel"));
});

for (const outcome of [
  "completed",
  "interrupted",
  "rejected",
  "unknown",
  "cancel",
  "preflight",
]) {
  test(
    "a queued answer keeps one identity through restart and " + outcome,
    (t) => {
      const { f, run, version } = running(t);
      const question = {
        ...run,
        questionId: crypto.randomUUID(),
        question: "Which target?",
      };
      f.db.tx(() => finish(f.db, question, "waiting", question.question!));
      const path = "/v1/runs/" + run.id;
      const text = "target A";
      f.dispatcher.action(path + "/answer", {
        questionId: question.questionId,
        text,
      });
      const read = () => {
        const entries = f.db
          .snapshot()
          .entries.filter((e) => e.subject === run.subject && e.text === text);
        assert.equal(entries.length, 1);
        return entries[0];
      };
      const before = read();
      assert(before.id && before.pendingAnswer);
      assert.equal(before.role, "You");
      assert(!f.db.all<Entry>("entries").some((e) => e.text === text));
      f.restart();
      assert.deepEqual(read(), before);
      const active = f.db.run(run.id);
      if (outcome === "cancel") f.dispatcher.action(path + "/cancel", {});
      else if (outcome === "preflight")
        f.db.tx(() => f.dispatcher.rejectAnswer(active, "Cannot launch"));
      else {
        active.attempt = crypto.randomUUID();
        active.status = "running";
        f.db.put("runs", active);
        f.db.put("attempts", {
          id: active.attempt,
          run: run.id,
          started: Date.now(),
          pid: process.pid,
          birth: identity(process.pid),
        });
        const file = base(active);
        writeFileSync(
          file + ".inputs",
          JSON.stringify({ [active.attempt]: outcome }),
        );
        f.dispatcher.observe(active);
        assert.equal(
          read().pendingAnswer,
          outcome === "unknown" ? true : undefined,
        );
        assert.equal(read().id, before.id);
        f.restart();
        writeFileSync(
          file + ".done",
          JSON.stringify({
            result: "ok",
            unconfirmed: outcome === "unknown",
            error: outcome === "rejected" ? "refused" : undefined,
          }),
        );
        f.dispatcher.observe(f.db.run(run.id));
      }
      f.restart();
      const entry = read();
      assert.equal(entry.id, before.id);
      assert(!entry.pendingAnswer);
      assert.equal(
        entry.role,
        ["completed", "interrupted"].includes(outcome)
          ? "You"
          : outcome === "unknown"
            ? "Verify answer delivery"
            : "Not delivered",
      );
      assert(!f.db.run(run.id).answer);
      if (outcome === "rejected" || outcome === "preflight") {
        assert.equal(f.db.run(run.id).status, "waiting");
        assert.equal(f.db.run(run.id).questionId, question.questionId);
      }
      assert.equal(version(), 7);
    },
  );
}

test("pending and settled answers stay beside the question when a correction arrives", (t) => {
  const { f, run } = running(t);
  const q = {
    ...run,
    notify: true,
    questionId: crypto.randomUUID(),
    question: "Target?",
  };
  f.db.tx(() => finish(f.db, q, "waiting", q.question));
  f.dispatcher.action("/v1/runs/" + q.id + "/answer", {
    questionId: q.questionId,
    text: "Linux",
  });
  const original = f.db.snapshot().entries.find((e) => e.text === "Linux")!;
  assert(original.pendingAnswer);
  f.db.entry(q.subject, "You", "also BSD", q.id, "more");
  const check = () => {
    const entries = f.db.snapshot().entries;
    const subject = entries.filter((e) => e.subject === q.subject);
    assert.deepEqual(
      subject.slice(1, 4).map((e) => e.text),
      ["Target?", "Linux", "also BSD"],
    );
    assert(!entries.some((e) => e.subject === "main" && e.text === "Linux"));
    assert.equal(subject[2].id, original.id);
    assert.equal(subject[2].at, original.at);
    return subject[2];
  };
  assert(check().pendingAnswer);
  f.restart();
  const r = f.db.run(q.id);
  f.db.tx(() => {
    f.db.answerEntry(r, "You", "worker");
    f.dispatcher.end(r, "completed", "finished");
  });
  f.restart();
  assert(!check().pendingAnswer);
});

for (const mode of ["clarify", "supplement"]) {
  test(
    mode +
      " preserves the decision, answer address and evidence across restart",
    (t) => {
      const { f, run, version } = running(t);
      const questionId = crypto.randomUUID(),
        question = "Enable tracing?",
        form = { choices: ["Yes", "No"], custom: true };
      f.db.tx(() =>
        finish(
          f.db,
          { ...run, questionId, question, form },
          "waiting",
          question,
        ),
      );
      const path = "/v1/runs/" + run.id + "/answer";
      const text = "  Consider the logs.\nExample  ";
      const send = () => f.dispatcher.action(path, { questionId, text, mode });
      assert.throws(
        () => f.dispatcher.action(path, { questionId, choices: [0], mode }),
        /unavailable/,
      );
      assert.throws(
        () =>
          f.db.tx(() => {
            send();
            throw Error("rollback");
          }),
        /rollback/,
      );
      assert.equal(version(), 7);
      send();
      f.restart();
      assert.equal(version(), 9);
      const active = f.db.run(run.id);
      assert.equal(active.discussion, mode);
      active.attempt = crypto.randomUUID();
      active.status = "running";
      const packet = prepare(
        f.db,
        f.db.subject(run.subject),
        active,
        active.attempt,
        8000,
      );
      assert.match(packet.prompt, /not a decision or approval/);
      assert(packet.prompt.includes(text));
      f.db.put("runs", active);
      f.db.put("attempts", {
        id: active.attempt,
        run: run.id,
        started: Date.now(),
        pid: process.pid,
        birth: identity(process.pid),
      });
      writeFileSync(
        base(active) + ".inputs",
        JSON.stringify({ [active.attempt]: "completed" }),
      );
      writeFileSync(
        base(active) + ".done",
        JSON.stringify(
          mode === "clarify"
            ? { result: "Details" }
            : { result: "Ignored", delegate: { category: "test", task: "no" } },
        ),
      );
      f.dispatcher.observe(active);
      f.restart();
      const again = f.db.run(run.id);
      assert.equal(again.status, "waiting");
      assert.equal(again.question, question);
      assert.deepEqual(again.form, form);
      assert.notEqual(again.questionId, questionId);
      assert.equal(again.discussion, undefined);
      assert.equal(
        f.db.all<Entry>("entries").filter((e) => e.text === text).length,
        1,
      );
      assert.match(
        f.db.pendingNotices()[0].text,
        mode === "clarify" ? /Details/ : /withheld/,
      );
      assert.throws(send);
      f.dispatcher.action(path, { questionId: again.questionId, choices: [1] });
      assert.equal(f.db.run(run.id).answer, "No");
    },
  );
}

test("delegated console and project sends queue on the parent and never enter a child or its review", (t) => {
  const { f, run, send, version } = running(t);
  const child: Run = {
    id: crypto.randomUUID(),
    parent: run.id,
    status: "running",
    subject: run.subject,
    text: "job",
    attempt: crypto.randomUUID(),
  };
  const parent: Run = { ...run, status: "delegated", child: child.id };
  f.db.put("runs", parent);
  f.db.put("runs", child);
  assert(
    f.db.snapshot().runs.find((r) => r.id === parent.id)?.queueAfterReview,
  );
  assert.throws(
    () => send({ ...target(run), mode: "interrupt" }),
    /turn changed/,
  );
  assert.throws(
    () => send({ ...target(child), mode: "queue" }),
    /turn changed/,
  );
  assert.throws(
    () => send({ ...target(run), expectedAttempt: "stale", mode: "queue" }),
    /turn changed/,
  );
  assert.equal(version(), 7);
  const path = "/v1/subjects/" + run.subject + "/send";
  const consoleSend = () =>
    f.dispatcher.action(path, { text: "console note" }, true);
  assert.throws(
    () =>
      f.db.tx(() => {
        consoleSend();
        throw Error("rollback");
      }),
    /rollback/,
  );
  assert.equal(version(), 7);
  const first = send({ text: "direct note" });
  assert.equal(version(), 8);
  const second = consoleSend();
  const third = send({ ...target(run), mode: "queue", text: "queued note" });
  for (const receipt of [first, second, third]) {
    assert.equal(receipt.delivery, "held");
    assert.equal(receipt.runId, run.id);
  }
  f.restart();
  const snapshot = f.db.snapshot();
  assert.equal(snapshot.inputs.length, 3);
  assert(
    snapshot.inputs.every(
      (i) => i.mode === "queue" && i.status === "held" && !i.attempt,
    ),
  );
  assert.equal(
    snapshot.entries.filter((e) => e.text.endsWith(" note")).length,
    3,
  );
  assert.deepEqual(f.db.run(child.id), child);
  assert.equal(f.db.run(run.id).notify, run.notify);
  assert.equal(history(f.db, run.subject).length, 0);
  f.db.tx(() => f.dispatcher.end(child, "completed", "report"));
  const review = f.db.run(run.id);
  assert.equal(review.status, "queued");
  assert(!review.review?.includes("note"));
  assert.equal(
    send({ ...target(run), mode: "queue", text: "review note" }).delivery,
    "held",
  );
  assert.equal(send({ text: "late note" }).delivery, "held");
  f.db.put("runs", {
    ...f.db.run(run.id),
    status: "running",
    attempt: crypto.randomUUID(),
  });
  assert.throws(() => send({ ...target(run), mode: "queue" }), /turn changed/);
  for (const text of [
    "direct note",
    "console note",
    "queued note",
    "review note",
    "late note",
  ]) {
    const active = f.db.active()[0];
    f.db.tx(() => f.dispatcher.end(active, "completed", "reviewed"));
    f.restart();
    const [next] = f.db.active();
    assert.equal(next.text, text);
    assert.equal(next.notify, text === "console note");
    assert.equal(
      f.db.snapshot().entries.filter((e) => e.text === text).length,
      1,
    );
  }
});
test("cancelling during delegation rejects both new messages without replay", (t) => {
  const { f, run, send } = running(t);
  const child: Run = {
    id: crypto.randomUUID(),
    parent: run.id,
    status: "running",
    subject: run.subject,
    text: "job",
  };
  f.db.put("runs", { ...run, status: "delegated", child: child.id });
  f.db.put("runs", child);
  send({ text: "first" });
  f.dispatcher.action(
    "/v1/subjects/" + run.subject + "/send",
    { text: "second" },
    true,
  );
  f.dispatcher.action("/v1/runs/" + run.id + "/cancel", {});
  assert.throws(() => send({ ...target(run), mode: "queue" }));
  f.restart();
  assert.deepEqual(
    f.db.snapshot().inputs.map((i) => i.status),
    ["rejected", "rejected"],
  );
  assert.equal(
    f.db.snapshot().entries.filter((e) => e.role === "Not delivered").length,
    2,
  );
});

test("a completed correction is readable while the client drains, without releasing the workspace", async (t) => {
  const { until, send, run, restart, cwd } = await daemon(t, "claude");
  const correction = await send({
    ...target(run),
    mode: "interrupt",
    text: "reply then drain",
  });
  const live = await until((s) => s.runs[0].interruptTimeline?.preview);
  const timeline = live.runs[0].interruptTimeline;
  assert.equal(timeline.attempt, run.attempt);
  assert.equal(timeline.segments.length, 1);
  assert.equal(timeline.segments[0].id, correction.inputId);
  assert(timeline.segments[0].started >= run.started!);
  assert.equal(timeline.preview.id, correction.inputId);
  assert.equal(timeline.preview.text, "received");
  assert.equal(live.runs[0].status, "running");
  assert(!live.runs[0].canInterrupt);
  assert(!live.entries.some((e: Entry) => e.text === "received"));
  await assert.rejects(send({ text: "late input" }), /finishing/);
  await send({ ...target(run), mode: "queue", text: "after drain" });
  await restart();
  const resumed = await until((s) => s.runs[0].interruptTimeline?.preview);
  assert.deepEqual(resumed.runs[0].interruptTimeline, timeline);
  assert.equal(resumed.runs.length, 1);
  writeFileSync(join(cwd, "allow-exit"), "");
  const end = await until((s) => s.runs[1]?.status === "completed");
  assert.equal(end.runs[0].status, "completed");
  assert.equal(end.runs[0].interruptTimeline.preview, undefined);
  assert.equal(end.runs[0].interruptTimeline.answeredAt, timeline.preview.at);
  assert.equal(
    end.entries.filter((e: Entry) => e.run === run.id && e.text === "received")
      .length,
    1,
  );
  assert.equal(end.runs[1].text, "after drain");
});

test("closed native input keeps the writer and queue without advertising an interrupt", (t) => {
  const { f, run, send } = running(t);
  run.interruptAttempt = run.attempt;
  f.db.put("runs", run);
  const file = base(run);
  writeFileSync(file + ".closed", JSON.stringify("old"));
  f.dispatcher.tick();
  assert.equal(f.db.snapshot().runs[0].canInterrupt, true);
  writeFileSync(file + ".closed", JSON.stringify(run.attempt));
  assert.throws(() => send({ mode: "interrupt", ...target(run) }), /finishing/);
  f.dispatcher.tick();
  const current = f.db.snapshot().runs[0];
  assert.equal(current.status, "running");
  assert.equal(current.inputClosed, true);
  assert(!current.canInterrupt);
  assert.throws(() => send({}), /finishing/);
  assert.deepEqual(f.db.snapshot().inputs, []);
  assert.equal(send({ mode: "queue", ...target(run) }).delivery, "held");
});
function drained(t: TestContext, proven = true) {
  const ctx = running(t);
  const { f, run } = ctx;
  const s = f.db.subject(run.subject);
  s.generation ??= crypto.randomUUID();
  s.session ||= crypto.randomUUID();
  f.db.put("subjects", s);
  const attempt = f.db.get<any>("attempts", run.attempt!);
  f.db.put("attempts", { ...attempt, generation: s.generation });
  run.session = s.session;
  run.interruptAttempt = run.attempt;
  run.generation = s.generation;
  f.db.put("runs", run);
  const file = base(run);
  const record = (suffix: string, data: unknown) =>
    writeFileSync(file + suffix, JSON.stringify(data));
  record(".closed", run.attempt);
  record(".inputs", { [run.attempt!]: "completed" });
  if (proven) record(".stoppable", run.attempt);
  const stop = () => ctx.send({ ...target(run), mode: "stopAndSend" });
  f.dispatcher.tick();
  assert.equal(!!f.db.snapshot().runs[0].canStopAndSend, proven);
  return { ...ctx, record, file, stop };
}

test("a legacy closed worker can queue but cannot authorize a stop", (t) => {
  const { f, run, file, stop, send } = drained(t, false);
  assert.throws(stop, /unavailable/);
  assert.equal(send({ mode: "queue", ...target(run) }).delivery, "held");
  f.restart();
  f.dispatcher.tick();
  assert(!f.db.snapshot().runs[0].canStopAndSend);
  assert(!existsSync(file + ".interrupt"));
});

test("a revoked stop proof leaves the correction held across restart and a late decision", (t) => {
  const { f, run, record, stop, file } = drained(t);
  stop();
  record(".stoppable", null);
  f.restart();
  f.dispatcher.tick();
  assert(!existsSync(file + ".interrupt"));
  assert(!f.db.snapshot().runs[0].stoppingForInput);
  assert.equal(f.db.snapshot().inputs[0].status, "held");
  record(".done", { result: "Which?", question: "Which?" });
  f.dispatcher.tick();
  assert.equal(f.db.run(run.id).status, "waiting");
  assert.equal(f.db.snapshot().inputs[0].status, "held");
});

test("a displayed stop offer cannot authorize a stale, staged or uncertain writer", (t) => {
  const { f, run, record, stop, file } = drained(t);
  record(".stoppable", "other");
  assert.throws(stop, /unavailable/);
  f.dispatcher.tick();
  assert(!f.db.snapshot().runs[0].canStopAndSend);
  record(".stoppable", run.attempt);
  f.dispatcher.tick();
  assert(f.db.snapshot().runs[0].canStopAndSend);
  record(".closed", "stale");
  assert.throws(stop, /unavailable/);
  record(".closed", run.attempt);
  record(".inputs", { [run.attempt!]: "completed", extra: "unknown" });
  assert.throws(stop, /unavailable/);
  record(".inputs", { [run.attempt!]: "completed" });
  record(".delegate", {});
  assert.throws(stop, /unavailable/);
  assert(!existsSync(file + ".interrupt"));
  assert.equal(f.db.snapshot().inputs.length, 0);
});

test("a recorded stop survives restart and cancellation wins over a held correction", (t) => {
  const { f, run, record, stop, file } = drained(t);
  assert.equal(stop().delivery, "held");
  assert.throws(stop, /unavailable/);
  assert(!existsSync(file + ".interrupt"));
  f.restart();
  f.dispatcher.tick();
  assert(existsSync(file + ".interrupt"));
  assert(f.db.snapshot().runs[0].stoppingForInput);
  f.dispatcher.action("/v1/runs/" + run.id + "/cancel", {});
  record(".done", { result: "", issue: "interrupted", error: "interrupted" });
  f.dispatcher.tick();
  assert.equal(f.db.run(run.id).status, "cancelled");
  assert.equal(f.db.snapshot().inputs[0].status, "rejected");
  assert.equal(f.db.active().length, 0);
});

test("an unconfirmed exit cannot release a correction or a second writer", (t) => {
  const { f, run, record, stop } = drained(t);
  stop();
  record(".done", {
    result: "",
    issue: "process_alive",
    unconfirmed: true,
    error: "still alive",
  });
  f.dispatcher.tick();
  assert.equal(f.db.run(run.id).status, "uncertain");
  assert.equal(f.db.snapshot().inputs[0].status, "held");
  assert.equal(f.db.snapshot().runs.length, 1);
});

test("a ready result wins before the stop marker and the next turn remains ordered", (t) => {
  const { f, run, file, stop, record } = drained(t);
  stop();
  record(".done", { result: "finished first" });
  f.dispatcher.observe(f.db.run(run.id));
  assert(!existsSync(file + ".interrupt"));
  assert.equal(f.db.run(run.id).status, "completed");
  assert.equal(f.db.snapshot().inputs[0].status, "released");
  assert.equal(f.db.active()[0].text, "new request");
});
