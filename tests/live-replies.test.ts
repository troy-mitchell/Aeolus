import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import type { Outcome, Update } from "../src/contracts/architect.ts";
import { runWorker } from "../src/control/worker.ts";

// Use the worker's real input socket. Each line echoed by the child is a
// barrier: a proposal written in the callback precedes the next update.
async function turn(
  t: TestContext,
  scenario: (events: {
    emit: (event: Update) => void;
    stage: (batch?: boolean) => void;
    decline: () => void;
    reply: (outcome: Outcome, ids?: string[]) => void;
    second: string;
  }) => void,
  interrupt = false,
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
          const socket = connect(base + ".sock", () =>
            socket.end(
              JSON.stringify({
                commandId: second,
                prompt: "revised",
                mode: interrupt ? "interrupt" : "step",
              }) + "\n",
            ),
          );
        } else {
          scenario({
            emit,
            stage,
            second,
            decline: () => writeFileSync(file + ".declined", ""),
            reply: (outcome, ids = [second]) =>
              emit({ type: "reply", commandIds: ids, outcome }),
          });
        }
        return undefined;
      },
    }),
  );
  assert.deepEqual(frames, [first, second]);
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
