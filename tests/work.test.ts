import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
  statSync,
  unlinkSync,
} from "node:fs";
import type { Run } from "../src/core/db.ts";
import type { Observation } from "../src/contracts/work.ts";
import { excerpt } from "../src/contracts/work.ts";
import {
  history,
  ingest,
  record,
  correction,
} from "../src/modules/sessions/work.ts";

const root = mkdtempSync("/tmp/ae-work-");
process.env.AEOLUS_HOME = root;
mkdirSync(root + "/workers");
after(() => rmSync(root, { recursive: true, force: true }));
const { Store } = await import("../src/core/db.ts");
const { architect } = await import("../src/modules/architects/index.ts");
const { runWorker } = await import("../src/control/worker.ts");
const { testDispatcher } = await import("./runtime.ts");
const { config } = await import("../src/core/config.ts");
function close(db: InstanceType<typeof Store>) {
  db.db.exec("DELETE FROM owner");
  db.db.close();
}

test("recover partial visible work after process loss without copying tool payloads", async () => {
  const db = new Store();
  const dispatcher = testDispatcher(db, config());
  const run: Run = {
    id: "run",
    subject: "subject",
    attempt: "lost",
    text: "Research",
    status: "running",
  };
  const session = crypto.randomUUID();
  db.create({
    id: run.subject,
    adapter: "claude",
    cwd: root,
    key: root,
    session,
    resume: true,
    turns: 1,
    title: "Research",
  });
  db.put("runs", run);
  db.put("attempts", { id: "lost", started: 0 });
  const file = root + "/workers/lost";
  const frames = [
    {
      type: "assistant",
      session_id: "elsewhere",
      message: { content: [{ type: "text", text: "other" }] },
    },
    {
      type: "assistant",
      parent_tool_use_id: "nested",
      message: { content: [{ type: "text", text: "nested" }] },
    },
    ...Array(2).fill({
      type: "assistant",
      uuid: "result",
      message: {
        content: [
          { type: "thinking", thinking: "private" },
          {
            type: "text",
            text: "See https://example.org/reference API_TOKEN=hidden",
          },
          {
            type: "tool_use",
            id: "one",
            name: "Edit",
            input: { file_path: "src/a", content: "sensitive" },
          },
          { type: "tool_use", id: "two", name: "Read" },
          { type: "tool_use", id: "three", name: "Write" },
          { type: "tool_use", id: "sk-testmarker", name: "Read" },
          { type: "tool_use", name: "Read" },
        ],
      },
    }),
    {
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "one",
            is_error: true,
            content: "secret",
          },
          { type: "tool_result", tool_use_id: "two", content: "secret" },
        ],
      },
    },
  ];
  await runWorker(
    file,
    {
      adapter: "claude",
      commandId: "lost",
      prompt: "probe",
      timeoutMs: 5000,
      resume: true,
      session,
    },
    (spec) => ({
      ...architect(spec),
      bin: process.execPath,
      args: [
        "-e",
        "console.log(" +
          JSON.stringify(frames.map((f) => JSON.stringify(f)).join("\n")) +
          ")",
      ],
    }),
  );
  assert.equal(statSync(file + ".work").mode & 0o777, 0o600);
  assert.doesNotMatch(
    readFileSync(file + ".work", "utf8"),
    /hidden|sensitive|private|other|nested|secret|testmarker/,
  );
  unlinkSync(file + ".done");
  dispatcher.observe(run);
  assert.equal(db.run(run.id).status, "uncertain");
  close(db);
  const reopened = new Store();
  try {
    const work = history(reopened, run.subject);
    assert.equal(work.filter((e) => e.kind === "finding").length, 1);
    assert.match(work[0].text, /example.org\/reference API_TOKEN=\*{3}/);
    assert.deepEqual(
      work
        .filter((e) => e.kind === "tool")
        .map((e) => [e.operation, e.outcome]),
      [
        ["one", "started"],
        ["two", "started"],
        ["three", "started"],
        ["one", "failed"],
        ["two", "succeeded"],
      ],
    );
    assert.equal(work.filter((e) => e.kind === "gap").length, 1);
    assert.equal(work.at(-1)?.outcome, "uncertain");
    // The public statement is shown. The records themselves stay private.
    const shown = reopened.snapshot();
    const { at, seq, ...latest } = shown.runs[0].activity!.latest!;
    assert.deepEqual(latest, {
      kind: "progress",
      text: "See https://example.org/reference API_TOKEN=***",
    });
    assert.doesNotMatch(
      JSON.stringify(shown),
      /hidden|sensitive|nested|secret|testmarker/,
    );
    assert.deepEqual(history(reopened, "elsewhere"), []);
    assert(ingest(reopened, run, file + ".work", "claude", 0, true) > 0);
    assert.deepEqual(history(reopened, run.subject), work);
  } finally {
    close(reopened);
  }
});

test("Codex records plans and paired operations only for its bound thread and turn", () => {
  const session = crypto.randomUUID();
  const cli = architect({
    adapter: "codex",
    session,
    resume: false,
    commandId: "c",
    prompt: "probe",
    timeoutMs: 5000,
  });
  const evidence: Observation[] = [];
  cli.bind!(
    () => {},
    (update) => {
      if (update.type === "observation") evidence.push(update.event);
    },
  );
  const feed = (e: object) => cli.read(JSON.stringify(e));
  feed({ id: "init", result: {} });
  feed({ id: "thread", result: { thread: { id: session } } });
  feed({ id: "turn", result: { turn: { id: "turn" } } });
  function item(
    type: string,
    details: object,
    started = false,
    threadId: string = session,
  ) {
    feed({
      method: started ? "item/started" : "item/completed",
      params: {
        threadId,
        turnId: "turn",
        item: { type, id: "tool", ...details },
      },
    });
  }
  item("plan", { text: "initial plan" });
  item("plan", { text: " " });
  item("agentMessage", { text: "A visible finding", phase: "commentary" });
  item("reasoning", { text: "unseen" });
  item("agentMessage", { text: "unseen" }, false, "foreign");
  feed({
    method: "turn/plan/updated",
    params: {
      threadId: session,
      turnId: "turn",
      plan: [null, { step: "Check" }],
    },
  });
  item("commandExecution", { command: "unseen" }, true);
  item("commandExecution", { exitCode: 1, aggregatedOutput: "unseen" });
  item("commandExecution", { id: "ok", exitCode: 0 });
  item("fileChange", {
    id: "change",
    status: "completed",
    changes: [{ path: "a.ts", diff: "unseen" }, null],
  });
  item("webSearch", { id: "web" });
  item("mcpToolCall", { id: "mcp", status: "failed" });
  assert.doesNotMatch(JSON.stringify(evidence), /unseen/);
  assert.deepEqual(
    evidence.slice(0, 3).map((e) => e.text),
    ["initial plan", "A visible finding", "Check"],
  );
  assert.deepEqual(
    evidence.slice(3).map((e) => e.outcome),
    ["started", "failed", "succeeded", "succeeded", "unknown", "failed"],
  );
  assert.equal(evidence[6].text, "fileChange a.ts");
  assert.equal(evidence[4].text, "commandExecution exit 1");
});

test("partial frames, missing evidence and repeated receipts retain scoped positions", () => {
  const db = new Store();
  try {
    const r: Run = {
      id: "r",
      subject: "partial",
      attempt: "a",
      text: "original",
      status: "running",
    };
    db.put("runs", r);
    const path = root + "/partial";
    record(db, r, {
      source: "original",
      origin: "user",
      text: r.text,
      kind: "request",
    });
    const input = { run: r.id, id: "one", subject: r.subject, text: "amend" };
    correction(db, { ...input, status: "sending" });
    correction(db, { ...input, status: "rejected" });
    writeFileSync(
      path,
      '{"source":"a","kind":"finding","text":"first"}\n{"unfinished"',
    );
    const offset = ingest(db, r, path, "author", 0, false);
    assert(offset > 0);
    assert.equal(ingest(db, r, path, "author", offset, false), offset);
    assert.deepEqual(
      history(db, r.subject, 1).map((e) => e.outcome),
      ["rejected", undefined],
    );
    ingest(db, r, path, "author", offset, true);
    writeFileSync(path, '{"untrusted":true}\ninvalid\n');
    ingest(db, r, path, "author", 0, true);
    unlinkSync(path);
    ingest(db, r, path, "author", 123, true);
    assert.equal(
      history(db, r.subject).filter((e) => e.kind === "gap").length,
      3,
    );
    assert.equal(
      excerpt("-----BEGIN PRIVATE KEY-----secret-----END PRIVATE KEY-----"),
      "***",
    );
    assert.equal(
      excerpt("https://user:hunter2@host/\u001b"),
      "https://***@host/",
    );
    assert.equal(excerpt("abc", 2), "ab [excerpt]");
  } finally {
    close(db);
  }
});

test("an excerpt masks a credential before it cuts and keeps the other lines", () => {
  const token = "ghp_" + "aB3dE5fG7h".repeat(3);
  const text = `Built spacemit,bifurcation-gpios.\n\tUse ${token} for /dev/ttyUSB0\n`;
  const shown = text.replace(token, "***");
  assert.equal(excerpt(text), shown);
  assert.equal(excerpt(shown), shown);
  for (let limit = 0; limit < shown.length; limit++)
    assert.equal(excerpt(text, limit), shown.slice(0, limit) + " [excerpt]");
  // A control character inside a label or a credential hides neither.
  assert.equal(excerpt("API_\u0007TOKEN=a\u0008bc now"), "API_TOKEN=*** now");
});

test("failed writes, truncation and vanished observation files expose a gap without losing the receipt", async () => {
  const file = root + "/workers/broken";
  mkdirSync(file + ".work");
  const frames = [
    { type: "command_lifecycle", command_uuid: "submit", state: "started" },
    {
      type: "assistant",
      message: { content: [{ type: "text", text: "A visible result" }] },
    },
    { type: "result", result: "done", user_message_uuids: ["submit"] },
    { type: "command_lifecycle", command_uuid: "submit", state: "completed" },
  ]
    .map((e) => JSON.stringify(e))
    .join("\n");
  await runWorker(
    file,
    {
      commandId: "submit",
      session: crypto.randomUUID(),
      resume: false,
      prompt: "task",
      adapter: "claude",
      timeoutMs: 5000,
    },
    (spec) => ({
      ...architect(spec),
      bin: process.execPath,
      args: [
        "-e",
        "process.stdin.resume(); console.log(" + JSON.stringify(frames) + ")",
      ],
    }),
  );
  const out = JSON.parse(readFileSync(file + ".done", "utf8"));
  assert.equal(out.result, "done");
  assert(out.evidenceBytes > 0);
  assert.equal(
    JSON.parse(readFileSync(file + ".inputs", "utf8")).submit,
    "completed",
  );
  const db = new Store();
  try {
    const r: Run = {
      id: "missing",
      subject: "damage",
      status: "running",
      text: "check",
      attempt: "broken",
    };
    ingest(
      db,
      r,
      file + ".work",
      "claude",
      0,
      true,
      "binding",
      out.evidenceBytes,
    );
    rmSync(file + ".work", { recursive: true });
    ingest(
      db,
      { ...r, attempt: "missing" },
      file + ".work",
      "claude",
      0,
      true,
      "binding",
      out.evidenceBytes,
    );
    writeFileSync(file + ".work", "");
    assert.equal(
      ingest(
        db,
        { ...r, attempt: "truncated" },
        file + ".work",
        "claude",
        49,
        true,
        "binding",
        out.evidenceBytes,
      ),
      49,
    );
    const gaps = history(db, r.subject);
    assert.equal(gaps.length, 3);
    assert(gaps.every((e) => e.kind === "gap" && !e.owner));
  } finally {
    close(db);
  }
});
