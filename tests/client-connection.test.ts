import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Shared, uncompiled client module.
import * as shared from "../client/snapshot.js";
// @ts-expect-error Shared, uncompiled client module.
import { connection } from "../client/connection.js";
// @ts-expect-error Shared, uncompiled client module.
import { commands } from "../client/commands.js";
// @ts-expect-error Shipped, uncompiled browser module.
import * as web from "../web/connection.js";

const origin = "http://100.64.0.1:8769";
const state = (throughSeq: number, texts: string[] = []) => ({
  throughSeq,
  entries: texts.map((text) => ({ subject: "main", role: "You", text })),
  runs: [],
  exchanges: [],
});
const revision = (n: number) =>
  "00000000-0000-4000-8000-" + String(n).padStart(12, "0");

// Every platform API under the test's control, including the clock.
function rig(t: TestContext, token = "secret") {
  let now = 0,
    nextTimer = 1,
    show: (visible: boolean) => void = () => {};
  const timers = new Map<number, { at: number; run: () => void }>();
  const requests: any[] = [],
    sockets: any[] = [],
    events: any[] = [];
  class Socket {
    onopen: any;
    onmessage: any;
    onclose: any;
    sent: string[] = [];
    closed = false;
    url: string;
    options: any;
    constructor(url: string, _protocols: string[], options: any) {
      this.url = url;
      this.options = options;
      sockets.push(this);
    }
    send(data: string) {
      this.sent.push(data);
    }
    // Like React Native, report nothing until the peer answers.
    close() {
      this.closed = true;
    }
  }
  const client = connection(
    {
      origin,
      fetch: (url: string, init: any) =>
        new Promise((resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(Error("aborted")));
          requests.push({
            url,
            init,
            fail: () => reject(Error("refused")),
            answer: (status: number, body: unknown) =>
              resolve({
                status,
                text: async () =>
                  typeof body === "string" ? body : JSON.stringify(body),
              }),
          });
        }),
      WebSocket: Socket,
      AbortController,
      timers: {
        setTimeout(run: () => void, ms: number) {
          timers.set(nextTimer, { at: now + ms, run });
          return nextTimer++;
        },
        clearTimeout: (id: number) => timers.delete(id),
      },
      visibility(listener: typeof show) {
        show = listener;
        return () => (show = () => events.push(["listener removed"]));
      },
    },
    token,
    {
      render: (s: any) => events.push(["render", s.throughSeq]),
      offline: (e?: any) => events.push(["offline", e?.kind]),
      logout: () => events.push(["logout"]),
    },
  );
  t.after(() => client.close());
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  return {
    client,
    requests,
    sockets,
    events,
    timers,
    settle,
    show: (visible: boolean) => show(visible),
    // Read and forget what happened since the last look.
    seen: () => events.splice(0),
    async advance(ms: number) {
      const end = now + ms;
      while (true) {
        const [id, next] =
          [...timers].sort((a, b) => a[1].at - b[1].at)[0] ?? [];
        if (!next || next.at > end) break;
        timers.delete(id!);
        now = next.at;
        next.run();
        await settle();
      }
      now = end;
    },
    // Answer the newest request with a full snapshot.
    async snapshot(seq: number, n = seq) {
      requests.at(-1).answer(200, { revision: revision(n), state: state(seq) });
      await settle();
    },
  };
}

test("both clients merge the same full, referenced and partial snapshots", () => {
  const long = "x".repeat(200);
  const wire = {
    revision: "one",
    entryTextRefs: 1,
    state: {
      throughSeq: 1,
      entries: [
        { id: "a", text: long },
        { id: "b", text: 0 },
      ],
      runs: [{ id: "r", text: 0, result: "own" }],
      exchanges: [{ id: "x", text: "3", answer: 0 }],
    },
  };
  const patch = {
    base: "one",
    revision: "two",
    state: { throughSeq: 2 },
    patch: { entries: { length: 1, edits: [[0, { id: "c", text: "new" }]] } },
  };
  for (const { merge } of [web, shared]) {
    const full = merge(undefined, wire);
    assert.equal(full.state.entries[1].text, long);
    assert.equal(full.state.runs[0].text, long);
    assert.equal(full.state.exchanges[0].answer, long);
    const next = merge(full, patch);
    assert.deepEqual(next.state.entries, [{ id: "c", text: "new" }]);
    assert.equal(next.state.runs[0].text, long);
    assert.equal(next.state.throughSeq, 2);
    assert.equal(full.state.entries.length, 2);
    assert.throws(() => merge(next, patch), /Stale/);
    assert.throws(() => merge(undefined, patch), /Stale/);
    const plain = { revision: "p", state: wire.state };
    assert.equal(merge(undefined, plain), plain);
    for (const text of [-1, 2, 1, 0.5])
      assert.throws(
        () =>
          merge(undefined, {
            ...wire,
            state: { ...wire.state, runs: [{ text }] },
          }),
        /reference/,
      );
  }
});

test("an update requested during a read waits for a later read", async () => {
  const reads: PromiseWithResolvers<void>[] = [];
  const update = shared.coalesce(() => {
    reads.push(Promise.withResolvers<void>());
    return reads.at(-1)!.promise;
  });
  const first = update(),
    second = update();
  assert.equal(update(), second);
  assert.equal(reads.length, 1);
  reads[0].resolve();
  await first;
  await Promise.resolve();
  assert.equal(reads.length, 2);
  reads[1].resolve();
  await second;
});

test("the first snapshot authenticates before the socket carries the token", async (t) => {
  const r = rig(t);
  const [read] = r.requests;
  assert.equal(read.url, origin + "/v1/snapshot");
  assert.equal(read.init.method, "GET");
  assert.deepEqual(read.init.headers, {
    Authorization: "Bearer secret",
    "X-Aeolus-Text-Refs": "1",
  });
  assert.equal(read.init.redirect, "manual");
  assert.equal(r.sockets.length, 0);
  await r.snapshot(4);
  assert.deepEqual(r.seen(), [["render", 4]]);
  const [socket] = r.sockets;
  assert.equal(socket.url, "ws://100.64.0.1:8769/events");
  assert.deepEqual(socket.options, { headers: { Origin: origin } });
  assert.deepEqual(socket.sent, []);
  socket.onopen();
  assert.deepEqual(socket.sent, ["secret"]);

  // The first sequence covers changes made between the read and the socket.
  socket.onmessage({ data: "4" });
  assert.equal(r.requests.length, 1);
  socket.onmessage({ data: "5" });
  assert.equal(r.requests.length, 2);
  assert.equal(r.requests[1].url, `${origin}/v1/snapshot?since=${revision(4)}`);
  r.requests[1].answer(200, {
    base: revision(4),
    revision: revision(5),
    state: { throughSeq: 5 },
    patch: {},
  });
  await r.settle();
  assert.deepEqual(r.seen(), [["render", 5]]);
  // A heartbeat repeats the sequence and only confirms the connection.
  socket.onmessage({ data: "5" });
  assert.deepEqual(r.seen(), [["render", 5]]);
  assert.equal(r.requests.length, 2);
  for (const { url } of [...r.requests, ...r.sockets])
    assert(!url.includes("secret"));
});

test("writes name the listener's origin and report refusals apart from doubt", async (t) => {
  const r = rig(t);
  await r.snapshot(1);
  const answer = async (status: number, body: unknown) => {
    const sent = r.client.api("mainstage/send", { text: "hello" });
    const request = r.requests.at(-1);
    request.answer(status, body);
    return sent.then(
      (value: unknown) => ({ value, request }),
      (error: any) => ({ kind: error.kind, message: error.message, request }),
    );
  };
  const accepted = await answer(202, { id: "x" });
  assert.deepEqual(accepted.value, { id: "x" });
  assert.equal(accepted.request.url, origin + "/v1/mainstage/send");
  assert.equal(accepted.request.init.method, "POST");
  assert.equal(accepted.request.init.body, '{"text":"hello"}');
  assert.deepEqual(accepted.request.init.headers, {
    Authorization: "Bearer secret",
    "Content-Type": "application/json",
    Origin: origin,
  });
  const rejected = await answer(409, { error: "Busy" });
  assert.deepEqual([rejected.kind, rejected.message], ["rejected", "Busy"]);
  assert.equal((await answer(403, "")).kind, "refused");
  assert.equal((await answer(503, "")).kind, "unexpected");
  const lost = r.client.api("mainstage/send", { text: "hello" });
  r.requests.at(-1).fail();
  await assert.rejects(lost, { kind: "unreachable" });
});

test("each failure keeps its cause and the token, and only 401 signs out", async (t) => {
  const r = rig(t);
  async function expect(kind: string) {
    await r.settle();
    assert.deepEqual(r.seen(), [["offline", kind]]);
    const count = r.requests.length;
    await r.advance(1999);
    assert.equal(r.requests.length, count);
    await r.advance(1);
    assert.equal(r.requests.length, count + 1);
    assert.equal(r.requests.at(-1).init.headers.Authorization, "Bearer secret");
  }
  r.requests.at(-1).fail();
  await expect("unreachable");
  await r.advance(16000);
  await expect("timeout");
  r.requests.at(-1).answer(403, "");
  await expect("refused");
  r.requests.at(-1).answer(302, "");
  await expect("unexpected");
  r.requests.at(-1).answer(200, "<!doctype html>");
  await expect("unexpected");
  r.requests.at(-1).answer(200, { ok: true });
  await expect("unexpected");
  assert.equal(r.sockets.length, 0);
  r.requests.at(-1).answer(401, "");
  await r.settle();
  assert.deepEqual(r.seen(), [["logout"]]);
  assert.equal(r.timers.size, 0);
  await r.client.update();
  r.show(true);
  assert.deepEqual(r.seen(), [["listener removed"]]);
});

test("a lost socket reconnects with a growing delay and rereads the snapshot", async (t) => {
  const r = rig(t);
  await r.snapshot(1);
  r.seen();
  for (const delay of [500, 1000, 2000, 4000, 8000, 10000, 10000]) {
    r.sockets.at(-1).onclose({ code: 1006 });
    // A second report about the same socket changes nothing.
    r.sockets.at(-1).onclose({ code: 1006 });
    assert.deepEqual(r.seen(), [["offline", undefined]]);
    const count = r.sockets.length;
    await r.advance(delay - 1);
    assert.equal(r.sockets.length, count);
    await r.advance(1);
    assert.equal(r.sockets.length, count + 1);
  }
  // The daemon can restart without a new sequence. Read anyway.
  const socket = r.sockets.at(-1);
  socket.onopen();
  socket.onmessage({ data: "1" });
  assert.equal(r.requests.length, 2);
  await r.snapshot(1, 2);
  assert.deepEqual(r.seen(), [["render", 1]]);
  socket.onclose({ code: 1006 });
  await r.advance(500);
  assert.equal(r.sockets.at(-1) === socket, false);

  // 4001 means the daemon refused the token. Ask the snapshot to confirm.
  r.sockets.at(-1).onclose({ code: 4001 });
  assert.equal(r.requests.length, 3);
  r.requests.at(-1).answer(401, "");
  await r.settle();
  assert.deepEqual(r.seen().at(-1), ["logout"]);
  assert.equal(r.timers.size, 0);
});

test("a silent socket is replaced without waiting for its close event", async (t) => {
  const r = rig(t);
  await r.snapshot(1);
  const [silent] = r.sockets;
  silent.onopen();
  await r.advance(35999);
  silent.onmessage({ data: "1" });
  await r.advance(35999);
  assert.equal(silent.closed, false);
  r.seen();
  await r.advance(1);
  assert.equal(silent.closed, true);
  assert.deepEqual(r.seen(), [["offline", undefined]]);
  await r.advance(500);
  assert.equal(r.sockets.length, 2);
  silent.onclose({ code: 1006 });
  silent.onmessage({ data: "9" });
  await r.advance(5000);
  assert.deepEqual([r.sockets.length, r.requests.length], [2, 1]);

  // React Native can still open a socket after close(). Never use it.
  const [, connecting] = r.sockets;
  await r.advance(36000);
  connecting.closed = false;
  connecting.onopen();
  assert.equal(connecting.closed, true);
  assert.deepEqual(connecting.sent, []);
});

test("the background closes the stream and the foreground reads before resuming it", async (t) => {
  const r = rig(t);
  await r.snapshot(1);
  const [first] = r.sockets;
  first.onopen();
  first.onmessage({ data: "2" });
  const write = r.client.api("mainstage/send", { text: "hello" });
  r.seen();
  const [, read, sent] = r.requests;
  r.show(false);
  assert.equal(first.closed, true);
  assert.equal(read.init.signal.aborted, true);
  assert.equal(sent.init.signal.aborted, false);
  // Return at once: the aborted read must not report a broken connection.
  r.show(true);
  await r.settle();
  first.onclose({ code: 1000 });
  first.onmessage({ data: "3" });
  assert.deepEqual(r.seen(), []);
  assert.equal(r.sockets.length, 1);
  sent.answer(202, { id: "x" });
  assert.deepEqual(await write, { id: "x" });
  assert.equal(r.requests.length, 4);
  assert.match(r.requests[3].url, /since=/);
  await r.snapshot(3);
  assert.deepEqual(r.seen(), [["render", 3]]);
  assert.equal(r.sockets.length, 2);

  r.show(false);
  await r.advance(120000);
  assert.deepEqual([r.requests.length, r.sockets.length], [4, 2]);
  assert.equal(r.timers.size, 0);
  assert.deepEqual(r.seen(), []);
});

test("closing stops timers, reads and late answers", async (t) => {
  const r = rig(t);
  const [read] = r.requests;
  r.client.close();
  assert.equal(read.init.signal.aborted, true);
  read.answer(200, { revision: revision(1), state: state(1) });
  await r.settle();
  assert.deepEqual(r.seen(), []);
  assert.equal(r.sockets.length, 0);
  assert.equal(r.timers.size, 0);
});

test("a send without a confirmed response repeats its request ID", async () => {
  const sent: any[] = [];
  let outcome: any,
    updates = 0,
    ids = 0;
  const submit = commands(
    {
      async api(path: string, body: object) {
        sent.push([path, body]);
        if (outcome) throw outcome;
        return { id: "receipt" };
      },
      async update() {
        updates++;
      },
    },
    () => "id-" + ++ids,
  );
  const send = (text: string) => submit("mainstage/send", { text });
  outcome = { kind: "timeout" };
  await assert.rejects(send("hello"));
  await assert.rejects(send("hello"));
  outcome = undefined;
  // Two taps while one request is in flight send once.
  assert.deepEqual(await Promise.all([send("hello"), send("hello")]), [
    { id: "receipt" },
    undefined,
  ]);
  assert.deepEqual(
    sent.map(([, body]) => body),
    [1, 2, 3].map(() => ({ requestId: "id-1", text: "hello" })),
  );
  assert.equal(updates, 1);
  // A confirmed or rejected command is over. The same text is a new one.
  await send("hello");
  outcome = { kind: "rejected" };
  await assert.rejects(send("again"));
  await assert.rejects(send("again"));
  assert.deepEqual(
    sent.slice(3).map(([, body]) => body.requestId),
    ["id-2", "id-3", "id-4"],
  );
});
