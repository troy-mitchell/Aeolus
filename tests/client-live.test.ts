import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inChinese } from "./client-language.ts";
// @ts-expect-error Shared modules run directly without a compilation step.
import { liveTurns, offersLive, roll, work } from "../client/live.js";

// The terminal reads the same cases.
const cases = JSON.parse(
  readFileSync("tests/fixtures/console-work.json", "utf8"),
);
const at = 1_790_000_000_000;
const turn = (id: string, seq: number, change: object = {}) => ({
  id,
  seq,
  phase: "thinking",
  since: at,
  at,
  ...change,
});
const settle = () => new Promise((done) => setImmediate(done));

/** A daemon that answers when the test says so, and a clock that it moves. */
function reader(...pending: string[]) {
  const asked: { answer(turns: unknown): void; fail(): void }[] = [];
  let clock = at;
  let timer: { run(): void; due: number } | undefined;
  const turns = liveTurns({
    read: () =>
      new Promise((resolve, reject) =>
        asked.push({
          answer: (turns) => resolve({ turns }),
          fail: () => reject(Error("unavailable")),
        }),
      ),
    timers: {
      setTimeout: (run: () => void, ms: number) =>
        (timer = { run, due: clock + ms }),
      clearTimeout: (id: unknown) => {
        if (timer === id) timer = undefined;
      },
    },
    now: () => clock,
  });
  const deleted: { id: string; at: number }[] = [];
  const keep = (...ids: string[]) =>
    turns.keep({
      deleted: [...deleted],
      exchanges: [
        ...ids.map((id, i) => ({ id, status: i ? "queued" : "running" })),
        { id: "over", status: "done" },
      ],
    });
  keep(...pending);
  return {
    turns,
    keep,
    deleted,
    asked,
    /** Let the time pass and say how many requests have begun. */
    async wait(ms: number) {
      const before = asked.length;
      const end = clock + ms;
      while (timer && timer.due <= end) {
        clock = Math.max(clock, timer.due);
        const { run } = timer;
        timer = undefined;
        run();
        await settle();
      }
      clock = end;
      return asked.length - before;
    },
    async answer(...list: unknown[]) {
      asked.at(-1)!.answer(list);
      await settle();
    },
    async fail() {
      asked.at(-1)!.fail();
      await settle();
    },
  };
}

test("a block says what the console does, for how long and what it thinks", () => {
  assert.ok(cases.work.length >= 20);
  for (const { name, status, at, turn, shows } of cases.work) {
    const { head, waits, text, count } = work({ status, at }, turn);
    assert.deepEqual(
      {
        label: head.label,
        word: head.word,
        waits,
        text,
        ...(count && { count }),
        ...(head.clock && { since: head.clock.since }),
      },
      shows,
      name,
    );
    assert.equal(head.agent, "Console", name);
    assert.equal(head.mark, "running", name);
  }
});

test("a message on its way stands still and says how far it is", () => {
  // Whatever a turn of another message says.
  const turn = {
    id: "x",
    phase: "thinking",
    text: "Hm",
    since: 1,
    at: 1,
    seq: 1,
  };
  const own = work({ status: "sending", at: 1 }, turn);
  assert.deepEqual(own, {
    head: {
      mark: "running",
      agent: "Console",
      word: "Sending…",
      label: "Console · Sending…",
      clock: undefined,
    },
    waits: true,
    said: "Sending…",
    text: "",
    count: undefined,
  });
  const behind = work({ status: "behind", agent: "Claude" });
  assert.equal(behind.head.label, "Claude · Waiting for the message above");
  assert.equal(behind.waits, true);
  assert.equal(work({ status: "queued" }).said, "Console is working");
});

test("each step has its Chinese words", () => {
  const word = (phase: string, tokens?: number) =>
    inChinese(() => {
      const shown = work(
        { status: "running" },
        turn("x", 1, { phase, tokens }),
      );
      return shown.count ?? shown.head.word;
    });
  assert.deepEqual(
    ["received", "history", "thinking", "reading", "dispatching", "other"].map(
      (phase) => word(phase),
    ),
    ["已收到", "整理历史", "思考中", "读取资料", "派发中", "处理中"],
  );
  assert.equal(word("thinking", 1234), "已思考约 1,200 个令牌");
});

test("the end of a text continues what is shown and never grows without a limit", () => {
  assert.ok(cases.roll.length >= 7);
  for (const { name, before, next, shows } of cases.roll)
    assert.equal(roll(before, next), shows, name);
  const words = Array.from({ length: 3000 }, (_, i) => "word" + i).join(" ");
  let shown = "";
  for (let end = 100; end < words.length; end += 150) {
    shown = roll(shown, words.slice(Math.max(0, end - 400), end));
    assert.ok(shown.length <= 4000, String(shown.length));
    assert.ok(shown.length >= Math.min(end, 1900));
    assert.ok(words.slice(0, end).endsWith(shown));
    assert.match(shown, /^word/);
  }
});

test("a text is plain, whatever the daemon sends", async () => {
  assert.ok(cases.plain.length >= 4);
  const live = reader("x");
  live.turns.watch(true);
  for (const [i, { name, text, shows }] of cases.plain.entries()) {
    await live.wait(500);
    await live.answer(turn("x", i + 1, { text }));
    assert.equal(live.turns.get("x").text, shows, name);
  }
  await live.wait(500);
  await live.answer(turn("x", 9, { text: { toString: 1 } }));
  assert.equal(live.turns.get("x").text, "");
});

test("nothing is asked before a block is on the screen, nor after the last one", async () => {
  const live = reader("x");
  assert.equal(await live.wait(60_000), 0);
  live.turns.watch(true);
  assert.equal(await live.wait(0), 1);
  // A slow answer delays the next request. There is never a second one.
  assert.equal(await live.wait(60_000), 0);
  live.turns.watch(false);
  live.turns.watch(true);
  assert.equal(await live.wait(60_000), 0);
  await live.answer(turn("x", 1));
  assert.equal(await live.wait(499), 0);
  assert.equal(await live.wait(1), 1);
  await live.answer();
  live.turns.watch(false);
  assert.equal(await live.wait(60_000), 0);
  // Scrolling the block in and out does not ask more often.
  live.turns.watch(true);
  await live.wait(0);
  await live.answer();
  const before = live.asked.length;
  for (let i = 0; i < 40; i++) {
    live.turns.watch(false);
    live.turns.watch(true);
    await live.wait(10);
  }
  assert.equal(live.asked.length, before);
  // An answer that arrives after the end does not begin another request.
  await live.wait(100);
  assert.equal(live.asked.length, before + 1);
  live.turns.watch(false);
  await live.answer(turn("x", 2));
  assert.equal(await live.wait(60_000), 0);
});

test("failures are silent and are asked again less and less often", async () => {
  const live = reader("x");
  live.turns.watch(true);
  await live.wait(0);
  await live.answer(turn("x", 1, { text: "Look." }));
  await live.wait(500);
  for (const pause of [1000, 2000, 4000, 5000, 5000]) {
    await live.fail();
    assert.equal(await live.wait(pause - 1), 0, String(pause));
    assert.equal(await live.wait(1), 1, String(pause));
    assert.equal(live.turns.get("x").text, "Look.");
  }
  await live.answer();
  assert.equal(await live.wait(500), 1);
});

test("a late record, a record of another message and one without an order are left out", async () => {
  const live = reader("x", "y");
  let told = 0;
  const off = live.turns.subscribe(() => told++);
  live.turns.watch(true);
  const next = async (...turns: unknown[]) => {
    await live.wait(500);
    await live.answer(...turns);
    return told;
  };
  const text = (id: string) => live.turns.get(id)?.text;
  assert.equal(await next(turn("x", 5, { text: "a" }), turn("y", 6)), 1);
  const same = live.turns.get("y");
  // Nothing has changed, so nothing is drawn.
  assert.equal(await next(turn("x", 5, { text: "a" }), turn("y", 6)), 1);
  assert.equal(await next(turn("x", 4, { text: "late" })), 1);
  assert.equal(await next(turn("z", 7, { text: "other" })), 1);
  assert.equal(await next({ ...turn("x", 8), seq: "9" }), 1);
  assert.equal(await next(null, 3, {}), 1);
  assert.equal(text("x"), "a");
  assert.equal(live.turns.get("z"), undefined);
  assert.equal(await next(turn("x", 9, { text: "b" })), 2);
  assert.equal(text("x"), "b");
  assert.equal(live.turns.get("y"), same);
  // The answer to x is in the snapshot. A request that was under way knows it.
  await live.wait(500);
  live.keep("y");
  await live.answer(turn("x", 10, { text: "c" }), turn("y", 11));
  assert.equal(live.turns.get("x"), undefined);
  assert.equal(live.turns.get("y").seq, 11);
  off();
  await next(turn("y", 12));
  assert.equal(told, 3);
});

test("a deletion ends what a running turn thinks", async () => {
  const live = reader("x", "y");
  let told = 0;
  live.turns.subscribe(() => told++);
  const text = () => ["x", "y"].map((id) => live.turns.get(id)?.text);
  const both = [turn("x", 5, { text: "quoted" }), turn("y", 6, { text: "b" })];
  live.turns.watch(true);
  live.deleted.push({ id: "earlier", at });
  for (const id of ["one", "two"]) {
    await live.wait(500);
    await live.answer(...both);
    await live.wait(500);
    // The turns still wait, but the daemon says no more of them.
    live.deleted.push({ id, at });
    const before = told;
    live.keep("x", "y");
    assert.deepEqual(text(), [undefined, undefined]);
    assert.equal(told, before + 1);
    // An answer from before the deletion brings nothing back.
    await live.answer(...both);
    assert.deepEqual(text(), [undefined, undefined]);
    assert.equal(await live.wait(500), 1);
    await live.answer(both[1]);
    // The same list says nothing new.
    live.keep("x", "y");
    assert.deepEqual(text(), [undefined, "b"]);
    assert.equal(told, before + 2);
  }
});

test("only a daemon that offers its turns is asked", () => {
  assert.equal(offersLive({}), false);
  assert.equal(offersLive({ features: { send: ["queue"] } }), false);
  assert.equal(offersLive({ features: { live: [] } }), false);
  assert.equal(offersLive({ features: { live: ["turns"] } }), true);
});
