import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import type { Outcome, Update } from "../src/contracts/architect.ts";
import { runWorker } from "../src/control/worker.ts";

// Use the worker's real input socket. Each line echoed by the child is a
// barrier: a proposal written in the callback precedes the next update.
// A late scenario starts after the first reply. It sends the second input
// itself and continues when the client reads it, or ends the client.
async function turn(
  t: TestContext,
  scenario: (events: {
    emit: (event: Update) => void;
    stage: (batch?: boolean) => void;
    decline: () => void;
    reply: (outcome: Outcome, ids?: string[]) => void;
    second: string;
    send: (then: () => void) => void;
    end: () => void;
    interim: () => any;
    closed: () => boolean;
  }) => void,
  interrupt = false,
  late = false,
) {
  const dir = mkdtempSync("/tmp/ae-live-reply-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base = dir + "/worker",
    file = base + ".delegate";
  const first = crypto.randomUUID(),
    second = crypto.randomUUID();
  const job = { category: "code", task: "Review the changes" };
  const stage = (batch = false) =>
    writeFileSync(
      file,
      JSON.stringify(
        batch ? { batch: { jobs: [{ ...job, name: "review" }] } } : job,
      ),
      { flag: "wx" },
    );
  let emit: (event: Update) => void;
  let send: (frame: string) => void;
  const frames: string[] = [];
  let then: (() => void) | undefined;
  let sending = !late;
  const input = () => {
    const socket = connect(base + ".sock", () =>
      socket.end(
        JSON.stringify({
          commandId: second,
          prompt: "revised",
          mode: interrupt ? "interrupt" : "step",
        }) + "\n",
      ),
    );
  };
  const events = () => ({
    emit,
    stage,
    second,
    decline: () => writeFileSync(file + ".declined", ""),
    reply: (outcome: Outcome, ids: string[] = [second]) =>
      emit({ type: "reply", commandIds: ids, outcome }),
    send: (next: () => void) => {
      then = next;
      sending = true;
      input();
    },
    end: () => send("end\n"),
    interim: () => JSON.parse(readFileSync(base + ".interim", "utf8")),
    closed: () => existsSync(base + ".closed"),
  });
  await runWorker(
    base,
    {
      commandId: first,
      adapter: "fixture",
      session: crypto.randomUUID(),
      resume: false,
      prompt: "start",
      timeoutMs: 5000,
      tool: { file, jobId: "job", categories: ["code"], batch: {} },
    },
    () => ({
      bin: process.execPath,
      args: [
        "-e",
        `
      let count = 0;
      require("node:readline").createInterface({ input: process.stdin }).on("line", id => {
        if (id === "end") return process.stdin.unref();
        console.log(id);
        if (++count === 2) process.stdin.unref();
      });
    `,
      ],
      cancel: "SIGTERM",
      live: true,
      bind(write, notify) {
        send = write;
        emit = notify;
      },
      interrupt: (id) => send(id + "\n"),
      input: (id) => id + "\n",
      read(id) {
        frames.push(id);
        if (id === first) {
          emit({ type: "background", active: true });
          emit({ type: "receipt", id, state: "completed" });
          emit({
            type: "reply",
            commandIds: [id],
            outcome: { result: "First" },
          });
          if (late) scenario(events());
          else input();
        } else if (late) then?.();
        else scenario(events());
        return undefined;
      },
    }),
  );
  assert.deepEqual(frames, sending ? [first, second] : [first]);
  const done: Outcome = JSON.parse(readFileSync(base + ".done", "utf8"));
  assert.equal(done.replies?.[0].text, "First");
  assert.deepEqual(done.replies?.[0].commandIds, [first]);
  return done;
}

for (const batch of [true, false]) {
  test(
    "an acknowledged correction precedes a staged " + (batch ? "batch" : "job"),
    async (t) => {
      const done = await turn(
        t,
        ({ emit, stage, decline, reply, second }) => {
          emit({ type: "receipt", id: second, state: "started" });
          decline();
          stage(batch);
          reply({ result: "Proposed" });
          emit({ type: "receipt", id: second, state: "completed" });
          emit({ type: "background", active: false });
          reply({ result: "Background finished", usage: { output: 9 } }, []);
        },
        batch,
      );
      assert.equal(done.error, undefined);
      assert.equal(done.unconfirmed, undefined);
      assert.equal(done.delegate?.jobId, "job");
      assert.equal(!!done.delegate?.batch, batch);
      assert.deepEqual(done.usage, { output: 9 });
      assert.equal(done.result, "");
      assert.equal(done.replies?.length, 1);
    },
  );
}

test("an ordinary reply before a new assignment does not veto it", async (t) => {
  const done = await turn(t, ({ emit, stage, reply, second }) => {
    emit({ type: "receipt", id: second, state: "started" });
    emit({ type: "background", active: false });
    stage();
    emit({ type: "receipt", id: second, state: "completed" });
    reply({ result: "Proposed" });
  });
  assert.equal(done.delegate?.task, "Review the changes");
  assert.equal(done.error, undefined);
});

for (const race of [
  "late input",
  "no receipt",
  "wrong reply",
  "question",
  "failure",
  "late decision",
  "unknown background",
]) {
  test("no delegation following " + race, async (t) => {
    const done = await turn(t, ({ emit, stage, reply, second }) => {
      if (race === "late input") stage();
      emit({ type: "receipt", id: second, state: "started" });
      if (race !== "late input") stage();
      if (race !== "no receipt")
        emit({ type: "receipt", id: second, state: "completed" });
      emit({
        type: "background",
        active: race === "unknown background" ? "unknown" : false,
      });
      reply(
        race === "question"
          ? { result: "Ready?", question: "Ready?" }
          : race === "failure"
            ? { result: "", error: "Failed" }
            : { result: "Proposed" },
        race === "wrong reply" ? [] : [second],
      );
      if (race === "late decision")
        reply({ result: "Wait?", question: "Wait?" }, []);
    });
    assert(!done.delegate);
    assert(done.error);
    if (race !== "failure") assert(done.unconfirmed);
  });
}

test("a background return cannot replace a question for the correction", async (t) => {
  const done = await turn(t, ({ emit, reply, second }) => {
    emit({ type: "receipt", id: second, state: "completed" });
    reply({
      result: "Choose",
      question: "Choose",
      form: { choices: ["A", "B"], custom: true },
    });
    emit({ type: "background", active: false });
    reply({ result: "Background finished" }, []);
  });
  assert.equal(done.question, "Choose");
  assert.deepEqual(done.form?.choices, ["A", "B"]);
  assert.equal(done.replies?.at(-1)?.text, "Background finished");
  assert.equal(done.error, undefined);
});

test("a terminal input error after a plain reply stays a failure", async (t) => {
  const done = await turn(t, ({ emit, reply, second }) => {
    emit({ type: "receipt", id: second, state: "completed" });
    emit({ type: "background", active: false });
    reply({ result: "", error: "Client failed" });
  });
  assert.equal(done.error, "Client failed");
  assert.equal(done.unconfirmed, undefined);
});

// A question asked while native work continues. The user's input reaches
// the client after the question unless the scenario says otherwise.
const ask = (question: string, questionContext?: string): Outcome => ({
  result: question,
  question,
  questionContext,
  form: { choices: ["A", "B"], custom: true },
});
const shown = (question: string, context?: string) =>
  [context, question, "1. A\n2. B"].filter(Boolean).join("\n\n");
const texts = (done: Outcome) => done.replies?.map((reply) => reply.text);

test("an updated question after a background return replaces the open one", async (t) => {
  const done = await turn(
    t,
    ({ emit, reply, end, interim, closed }) => {
      reply(ask("Ready?", "Checked one item."), []);
      assert.equal(
        interim().question.text,
        shown("Ready?", "Checked one item."),
      );
      assert.equal(interim().question.prompt, "Ready?");
      // The main fields keep the latest plain reply.
      assert.equal(interim().text, "First");
      reply(ask("Still ready?"), []);
      assert(!closed());
      emit({ type: "background", active: false });
      reply({ result: "Check returned" }, []);
      assert.equal(interim().text, "Check returned");
      assert.equal(interim().question.text, shown("Still ready?"));
      assert.equal(interim().question.id, interim().attempt + ":2");
      end();
    },
    false,
    true,
  );
  assert.equal(done.issue, undefined);
  assert.equal(done.error, undefined);
  assert.equal(done.question, "Still ready?");
  assert.deepEqual(done.form?.choices, ["A", "B"]);
  assert.equal(done.result, "Still ready?");
  assert.deepEqual(texts(done), [
    "First",
    shown("Ready?", "Checked one item."),
    shown("Still ready?"),
    "Check returned",
  ]);
  assert.equal(done.questionIndex, 2);
});

for (const returned of [false, true])
  test(
    "an answer after the question settles it, background returned first = " +
      returned,
    async (t) => {
      const done = await turn(
        t,
        ({ emit, reply, send, second, interim, closed }) => {
          reply(ask("Ready?"), []);
          if (returned) emit({ type: "background", active: false });
          send(() => {
            assert(!closed());
            emit({ type: "receipt", id: second, state: "completed" });
            reply({ result: "Thanks" });
            if (returned) return;
            assert(!closed());
            assert.equal(interim().text, "Thanks");
            assert.equal(interim().question, undefined);
            emit({ type: "background", active: false });
            reply({ result: "Check returned" }, []);
          });
        },
        false,
        true,
      );
      assert.equal(done.issue, undefined);
      assert.equal(done.error, undefined);
      assert.equal(done.question, undefined);
      assert.equal(done.questionIndex, undefined);
      assert.equal(done.result, returned ? "Thanks" : "Check returned");
      assert.deepEqual(texts(done), [
        "First",
        shown("Ready?"),
        ...(returned ? [] : ["Thanks"]),
      ]);
    },
  );

test("an answer after the question can lead to a new question", async (t) => {
  const done = await turn(
    t,
    ({ emit, reply, send, second, closed }) => {
      reply(ask("Ready?"), []);
      send(() => {
        emit({ type: "receipt", id: second, state: "completed" });
        reply(ask("Which part?"));
        assert(!closed());
        emit({ type: "background", active: false });
        reply({ result: "Check returned" }, []);
      });
    },
    false,
    true,
  );
  assert.equal(done.issue, undefined);
  assert.equal(done.error, undefined);
  assert.equal(done.question, "Which part?");
  assert.deepEqual(done.form?.choices, ["A", "B"]);
  assert.deepEqual(texts(done), [
    "First",
    shown("Ready?"),
    shown("Which part?"),
    "Check returned",
  ]);
  assert.equal(done.questionIndex, 2);
  assert.deepEqual(done.replies?.[2].commandIds, done.commandIds);
});

test("a reply to input sent before the question does not answer it", async (t) => {
  let input = "";
  const done = await turn(t, ({ emit, reply, second, interim, closed }) => {
    input = second;
    emit({ type: "receipt", id: second, state: "started" });
    reply(ask("Ready?"), []);
    emit({ type: "receipt", id: second, state: "completed" });
    reply({ result: "Noted" });
    assert(!closed());
    // The file has one slot: the reply and the open question share it.
    assert.equal(interim().text, "Noted");
    assert.deepEqual(interim().commandIds, [second]);
    assert.equal(interim().question.text, shown("Ready?"));
    assert.deepEqual(interim().question.commandIds, []);
    emit({ type: "background", active: false });
  });
  assert.equal(done.issue, undefined);
  assert.equal(done.error, undefined);
  assert.equal(done.question, "Ready?");
  assert.equal(done.result, "Ready?");
  assert.deepEqual(texts(done), ["First", shown("Ready?"), "Noted"]);
  assert.equal(done.questionIndex, 1);
  assert.deepEqual(done.replies?.[2].commandIds, [input]);
});

test("a plain background return keeps the open question", async (t) => {
  const done = await turn(
    t,
    ({ emit, reply, end, closed }) => {
      reply(ask("Ready?"), []);
      reply({ result: "Check returned" }, []);
      assert(!closed());
      emit({ type: "background", active: false });
      end();
    },
    false,
    true,
  );
  assert.equal(done.issue, undefined);
  assert.equal(done.error, undefined);
  assert.equal(done.question, "Ready?");
  assert.deepEqual(done.form?.choices, ["A", "B"]);
  assert.deepEqual(texts(done), ["First", shown("Ready?"), "Check returned"]);
  assert.equal(done.questionIndex, 1);
});

for (const order of ["question first", "assignment first", "answered"])
  test("a question and an assignment never delegate: " + order, async (t) => {
    const done = await turn(
      t,
      ({ emit, stage, reply, send, second }) => {
        if (order === "assignment first") stage();
        reply(ask("Ready?"), []);
        send(() => {
          emit({ type: "receipt", id: second, state: "started" });
          if (order === "question first") stage();
          emit({ type: "receipt", id: second, state: "completed" });
          if (order === "answered") {
            reply({ result: "Starting" });
            emit({ type: "background", active: false });
            stage();
          } else emit({ type: "background", active: false });
          reply({ result: "Proposed" });
        });
      },
      false,
      true,
    );
    assert(!done.delegate);
    assert(done.error);
    assert.equal(done.issue, "conflicting_reply");
  });

for (const after of ["error", "unknown background"])
  test("a question followed by " + after + " is never a success", async (t) => {
    const done = await turn(
      t,
      ({ emit, reply, end }) => {
        reply(ask("Ready?"), []);
        if (after === "error") {
          reply({ result: "", error: "Failed" }, []);
          emit({ type: "background", active: false });
          end();
        } else emit({ type: "background", active: "unknown" });
      },
      false,
      true,
    );
    assert(done.error);
    assert.equal(done.question, undefined);
    if (after !== "error") assert(done.unconfirmed);
    // The question stays in the conversation.
    assert(texts(done)?.includes(shown("Ready?")));
  });

test("a long review goes ahead of its question, so nothing is lost", async (t) => {
  const review = "x".repeat(33000);
  const done = await turn(
    t,
    ({ emit, reply, end, interim }) => {
      reply(ask("Ready?", review), []);
      assert.equal(interim().question.text, shown("Ready?"));
      assert.equal(interim().question.id, interim().attempt + ":2");
      assert.equal(interim().id, interim().attempt + ":1");
      assert.equal(interim().truncated, true);
      reply({ result: "Check returned" }, []);
      emit({ type: "background", active: false });
      end();
    },
    false,
    true,
  );
  assert.equal(done.error, undefined);
  assert.equal(done.question, "Ready?");
  assert.equal(done.questionContext, undefined);
  assert.deepEqual(texts(done), [
    "First",
    review,
    shown("Ready?"),
    "Check returned",
  ]);
  assert.equal(done.questionIndex, 2);
});
