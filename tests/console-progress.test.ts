// First, because it selects a private state directory.
import { call, consoleFixture, project } from "./console-fixture.ts";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { LiveTurn } from "../src/contracts/live.ts";
import type { ModelRequest, Thinking } from "../src/contracts/model.ts";
import { infer } from "../src/modules/mainstage/inference.ts";
import { LiveTurns, type Progress } from "../src/modules/mainstage/live.ts";
import { ModelService } from "../src/modules/models/index.ts";

function clocked() {
  let time = 1_000_000;
  const turns = new LiveTurns(() => time);
  return {
    turns,
    wait: (ms: number) => (time += ms),
    get now() {
      return time;
    },
    one: () => turns.list(["a"])[0],
  };
}

test("shown thinking changes at most twice a second, phases at once", () => {
  const f = clocked();
  const turn = f.turns.open("a");
  assert.deepEqual(f.one(), {
    id: "a",
    phase: "received",
    since: f.now,
    at: f.now,
    seq: f.now + 1,
  });
  f.wait(5);
  turn.phase("history");
  assert.equal(f.one().phase, "history");
  assert.equal(f.one().at - f.one().since, 5);
  const think = turn.thinking();
  assert.equal(f.one().phase, "thinking");
  const changes: number[] = [];
  let last: LiveTurn = f.one();
  for (let step = 0; step < 500; step++) {
    f.wait(10);
    if (step % 3 === 0) think({ text: `word${step} ` });
    const next = f.one();
    assert(next.seq >= last.seq && next.at >= last.at);
    if (next.text !== last.text) changes.push(f.now);
    else assert.deepEqual(next, last);
    last = next;
  }
  assert(changes.length >= 9, String(changes.length));
  for (let i = 1; i < changes.length; i++)
    assert(changes[i] - changes[i - 1] >= 500);
});

test("the last words of a request are shown after its phase ended", () => {
  const f = clocked();
  const turn = f.turns.open("a");
  let think = turn.thinking();
  think({ text: "first words " });
  assert.equal(f.one().text, "first words");
  f.wait(100);
  think({ text: "and the end" });
  assert.equal(f.one().text, "first words");
  turn.phase("dispatching");
  // The phase does not wait for the text, and the text not for a new report.
  assert.equal(f.one().phase, "dispatching");
  assert.equal(f.one().text, "first words");
  think({ text: " comes too late" });
  f.wait(399);
  assert.equal(f.one().text, "first words");
  f.wait(1);
  assert.equal(f.one().text, "first words and the end");
  assert.equal(f.one().phase, "dispatching");

  // A short request between two others is not skipped either.
  think = turn.thinking();
  think({ text: "short one" });
  think = turn.thinking();
  assert.equal(f.one().text, "first words and the end");
  think({ text: "third request " });
  f.wait(500);
  assert.equal(f.one().text, "short one");
  f.wait(500);
  assert.equal(f.one().text, "third request");
  // Nobody has to look in between.
  think({ text: "ends" });
  turn.phase("dispatching");
  f.wait(5000);
  assert.equal(f.one().text, "third request ends");
});

test("a report of an earlier request or of an ended turn changes nothing", () => {
  const f = clocked();
  const turn = f.turns.open("a");
  const first = turn.thinking();
  first({ text: "one " });
  const second = turn.thinking();
  second({ text: "two " });
  f.wait(5000);
  assert.equal(f.one().text, "two");
  const before = f.one();
  first({ text: "late " });
  first({ tokens: 99 });
  f.wait(5000);
  assert.deepEqual(f.one(), before);
  turn.phase("dispatching");
  const dispatching = f.one();
  second({ text: "late " });
  f.wait(5000);
  assert.deepEqual(f.one(), dispatching);

  f.turns.end("a");
  second({ text: "late " });
  turn.phase("thinking");
  turn.thinking()({ text: "late " });
  assert.deepEqual(f.turns.list(["a"]), []);
  // The same message ID never brings an old request back.
  f.turns.open("a");
  second({ text: "late " });
  turn.phase("dispatching");
  f.wait(5000);
  assert.equal(f.one().phase, "received");
  assert.equal(f.one().text, undefined);
});

test("two turns keep their own phase, text and end", () => {
  const f = clocked();
  const list = () =>
    Object.fromEntries(f.turns.list(["a", "b"]).map((x) => [x.id, x]));
  const a = f.turns.open("a"),
    b = f.turns.open("b");
  const thinkA = a.thinking(),
    thinkB = b.thinking();
  for (const word of ["red ", "green ", "blue "]) {
    thinkA({ text: word });
    thinkB({ text: word.toUpperCase() });
  }
  assert.equal(list().a.text, "red green blue");
  assert.equal(list().b.text, "RED GREEN BLUE");
  a.phase("dispatching");
  assert.equal(list().b.phase, "thinking");
  f.turns.end("a");
  thinkB({ text: "MORE " });
  f.wait(500);
  assert.deepEqual(Object.keys(list()), ["b"]);
  assert.equal(list().b.text, "RED GREEN BLUE MORE");
  assert.deepEqual(f.turns.list([]), []);
});

test("a count is shown until there is text, and a bad count never", () => {
  const f = clocked();
  const turn = f.turns.open("a");
  const think = turn.thinking();
  for (const tokens of [-1, 1.5, NaN, Infinity, "7" as unknown as number]) {
    think({ tokens });
    assert(!("tokens" in f.one()));
  }
  think({});
  think({ tokens: 50 });
  assert.equal(f.one().tokens, 50);
  think({ tokens: 100 });
  assert.equal(f.one().tokens, 50);
  f.wait(500);
  assert.equal(f.one().tokens, 100);
  assert(!("text" in f.one()));
  think({ text: "words come " });
  f.wait(500);
  assert.equal(f.one().text, "words come");
  assert(!("tokens" in f.one()));
  think({ tokens: 150 });
  f.wait(500);
  assert(!("tokens" in f.one()));
  // The next request replaces it once it reports something itself.
  const next = turn.thinking();
  f.wait(5000);
  assert.equal(f.one().text, "words come");
  next({ tokens: 10 });
  assert.equal(f.one().tokens, 10);
  assert(!("text" in f.one()));
});

// Every place that keeps something: the database with its events, and files.
function kept(f: ReturnType<typeof consoleFixture>) {
  const { db } = f.db;
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .all()
    .map((row) => db.prepare(`SELECT * FROM "${row.name}"`).all());
  const home = process.env.AEOLUS_HOME!;
  const files = readdirSync(home, { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile())
    .map((file) => readFileSync(join(file.parentPath, file.name), "latin1"));
  return JSON.stringify([tables, f.db.snapshot(), f.db.events(0), files]);
}

test("a running turn reports its phases and thinking, and keeps nothing", async (t) => {
  const seen: LiveTurn[] = [];
  const look = () => {
    const turns = f.stage.live();
    assert.equal(turns.length, 1);
    seen.push(turns[0]);
  };
  const late: ((update: Thinking) => void)[] = [];
  const f = consoleFixture(t, async (request, exchangeId) => {
    assert(request.kind === "turn");
    late.push(request.onThinking!);
    look();
    const events = f.db.seq();
    const writes = f.db.db.prepare("SELECT total_changes() n");
    const before = writes.get()!.n;
    const read = t.mock.method(f.db, "snapshot");
    for (let i = 0; i < 200; i++) {
      request.onThinking!({ text: `quokka${i} ` });
      f.stage.live();
    }
    assert.equal(read.mock.callCount(), 0);
    read.mock.restore();
    look();
    assert.equal(f.db.seq(), events);
    assert.equal(writes.get()!.n, before);
    return call("dispatch_to_subject", {
      exchangeId,
      newTopic: { title: "Preview", cwd: project },
    });
  });
  const prepare = f.stage.history.prepare;
  t.mock.method(f.stage.history, "prepare", function (this: any, ...args: any) {
    look();
    return (prepare as any).apply(this, args);
  });
  const action = f.dispatcher.action;
  t.mock.method(f.dispatcher, "action", function (this: any, ...args: any) {
    look();
    return (action as any).apply(this, args);
  });
  const { exchangeId } = f.stage.accept(`Inspect ${project}`);
  look();
  const x = await f.done(exchangeId);
  assert.equal(x.kind, "dispatch", x.answer);
  assert.deepEqual(
    seen.map(({ phase }) => phase),
    ["received", "history", "thinking", "thinking", "dispatching"],
  );
  assert.equal(seen[2].text, undefined);
  assert.match(seen[3].text!, /^quokka/);
  assert(seen.every((turn) => turn.id === exchangeId));
  assert(seen.every((turn) => turn.since === seen[0].since));
  assert.deepEqual(f.stage.live(), []);
  late[0]({ text: "late quokka " });
  assert.deepEqual(f.stage.live(), []);
  assert(!kept(f).includes("quokka"));
  // The next turn does not learn of it, nor does a compaction.
  await f.ask("status");
  await f.ask("And again");
  assert(f.requests.length > 1);
  assert(!JSON.stringify(f.requests).includes("quokka"));
});

test("a corrected proposal thinks again and drops the first request", async (t) => {
  const seen: LiveTurn[] = [];
  let first: ((update: Thinking) => void) | undefined;
  const f = consoleFixture(t, (request, exchangeId) => {
    assert(request.kind === "turn");
    first?.({ text: "late words " });
    first ??= request.onThinking!;
    seen.push(f.stage.live()[0]);
    return call("clarify_target", { exchangeId, field: "subject" });
  });
  const { exchangeId } = f.stage.accept("Review the parser");
  f.stage.save(f.db.get("exchanges", exchangeId), {
    kind: "clarify",
    clarify: "project",
    sources: [exchangeId],
    answer: "Which project directory?",
  });
  await f.done(f.stage.accept("That one", exchangeId).exchangeId);
  assert.equal(f.requests.length, 2);
  for (const turn of seen) {
    assert.equal(turn.phase, "thinking");
    assert.equal(turn.text, undefined);
  }
});

test("loading a skill or a report is a phase between two requests", async () => {
  const steps: string[] = [];
  const replies = [
    call("load_console_skill", { exchangeId: "x", skill: "notes" }),
    call("read_report", { exchangeId: "x", subjectId: "s" }),
    { text: "Done" },
  ];
  const service = new ModelService(
    new Map([
      [
        "openai-compatible",
        async () => ({
          infer: async (
            { model }: { model?: string },
            request: ModelRequest,
          ) => {
            assert(request.kind === "turn" && request.onThinking);
            steps.push("request");
            return { model: model!, output: replies.shift()! };
          },
        }),
      ],
    ]),
  );
  const progress: Progress = {
    phase: (phase) => steps.push(phase),
    thinking: () => {
      steps.push("thinking");
      return () => {};
    },
  };
  const settings = {
    provider: "openai-compatible",
    model: "fixture",
    contextWindow: 100_000,
    maxTokens: 1000,
  } as Parameters<typeof infer>[1];
  const answer = await infer(
    service,
    settings,
    "text",
    "x",
    "",
    false,
    {
      text: "",
      catalog: [{ name: "notes", description: "Notes" }],
      load: () => {
        steps.push("skill");
        return "Notes";
      },
    } as any,
    undefined,
    false,
    () => {
      steps.push("report");
      return { text: "A report", page: 1, more: false };
    },
    progress,
  );
  assert.deepEqual(answer, { name: "direct", text: "Done" });
  assert.deepEqual(steps, [
    "thinking",
    "request",
    "reading",
    "skill",
    "thinking",
    "request",
    "reading",
    "report",
    "thinking",
    "request",
  ]);
});

test("a turn leaves the list with its answer, failure, stop and removal", async (t) => {
  const gates: PromiseWithResolvers<void>[] = [];
  const f = consoleFixture(t, async (request) => {
    assert(request.kind === "turn");
    request.onThinking!({ text: "some words " });
    const gate = Promise.withResolvers<void>();
    gates.push(gate);
    await gate.promise;
    return { text: "Answer" };
  });
  const start = async (text: string) => {
    const { exchangeId } = f.stage.accept(text);
    const count = gates.length;
    f.stage.tick();
    while (gates.length === count) await new Promise((r) => setImmediate(r));
    return exchangeId;
  };
  const ids = () => f.stage.live().map((turn) => turn.id);
  const a = await start("one"),
    b = await start("two");
  assert.deepEqual(ids(), [a, b]);
  gates[0].resolve();
  assert.equal((await f.done(a)).kind, "direct");
  // It is gone from memory as well, whether or not anybody looks.
  assert.equal(f.stage["turns"]["turns"].size, 1);
  assert.deepEqual(ids(), [b]);
  gates[1].reject(Error("Unavailable"));
  assert.equal((await f.done(b)).kind, "failed");
  assert.deepEqual(ids(), []);

  // Removed while it runs. Its request still ends later.
  const c = await start("three");
  assert.deepEqual(ids(), [c]);
  f.db.db.prepare("DELETE FROM exchanges WHERE id=?").run(c);
  assert.deepEqual(ids(), []);

  // A message that was never stored has no turn.
  assert.throws(() =>
    f.db.tx(() => {
      f.stage.accept("four");
      throw Error("Rolled back");
    }),
  );
  assert.deepEqual(ids(), []);

  const e = await start("five");
  assert.deepEqual(ids(), [e]);
  f.stage.stop();
  assert.deepEqual(ids(), []);
  (f.requests.at(-1) as any).onThinking({ text: "late " });
  assert.deepEqual(ids(), []);
});
