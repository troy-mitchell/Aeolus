// What the browser's listener says about commands whose answer a client has
// not seen. The state and the receipts of one answer have to fit together.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { freeAddress } from "./client-fixture.ts";
import { setup } from "./fixture.ts";
import { router } from "./router-fixture.ts";
// @ts-expect-error Shared, uncompiled client module.
import { merge } from "../client/snapshot.js";

type Receipts = Record<string, any>;

async function start(t: TestContext) {
  const listen = await freeAddress(),
    fast = await router();
  t.after(fast.close);
  const f = await setup({
    models: fast.models,
    web: { enabled: true, listen },
  });
  t.after(f.close);
  const token = readFileSync(f.dir + "/state/web.token", "utf8").trim();
  const origin = "http://" + listen,
    signed = { authorization: "Bearer " + token };
  const read = (requests?: string, since = "", headers = {}) =>
    fetch(origin + "/v1/snapshot" + (since && "?since=" + since), {
      headers: {
        ...signed,
        ...(requests !== undefined && { "x-aeolus-requests": requests }),
        ...headers,
      },
    });
  return {
    ...f,
    origin,
    read,
    async ask(requests?: string, since?: string, headers?: object) {
      const res = await read(requests, since, headers);
      assert.equal(res.status, 200);
      return (await res.json()) as any;
    },
    // Resolves with the daemon's answer, which a test may leave unread.
    post: (path: string, body: object) =>
      fetch(origin + "/v1/" + path, {
        method: "POST",
        headers: { ...signed, origin, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
  };
}
const own = (state: any, text: string) =>
  state.entries.filter((e: any) => e.role === "You" && e.text === text);

test(
  "a snapshot names what became of a command, also before its own answer is read",
  { timeout: 40000 },
  async (t) => {
    const f = await start(t);
    const before = await f.ask();
    assert(!("receipts" in before), "nobody asked");
    // Fill the shared bodies of this revision for both kinds of readers.
    const plain = await (await f.read()).text();
    const refs = { "x-aeolus-text-refs": "1" };
    const compact = await (await f.read(undefined, "", refs)).text();
    assert.deepEqual((await f.ask("quick-1")).receipts, {});

    const answer = f.post("mainstage/send", {
      requestId: "quick-1",
      text: "Local reply one",
    });
    const local = await f.until((s) => own(s, "Local reply one").length === 1);
    const full = await f.ask("quick-1");
    const { exchangeId } = full.receipts["quick-1"];
    assert.equal(own(full.state, "Local reply one")[0].run, exchangeId);
    assert.equal(own(local, "Local reply one")[0].run, exchangeId);
    const delta = await f.ask("quick-1", before.revision);
    assert.equal(delta.base, before.revision);
    assert.deepEqual(delta.receipts, { "quick-1": { exchangeId } });
    assert.equal(
      own(merge(before, delta).state, "Local reply one")[0].run,
      exchangeId,
    );
    assert.deepEqual(await (await answer).json(), { exchangeId });

    // The conversation rests. The same revision is read in every form, by
    // readers that ask and by an older client that does not.
    await f.until((s) => s.exchanges.every((x: any) => x.status === "done"));
    const { revision } = await f.ask();
    const shared = await (await f.read()).text();
    assert.equal(JSON.parse(shared).revision, revision);
    assert.notEqual(shared, plain);
    const same = await f.ask("quick-1", revision);
    assert.equal(same.revision, revision);
    assert(Object.values(same.patch).every((p: any) => !p.edits.length));
    assert.deepEqual(same.receipts, { "quick-1": { exchangeId } });
    for (const headers of [
      {},
      refs,
      { "accept-encoding": "identity" },
      { ...refs, "accept-encoding": "gzip" },
    ]) {
      const { receipts, ...rest } = await f.ask("quick-1", "", headers);
      assert.deepEqual(receipts, { "quick-1": { exchangeId } });
      assert.deepEqual(rest, await f.ask(undefined, "", headers));
      const kept = await (await f.read(undefined, "", headers)).text();
      assert(!kept.includes("receipts"), "another reader got them");
    }
    assert.equal(await (await f.read()).text(), shared);
    assert.notEqual(compact, shared);

    await f.restart();
    const again = await f.ask("quick-1", revision);
    assert.equal(again.base, undefined, "a restart starts new revisions");
    assert.deepEqual(again.receipts, { "quick-1": { exchangeId } });
    assert.equal(own(again.state, "Local reply one").length, 1);
  },
);

test(
  "an unknown or malformed request ID is no error and says nothing",
  { timeout: 30000 },
  async (t) => {
    const f = await start(t);
    for (const requestId of ["known", "x".repeat(65)])
      assert.equal(
        (
          await f.post("mainstage/send", {
            requestId,
            text: "Local reply " + requestId,
          })
        ).status,
        202,
      );
    const exists = async (requests: string) =>
      Object.keys((await f.ask(requests)).receipts ?? { none: 1 });
    assert.deepEqual(await exists("known"), ["known"]);
    assert.deepEqual(await exists("unknown"), []);
    // Nothing that could be an ID is the same as no header.
    for (const invalid of [
      "",
      ",,",
      "x".repeat(65),
      "ms:known",
      "known known",
      "kno'wn",
      '{"known":1}',
      "%",
    ])
      assert.deepEqual(await exists(invalid), ["none"], invalid);
    assert.deepEqual(await exists("ms:known, known ,\t%,unknown"), ["known"]);
    const many = Array.from({ length: 31 }, (_, i) => "other-" + i);
    assert.deepEqual(await exists([...many, "known"].join()), ["known"]);
    assert.deepEqual(await exists([...many, "last", "known"].join()), []);
    // The sign-in comes first, and nobody else's receipt is on the way.
    const refused = await fetch(f.origin + "/v1/snapshot", {
      headers: { "x-aeolus-requests": "known" },
    });
    assert.equal(refused.status, 401);
    assert.equal(await refused.text(), "");
  },
);

test(
  "a receipt never comes with a state that lacks its message",
  { timeout: 60000 },
  async (t) => {
    const f = await start(t);
    const { subjectId, runId } = await f.follow("ready");
    await f.until((s) => s.runs[0]?.status === "completed");
    const asking = await f.follow("ask");
    const question = (
      await f.until((s) => s.inbox.some((i: any) => i.questionId))
    ).inbox.find((i: any) => i.questionId);
    const path = "subjects/" + subjectId + "/send";

    // A reader follows every change while the commands arrive.
    const sent: string[] = [],
      found = new Map<string, any>();
    let done = false,
      snapshot: any;
    const reader = (async () => {
      while (!done) {
        const wire = await f.ask(sent.join(), snapshot?.revision);
        const { receipts = {} as Receipts } = wire;
        snapshot = merge(snapshot, wire);
        for (const [id, receipt] of Object.entries<any>(receipts)) {
          const mine = snapshot.state.entries.filter(
            (e: any) => e.role === "You" && e.text === "hold " + id,
          );
          assert.equal(mine.length, 1, id + " has no message");
          const [entry] = mine;
          assert(
            entry.run === receipt.exchangeId ||
              entry.inputId === (receipt.inputId ?? "none") ||
              entry.answerTo === question.id ||
              entry.run === receipt.runId,
            id + " names another message",
          );
          found.set(id, receipt);
        }
      }
    })();
    const send = async (id: string, path: string, body: object = {}) => {
      sent.push(id);
      const res = await f.post(path, {
        requestId: id,
        text: "hold " + id,
        ...body,
      });
      assert.equal(res.status, 202, id);
      return (await res.json()) as any;
    };
    /** Until the reader has the receipts, or at once with what it found wrong. */
    const seen = async (count: number) => {
      while (found.size < count) await Promise.race([reader, wait(20)]);
    };
    const expected = new Map<string, any>();
    const all = async (id: string, path: string, body?: object) =>
      void expected.set(id, await send(id, path, body));
    // The reader has a state by then, so the others reach it as changes.
    await all("idle", path);
    await seen(1);
    const run = (
      await f.until((s) =>
        s.runs.some(
          (r: any) =>
            r.subject === subjectId && r.attempt && r.status === "running",
        ),
      )
    ).runs.find((r: any) => r.subject === subjectId && r.status === "running");
    assert.notEqual(run.id, runId);
    const pins = { expectedRun: run.id, expectedAttempt: run.attempt };
    await Promise.all([
      all("step", path),
      all("queue", path, { mode: "queue", ...pins }),
      all("answer", "inbox/" + question.id + "/answer", {
        questionId: question.questionId,
      }),
      ...Array.from({ length: 12 }, (_, i) =>
        all("console-" + i, "mainstage/send"),
      ),
    ]);
    await seen(expected.size);
    done = true;
    await reader;
    assert.deepEqual(
      Object.fromEntries([...found].sort()),
      Object.fromEntries([...expected].sort()),
    );

    // A deletion ends the receipts of the conversation with its messages.
    const doomed = "subjects/" + asking.subjectId;
    const live = (await f.api()).runs.find((r: any) => r.id === asking.runId);
    await f.api("runs/" + live.id + "/cancel", {});
    await f.until((s) =>
      ["cancelled", "failed"].includes(
        s.runs.find((r: any) => r.id === asking.runId).status,
      ),
    );
    const { stamp } = await f.api(doomed + "/deletion");
    await f.api(doomed + "/delete", { stamp });
    await f.until((s) => s.deleted.some((d: any) => d.id === asking.subjectId));
    const { receipts } = await f.ask("answer,queue");
    assert.deepEqual(Object.keys(receipts), ["queue"]);
  },
);
