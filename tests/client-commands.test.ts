import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Shared modules run directly without a compilation step.
import { commands, refusal } from "../client/commands.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { ConnectionError } from "../client/connection.js";

const UNSURE =
  "Previous send unconfirmed. Check the turn before editing this draft.";
const path = "subjects/p/send",
  key = "aeolus.retry." + path;

// One client process. Requests wait until a test settles them. IDs are
// numbered per process, so a repeated one is visible.
function start(
  name: string,
  saved = new Map<string, string>(),
  settled?: (id: string) => boolean,
) {
  const requests: any[] = [],
    updates: PromiseWithResolvers<void>[] = [];
  let ids = 0;
  const client = commands({
    api: (path: string, body: object) => {
      const reply = Promise.withResolvers<any>();
      requests.push({ path, body: JSON.stringify(body), ...reply });
      return reply.promise;
    },
    update: () => {
      const read = Promise.withResolvers<void>();
      updates.push(read);
      return read.promise;
    },
    store: {
      get: async (key: string) => saved.get(key) ?? null,
      set: async (key: string, value: string) => void saved.set(key, value),
      remove: async (key: string) => void saved.delete(key),
    },
    newId: () => name + ++ids,
    settled,
  });
  return { ...client, requests, updates, saved };
}
// Let every step that waits for nothing external finish.
const idle = () => new Promise((done) => setImmediate(done));
// The outcome of a send that must not wait for the daemon.
const now = (outcome: Promise<object>) =>
  Promise.race([outcome, idle().then(() => "still waiting")]);
const lost = Error("socket closed");

test("a send stays in flight until the snapshot includes it", async () => {
  const c = start("a");
  const send = c.submit(path, { text: "go" });
  // The second press arrives before the store answers.
  assert.deepEqual(await now(c.submit(path, { text: "go" })), {});
  await idle();
  assert.equal(c.requests.length, 1);
  assert.equal(c.requests[0].body, '{"requestId":"a1","text":"go"}');
  assert.equal(c.saved.get(key), '{"requestId":"a1","data":{"text":"go"}}');
  const other = c.submit("inbox/n/read", {});
  await idle();
  assert.equal(c.requests.length, 2);
  c.requests[0].resolve({ runId: "r" });
  await idle();
  assert.equal(c.saved.has(key), false);
  assert.deepEqual(await now(c.submit(path, { text: "next" })), {});
  c.updates[0].resolve();
  assert.deepEqual(await send, { result: { runId: "r" } });
  c.requests[1].resolve({});
  await idle();
  c.updates[1].resolve();
  assert.deepEqual(await other, { result: {} });
  void c.submit(path, { text: "next" });
  await idle();
  assert.match(c.requests[2].body, /"a3"/);
});

test("a lost response repeats the exact request, also in the next process", async () => {
  const first = start("a");
  const body = { text: undefined, mode: "endAndSend", expectedRun: "r" };
  const send = first.submit(path, body);
  await idle();
  first.requests[0].reject(lost);
  assert.deepEqual(await send, { note: "Response not confirmed" });
  assert.equal(first.updates.length, 0);
  const second = start("b", first.saved);
  const retry = second.submit(path, { ...body });
  await idle();
  assert.equal(second.requests[0].body, first.requests[0].body);
  second.requests[0].resolve({});
  await idle();
  assert.equal(first.saved.size, 0);
  second.updates[0].resolve();
  await retry;
});

test("only the daemon's refusal ends an identity without a result", async () => {
  const refused = start("a");
  const send = refused.submit(path, { text: "go" });
  await idle();
  refused.requests[0].reject(new ConnectionError("rejected", "Turn changed"));
  assert.deepEqual(await send, { note: "Turn changed", refused: true });
  assert.equal(refused.saved.size, 0);
  void refused.submit(path, { text: "go" });
  await idle();
  assert.match(refused.requests[1].body, /"a2"/);
  for (const unclear of [
    lost,
    Object.assign(Error("HTTP 502"), { rejected: false }),
    Object.assign(Error("expired"), { kind: "timeout" }),
    undefined,
  ])
    assert.equal(refusal(unclear), undefined);
});

test("a message tells at once what the daemon answered", async () => {
  const c = start("m");
  const id = c.identify();
  const sent = c.deliver(id, path, { text: "go" });
  assert.deepEqual(JSON.parse(c.requests[0].body), {
    requestId: id,
    text: "go",
  });
  // Its draft keeps the record, not these commands.
  assert.equal(c.saved.size, 0);
  c.requests[0].resolve({ runId: "r" });
  const { result, seen } = await sent;
  assert.deepEqual(result, { runId: "r" });
  // The snapshot follows.
  assert.equal(await now(seen), "still waiting");
  c.updates[0].resolve();
  await seen;

  const refused = c.deliver(c.identify(), path, { text: "go" });
  c.requests[1].reject(new ConnectionError("rejected", "Turn changed", 409));
  assert.deepEqual(await refused, { note: "Turn changed" });
  assert.equal(c.updates.length, 1);

  // Without an answer the next snapshot can know it.
  const unknown = c.deliver(id, path, { text: "go" });
  assert.equal(JSON.parse(c.requests[2].body).requestId, id);
  c.requests[2].reject(new ConnectionError("unreachable"));
  assert.equal(await now(unknown), "still waiting");
  c.updates[1].resolve();
  assert.deepEqual(await unknown, {});
  // Whoever has waited long enough learns it later.
  const late = c.deliver(id, path, { text: "go" });
  c.requests[3].reject(new ConnectionError("timeout"));
  assert.deepEqual(await late, {});
  assert.equal(c.updates.length, 3);

  const abandoned = c.deliver(id, path, { text: "go" });
  c.abandon();
  c.requests[4].resolve({ runId: "r" });
  assert.equal(await abandoned, undefined);
  assert.equal(await c.deliver(id, path, {}), undefined);
  assert.deepEqual([c.requests.length, c.updates.length], [5, 3]);
});

test("a receipt for something already gone counts as done", async () => {
  const gone = new Set<string>();
  const c = start("a", undefined, (id) => gone.has(id));
  const refused = new ConnectionError("rejected", "Error: unknown inbox");
  const fail = async (path: string, error: Error) => {
    const outcome = c.submit(path, {});
    await idle();
    c.requests.at(-1).reject(error);
    await idle();
    return outcome;
  };
  // The daemon refused, so only a snapshot read after that can tell why.
  const first = fail("inbox/n/read", refused);
  await idle();
  assert.equal(c.updates.length, 1);
  gone.add("n");
  c.updates[0].resolve();
  assert.deepEqual(await first, { result: {} });
  // Something that is still there was refused for another reason.
  const second = fail("inbox/m/read", refused);
  await idle();
  c.updates[1].resolve();
  assert.deepEqual(await second, {
    note: "Error: unknown inbox",
    refused: true,
  });
  // Without an answer nothing is read, and the snapshot on display decides.
  assert.deepEqual(await fail("inbox/n/read", lost), { result: {} });
  assert.deepEqual(await fail("inbox/m/read", lost), {
    note: "Response not confirmed",
  });
  assert.deepEqual([...c.saved.keys()], ["aeolus.retry.inbox/m/read"]);
  // An answer that nobody took is never done.
  for (const path of ["inbox/n/answer", "inbox/n/ignore", "runs/n/cancel"])
    assert.deepEqual(await fail(path, refused), {
      note: "Error: unknown inbox",
      refused: true,
    });
  assert.equal(c.updates.length, 2);
});

test("a changed command after an unconfirmed send waits for the user's agreement", async () => {
  const saved = new Map([[key, '{"requestId":"old","data":{"text":"one"}}']]);
  const c = start("a", saved);
  const before = new Map(saved);
  // Asking neither sends nor blocks the path, and declining changes nothing.
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await now(c.submit(path, { text: "two" })), {
      confirm: UNSURE,
    });
  assert.equal(c.requests.length, 0);
  assert.deepEqual(saved, before);
  const same = c.submit(path, { text: "one" });
  await idle();
  assert.match(c.requests[0].body, /"old"/);
  c.requests[0].reject(lost);
  await same;
  void c.submit(path, { text: "two" }, true);
  await idle();
  assert.equal(c.requests[1].body, '{"requestId":"a1","text":"two"}');
  assert.match(saved.get(key)!, /"a1".*"two"/);
});

test("an abandoned client ignores every later result and keeps the stored request", async () => {
  const early = start("a");
  const unsent = early.submit(path, { text: "go" });
  early.abandon();
  assert.deepEqual(await unsent, {});
  assert.equal(early.requests.length, 0);
  assert.equal(early.saved.size, 0);
  for (const settle of [
    (r: any) => r.resolve({}),
    (r: any) => r.reject(lost),
    (r: any) => r.reject(Object.assign(Error("no"), { rejected: true })),
  ]) {
    const c = start("a");
    const send = c.submit(path, { text: "go" });
    await idle();
    c.abandon();
    settle(c.requests[0]);
    assert.deepEqual(await now(send), {});
    assert.equal(c.updates.length, 0);
    assert.match(c.saved.get(key)!, /"a1"/);
    assert.deepEqual(await now(c.submit(path, { text: "go" })), {});
    assert.equal(c.requests.length, 1);
  }
  const late = start("a");
  const send = late.submit(path, { text: "go" });
  await idle();
  late.requests[0].resolve({});
  await idle();
  late.abandon();
  late.updates[0].resolve();
  assert.deepEqual(await send, {});
});

test("a request that cannot be stored is not sent", async () => {
  let full = true,
    sent = 0;
  const client = commands({
    api: async () => ({ sent: ++sent }),
    update: async () => {},
    store: {
      get: () => null,
      set: () => {
        if (full) throw Error("full");
      },
      remove: () => {},
    },
    newId: () => "id",
  });
  await assert.rejects(client.submit(path, {}), /full/);
  assert.equal(sent, 0);
  full = false;
  assert.deepEqual(await client.submit(path, {}), { result: { sent: 1 } });
});
