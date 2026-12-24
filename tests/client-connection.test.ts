import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Shared, uncompiled client module.
import { coalesce, merge } from "../client/snapshot.js";
// @ts-expect-error Shared, uncompiled client module.
import { connection } from "../client/connection.js";

const origin = "http://100.64.0.1:8769";
const state = (throughSeq: number, texts: string[] = []) => ({
  throughSeq,
  entries: texts.map((text) => ({ subject: "main", role: "You", text })),
  runs: [],
  exchanges: [],
});
const revision = (n: number) =>
  "00000000-0000-4000-8000-" + String(n).padStart(12, "0");

// How a browser follows its page. A hidden tab keeps its stream and stays
// current. A suspended one can miss changes, so it reads once on return.
function tab() {
  const page = Object.assign(new EventTarget(), { hidden: false });
  let listeners = 0;
  return {
    visibility(_visible: unknown, refresh: () => void) {
      const resume = () => {
        if (!page.hidden) refresh();
      };
      listeners++;
      page.addEventListener("visibilitychange", resume);
      return () => {
        listeners--;
        page.removeEventListener("visibilitychange", resume);
      };
    },
    listeners: () => listeners,
    show(visible: boolean) {
      page.hidden = !visible;
      page.dispatchEvent(new Event("visibilitychange"));
    },
  };
}

// Every platform API under the test's control, including the clock. Follows
// the foreground like app/src/platform.ts, or a tab like a browser. Only the
// browser asks for the loading report.
function rig(
  t: TestContext,
  {
    token = "secret",
    page,
    open,
  }: {
    token?: string;
    page?: ReturnType<typeof tab>;
    /** The commands that nobody has confirmed. */
    open?: string[];
  } = {},
) {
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
            // Answer with headers only. The body follows, breaks or hangs.
            headers(status: number) {
              const body = Promise.withResolvers<string>();
              init.signal.addEventListener("abort", () =>
                body.reject(Error("aborted")),
              );
              resolve({ status, text: () => body.promise });
              return body;
            },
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
      visibility:
        page?.visibility ??
        ((listener: typeof show) => {
          show = listener;
          return () => (show = () => events.push(["listener removed"]));
        }),
    },
    token,
    {
      render: (s: any, receipts?: object) =>
        events.push(
          open ? ["render", s.throughSeq, receipts] : ["render", s.throughSeq],
        ),
      ...(open && { requests: () => open }),
      offline: (e?: any) => events.push(["offline", e?.kind]),
      logout: () => events.push(["logout"]),
      ...(page && { loading: () => events.push(["loading"]) }),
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

test("full, referenced and partial snapshots merge into plain rows", () => {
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
});

test("an update requested during a read waits for a later read", async () => {
  const reads: PromiseWithResolvers<void>[] = [];
  const update = coalesce(() => {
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
  // A body that breaks off or is too large to decode.
  r.requests.at(-1).headers(200).reject(RangeError("too large"));
  await expect("unreachable");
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

test("reconnect reads once, keeps a pending write and retires the lost stream", async (t) => {
  const r = rig(t);
  await r.snapshot(1);
  const [old] = r.sockets;
  const pending = r.client.api("mainstage/send", { text: "once" });
  const sent = r.requests.at(-1);
  old.onclose({ code: 1006 });
  const reading = r.client.reconnectNow();
  void r.client.reconnectNow();
  assert.equal(r.requests.length, 3);
  await r.advance(800);
  assert.equal(r.sockets.length, 1);
  assert.equal(old.closed, true);
  await r.snapshot(2);
  await reading;
  old.onmessage({ data: "3" });
  old.onclose({ code: 1006 });
  sent.answer(200, '{"id":"ok"}');
  assert.deepEqual(await pending, { id: "ok" });
  await r.advance(2300);
  assert.equal(r.sockets.length, 2);
  assert.equal(r.requests.length, 3);
});

test("manual reconnect keeps automatic recovery and respects the background", async (t) => {
  const r = rig(t);
  await r.snapshot(1);
  r.sockets[0].onclose({ code: 1006 });
  const retry = r.client.reconnectNow();
  r.requests.at(-1).fail();
  await retry;
  await r.advance(1999);
  assert.equal(r.requests.length, 2);
  await r.advance(1);
  assert.equal(r.requests.length, 3);
  await r.snapshot(2);
  r.show(false);
  await r.client.reconnectNow();
  assert.equal(r.requests.length, 3);
  r.show(true);
  await r.snapshot(3);
  r.client.close();
  await r.client.reconnectNow();
  assert.equal(r.requests.length, 4);
  assert.equal(r.timers.size, 0);
});

test("a patch for another revision is never applied", async (t) => {
  const r = rig(t);
  await r.snapshot(1);
  r.sockets[0].onmessage({ data: "2" });
  r.seen();
  const patch = {
    revision: revision(3),
    state: { throughSeq: 3 },
    patch: { entries: { length: 1, edits: [[0, { text: "wrong row" }]] } },
  };
  r.requests[1].answer(200, { ...patch, base: revision(2) });
  await r.settle();
  assert.deepEqual(r.seen(), [["offline", "unexpected"]]);
  // Ask again from the revision this client really has.
  await r.advance(2000);
  assert.equal(r.requests[2].url, r.requests[1].url);
  assert.match(r.requests[2].url, new RegExp("since=" + revision(1)));
  r.requests[2].answer(200, { ...patch, base: revision(1) });
  await r.settle();
  assert.deepEqual(r.seen(), [["render", 3]]);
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

test("a hidden tab keeps the stream the app closes, and both read once on return", async (t) => {
  const page = tab();
  const browser = rig(t, { page }),
    app = rig(t);
  const both = [browser, app];
  const count = () => both.map((r) => [r.requests.length, r.sockets.length]);
  for (const r of both) {
    await r.snapshot(1);
    r.sockets[0].onopen();
    r.sockets[0].onmessage({ data: "1" });
    r.seen();
  }
  page.show(false);
  app.show(false);
  assert.deepEqual(
    both.map((r) => r.sockets[0].closed),
    [false, true],
  );
  for (const r of both) r.sockets[0].onmessage({ data: "2" });
  assert.deepEqual(count(), [
    [2, 1],
    [1, 1],
  ]);
  await browser.snapshot(2);
  assert.deepEqual(browser.seen(), [["render", 2]]);
  assert.deepEqual(app.seen(), []);
  // The hidden tab still notices a silent peer and connects again.
  for (const r of both) await r.advance(36500);
  assert.deepEqual(count(), [
    [2, 2],
    [1, 1],
  ]);
  assert.deepEqual(browser.seen(), [["offline", undefined]]);
  const [, stream] = browser.sockets;
  stream.onopen();
  stream.onmessage({ data: "2" });
  await browser.snapshot(2, 3);
  browser.seen();

  page.show(true);
  app.show(true);
  assert.deepEqual(count(), [
    [4, 2],
    [2, 1],
  ]);
  for (const r of both) {
    assert.match(r.requests.at(-1).url, /since=/);
    await r.snapshot(4);
    assert.deepEqual(r.seen(), [["render", 4]]);
  }
  assert.equal(stream.closed, false);
  assert.deepEqual(count(), [
    [4, 2],
    [2, 2],
  ]);
  // iOS reports the foreground again after an incoming call.
  app.show(true);
  assert.equal(app.requests.length, 2);

  assert.equal(page.listeners(), 1);
  browser.client.close();
  assert.equal(page.listeners(), 0);
  page.show(true);
  assert.equal(browser.requests.length, 4);
});

test("the first snapshot reports loading once its headers arrived", async (t) => {
  const r = rig(t, { page: tab() });
  r.requests[0].answer(503, "");
  await r.settle();
  assert.deepEqual(r.seen(), [["offline", "unexpected"]]);
  await r.advance(2000);
  const body = r.requests[1].headers(200);
  await r.settle();
  assert.deepEqual(r.seen(), [["loading"]]);
  body.resolve(JSON.stringify({ revision: revision(1), state: state(1) }));
  await r.settle();
  assert.deepEqual(r.seen(), [["render", 1]]);
  void r.client.update();
  r.requests[2].headers(200);
  await r.settle();
  assert.deepEqual(r.seen(), []);

  const late = rig(t, { page: tab() });
  late.client.close();
  late.requests[0].headers(200);
  await late.settle();
  assert.deepEqual(late.seen(), []);

  // The status alone settles a refused token.
  const refused = rig(t, { page: tab() });
  refused.requests[0].headers(401);
  await refused.settle();
  assert.deepEqual(refused.seen(), [["logout"]]);
});

test("each kind of access opens its own stream", async (t) => {
  for (const [token, path] of [
    ["secret", "/events"],
    ["device.ab.cd", "/v1/events"],
    // A trusted listener asks for no token and expects none on the stream.
    ["", "/events"],
  ]) {
    const r = rig(t, { token, page: tab() });
    assert.equal(
      r.requests[0].init.headers.Authorization,
      token ? "Bearer " + token : undefined,
    );
    await r.snapshot(1);
    assert.equal(r.sockets[0].url, "ws://100.64.0.1:8769" + path);
    r.sockets[0].onopen();
    assert.deepEqual(r.sockets[0].sent, token ? [token] : []);
  }
});

test("a stalled reply times out after 16 seconds, a quota reading after 70", async (t) => {
  const r = rig(t);
  await r.snapshot(1);
  for (const [path, limit, body] of [
    ["health", 16000],
    ["mainstage/send", 16000, { text: "hello" }],
    ["quota", 70000],
    ["quota?poll=1", 70000],
  ] as const) {
    let failure: any;
    void r.client.api(path, body).catch((e: unknown) => (failure = e));
    const request = r.requests.at(-1);
    // Headers do not extend the limit.
    request.headers(200);
    await r.advance(limit - 1);
    assert.equal(request.init.signal.aborted, false, path);
    await r.advance(1);
    assert.deepEqual([failure.kind, failure.rejected], ["timeout", false]);
  }
});

test("only the daemon's 409 is a rejection, and an error body keeps its message", async (t) => {
  const r = rig(t);
  await r.snapshot(1);
  async function fail(reply: (request: any) => void) {
    const sent = r.client.api("mainstage/send", { text: "hello" });
    reply(r.requests.at(-1));
    return sent.then(
      () => assert.fail("accepted"),
      (e: any) => [e.kind, e.rejected, e.message, e.status],
    );
  }
  for (const [status, body, expected] of [
    [409, { error: "Busy" }, ["rejected", true, "Busy", 409]],
    [409, "<!doctype html>", ["unexpected", false, "HTTP 409", 409]],
    [503, { error: "Disabled" }, ["unexpected", false, "Disabled", 503]],
    [404, "", ["unexpected", false, "HTTP 404", 404]],
    [400, "", ["unexpected", false, "HTTP 400", 400]],
    [403, "", ["refused", false, "refused", undefined]],
    // A browser reports a redirect that it did not follow without a status.
    [0, "", ["unexpected", false, "HTTP 0", 0]],
  ] as const)
    assert.deepEqual(await fail((q) => q.answer(status, body)), expected);
  // A write whose reply breaks off is in doubt, whatever its status.
  for (const status of [202, 409])
    assert.deepEqual(
      (await fail((q) => q.headers(status).reject(Error("cut")))).slice(0, 2),
      ["unreachable", false],
    );
  assert.deepEqual((await fail((q) => q.fail())).slice(0, 2), [
    "unreachable",
    false,
  ]);
  assert.deepEqual(
    (await fail((q) => q.answer(401, { error: "Expired" }))).slice(0, 2),
    ["token", false],
  );
  assert.deepEqual(r.seen(), [["render", 1], ["logout"]]);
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

test("a snapshot is asked about every unconfirmed command", async (t) => {
  const open: string[] = [];
  const { client, requests, sockets, seen, settle } = rig(t, { open });
  const asked = () => requests.at(-1).init.headers["X-Aeolus-Requests"];
  const answer = async (seq: number, receipts?: object) => {
    requests.at(-1).answer(200, {
      revision: revision(seq),
      ...(receipts && { receipts }),
      state: state(seq),
    });
    await settle();
  };
  assert.equal(asked(), undefined);
  // It leaves while the snapshot is under way. The state can have its message
  // already, so nobody sees it before the answer to another question.
  open.push("one");
  await answer(1);
  assert.deepEqual(seen(), []);
  assert.equal(requests.length, 2);
  assert.equal(asked(), "one");
  assert.ok(requests[1].url.endsWith("?since=" + revision(1)));
  await answer(2, { one: { inputId: "i" } });
  assert.deepEqual(seen(), [["render", 2, { one: { inputId: "i" } }]]);
  assert.equal(requests.length, 2);

  open.push("two");
  void client.update();
  assert.equal(asked(), "one,two");
  // An older daemon says nothing.
  await answer(3);
  assert.deepEqual(seen(), [["render", 3, undefined]]);
  // A heartbeat asks nothing, and no other request names them.
  sockets[0].onopen();
  sockets[0].onmessage({ data: "3" });
  sockets[0].onmessage({ data: "3" });
  await settle();
  assert.deepEqual(seen(), [["render", 3, undefined]]);
  void client.api("mainstage/send", { text: "hi" }).catch(() => {});
  assert.equal(asked(), undefined);
});
