// A listener with the network rules of src/server/web.ts and no daemon, for
// hosts that cannot run one. tests/client-stub.test.ts sends the same
// requests to both and compares the answers.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";

/**
 * @param {{ listen: string, token: string }} options
 * @returns A running stub. `log` records what arrived, without the token.
 */
export async function startStub({ listen, token }) {
  const origin = "http://" + listen;
  const [host, port] = listen.split(":");
  const log = [];
  const entries = [
    { id: "welcome", subject: "main", role: "Console", text: "Stub ready" },
  ];
  const receipts = new Map();
  const readers = new Map();
  let seq = 1,
    revision = randomUUID();
  function publish(role, text, run) {
    entries.push({ id: randomUUID(), subject: "main", role, text, run });
    revision = randomUUID();
    seq++;
  }
  const state = () => ({
    throughSeq: seq,
    language: "en",
    mainstage: true,
    features: {},
    subjects: [],
    entries,
    timeline: entries.map((_, i) => ({ entries: [i] })),
    runs: [],
    inputs: [],
    inbox: [],
    exchanges: [],
  });
  function record(req, status, extra) {
    log.push({
      method: req.method,
      path: req.url,
      host: req.headers.host,
      origin: req.headers.origin,
      type: req.headers["content-type"],
      cookie: req.headers.cookie !== undefined,
      status,
      ...extra,
    });
  }
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const bearer = req.headers.authorization ?? "";
    const authorized = bearer === "Bearer " + token;
    function reply(status, value) {
      record(req, status, { authorized });
      res.writeHead(status, {
        "Cache-Control": "no-store",
        ...(value && { "Content-Type": "application/json" }),
      });
      res.end(value && JSON.stringify(value));
    }
    if (
      req.headers.host !== listen ||
      (req.headers.origin !== undefined && req.headers.origin !== origin)
    )
      return reply(403);
    if (!req.url.startsWith("/v1/")) return reply(404);
    if (!authorized) return reply(401);
    if (
      req.method === "POST" &&
      (req.headers.origin !== origin ||
        req.headers["content-type"] !== "application/json")
    )
      return reply(403);
    if (
      req.method === "GET" &&
      /^\/v1\/snapshot(?:\?since=([a-f0-9-]{36}))?$/.test(req.url)
    ) {
      const requests = (req.headers["x-aeolus-requests"] ?? "")
        .split(",", 32)
        .map((id) => id.trim())
        .filter((id) => /^[\w-]{1,64}$/.test(id));
      const known = requests.filter((id) => receipts.has(id));
      return reply(200, {
        ...(requests.length && {
          receipts: Object.fromEntries(
            known.map((id) => [id, receipts.get(id).receipt]),
          ),
        }),
        revision,
        entryTextRefs: 1,
        state: state(),
      });
    }
    if (req.method !== "POST" || req.url !== "/v1/mainstage/send")
      return reply(404, { error: "not found" });
    try {
      const { requestId, text } = JSON.parse(raw);
      if (typeof requestId !== "string") throw Error("missing requestId");
      const known = receipts.get(requestId);
      if (known && known.raw !== raw) throw Error("requestId reused");
      if (!known) {
        const receipt = { exchangeId: randomUUID() };
        receipts.set(requestId, { raw, receipt });
        publish("You", text, receipt.exchangeId);
      }
      reply(202, receipts.get(requestId).receipt);
    } catch (e) {
      reply(409, { error: String(e) });
    }
  });
  const ws = new WebSocketServer({
    noServer: true,
    maxPayload: 128,
    perMessageDeflate: false,
  });
  server.on("upgrade", (req, socket, head) => {
    if (
      (req.url !== "/events" && req.url !== "/v1/events") ||
      req.headers.host !== listen ||
      req.headers.origin !== origin ||
      req.method !== "GET"
    ) {
      record(req, 0, { authorized: false });
      return socket.destroy();
    }
    ws.handleUpgrade(req, socket, head, (client) => {
      const timer = setTimeout(() => client.terminate(), 5000);
      client.on("error", () => client.terminate());
      client.once("close", () => {
        clearTimeout(timer);
        readers.delete(client);
      });
      client.once("message", (data) => {
        clearTimeout(timer);
        const authorized = data.toString() === token;
        record(req, 101, { authorized });
        if (!authorized) return client.close(4001);
        readers.set(client, -1);
        client.once("message", () => client.terminate());
      });
    });
  });
  // Without a heartbeat the app takes the stream for a dead one.
  let ticks = 0;
  const timer = setInterval(() => {
    const heartbeat = ++ticks % 60 === 0;
    for (const [client, last] of readers) {
      if (last === seq && !heartbeat) continue;
      client.send(String(seq));
      readers.set(client, seq);
    }
  }, 250);
  server.listen(Number(port), host);
  await once(server, "listening");
  return {
    listen,
    log,
    publish,
    subscribed: () => readers.size > 0,
    close() {
      clearInterval(timer);
      for (const client of ws.clients) client.terminate();
      server.close();
      server.closeAllConnections();
    },
  };
}
