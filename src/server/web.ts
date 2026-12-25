import { BlockList } from "node:net";
import { networkInterfaces } from "node:os";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { inputDigest } from "../core/web-client.ts";
import { readWebToken } from "../core/web-token.ts";
import type { Issue, WebListener } from "../contracts/environment.ts";
import { join } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { home } from "../core/config.ts";
import { packaged, sourceRoot } from "../core/runtime.ts";
import {
  servedIssue,
  type ClientFiles,
} from "../modules/environment/web-client.ts";
import type { Dispatcher } from "../control/dispatcher.ts";
import { application } from "./http.ts";
import { browserState, withTextReferences } from "./browser-state.ts";
import { webDevices } from "./web-devices.ts";
import { webFiles } from "./web-files.ts";

const compress = promisify(gzip);
const compressed = new WeakMap<Buffer, Promise<Buffer>>();
// Share immutable assets and identical full revisions across readers. Let
// obsolete revisions go and keep compression off the dispatcher's thread.
function send(
  req: IncomingMessage,
  res: ServerResponse,
  type: string,
  raw: Buffer,
  level = 2,
) {
  res.appendHeader("Vary", "Accept-Encoding");
  res.setHeader("Content-Type", type);
  function finish(body: Buffer) {
    if (res.destroyed) return;
    if (body !== raw) res.setHeader("Content-Encoding", "gzip");
    res.setHeader("Content-Length", body.length);
    res.end(body);
  }
  const accepted = req.headers["accept-encoding"]?.split(",").some((value) => {
    const entry = /^gzip(?:\s*;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/i.exec(
      value.trim(),
    );
    return entry && Number(entry[1] ?? 1) > 0;
  });
  if (!accepted || raw.length < 1024 || type === "font/woff2")
    return finish(raw);
  let packed = compressed.get(raw);
  if (!packed) {
    packed = compress(raw, { level }).catch(() => raw);
    compressed.set(raw, packed);
  }
  void packed.then(finish);
}

// The commands a client has sent without learning what became of them. A
// malformed ID is as good as none. IDs of the daemon's own commands have a
// colon and never match.
function requested(req: IncomingMessage) {
  const header = req.headers["x-aeolus-requests"];
  if (typeof header !== "string") return [];
  return header
    .split(",", 32)
    .map((id) => id.trim())
    .filter((id) => /^[\w-]{1,64}$/.test(id));
}
// The body is shared by every reader of a revision, so add to a copy of it.
function withReceipts(body: Buffer, receipts: Record<string, unknown>) {
  const own = Buffer.from('{"receipts":' + JSON.stringify(receipts) + ",");
  return Buffer.concat([own, body.subarray(1)]);
}

const tailnet = new BlockList();
tailnet.addSubnet("100.64.0.0", 10);
export function trustedListener(
  listen: string,
  requested: string | undefined,
  addresses = networkInterfaces().tailscale0?.map((x) => x.address) ?? [],
) {
  const host = listen.split(":")[0];
  return (
    requested === listen && tailnet.check(host) && addresses.includes(host)
  );
}

function secret() {
  const path = join(home, "web.token");
  try {
    writeFileSync(path, randomBytes(32).toString("hex") + "\n", {
      mode: 0o600,
      flag: "wx",
    });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  const value = readWebToken(path);
  if (!value) throw Error("Missing web.token");
  return value;
}

// Credential changes never enter the command ledger or project snapshots.
async function deviceRequest(
  req: IncomingMessage,
  res: ServerResponse,
  devices: ReturnType<typeof webDevices>,
  user: string,
) {
  function reply(status: number, value?: unknown) {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  }
  try {
    if (req.method === "GET")
      return reply(200, { devices: devices.list(user) });
    if (req.method !== "POST") return reply(405);
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 512) return reply(413);
    }
    if (!devices.active(user)) return reply(401);
    const body = JSON.parse(raw);
    let result;
    if (body?.action === "remember" && Object.keys(body).length === 1)
      result = devices.remember(user);
    else if (
      body?.action === "revoke" &&
      typeof body.id === "string" &&
      Object.keys(body).length === 2
    )
      result = devices.revoke(user, body.id);
    else return reply(400);
    if (!result) return reply(403);
    if (result.cookie) res.setHeader("Set-Cookie", result.cookie);
    reply(200, result.value);
  } catch (err) {
    if (!res.destroyed) reply(err instanceof SyntaxError ? 400 : 503);
  }
}

const issues: Partial<Record<Issue, string>> = {
  missing: "is not built",
  damaged: "is damaged",
  outdated: "does not match its sources",
};
// Judge the bytes that this process loaded and serves until it stops. The
// files on disk can change at any time. A release has no sources to compare.
function loadedIssue(files: ClientFiles) {
  if (packaged) return;
  let inputs;
  try {
    inputs = inputDigest(sourceRoot);
  } catch {
    // Unreadable sources confirm no build.
  }
  return servedIssue(files, inputs);
}

export async function startWeb(d: Dispatcher, listen: string) {
  const [host, port] = listen.split(":"),
    origin = "http://" + listen;
  const trusted = trustedListener(listen, process.env.AEOLUS_TRUST_TAILSCALE);
  delete process.env.AEOLUS_TRUST_TAILSCALE;
  const { files, unbuilt } = webFiles(sourceRoot, {
    trusted,
    language: d.cfg.ui?.language,
  });
  // The license belongs to the daemon and not to the build.
  const client = new Map(
    Array.from(files, ([name, { body }]) => [name, body] as const).filter(
      ([name]) => name !== "/license",
    ),
  );
  const running: WebListener = {
    status: {
      enabled: true,
      listen,
      authentication: trusted ? "trusted" : "token",
      files: [...client.keys()],
    },
    client: loadedIssue(client),
  };
  if (running.client)
    console.error(
      "The browser client " +
        issues[running.client] +
        ". Run aeolus daemon restart to build it.",
    );
  const devices = trusted ? undefined : webDevices(home, secret(), listen),
    dispatch = application(d, false, () => running),
    state = browserState(d);
  const allowed = (peer?: string) =>
    !trusted || (!!peer && tailnet.check(peer));
  let full: { revision: string; raw?: Buffer; compact?: Buffer } | undefined;
  const server = createServer((req, res) => {
    const path = req.url ?? "";
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; connect-src 'self' ws://" +
        listen +
        "; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    );
    function reject(code: number) {
      res.writeHead(code);
      res.end();
    }
    if (
      !allowed(req.socket.remoteAddress) ||
      req.headers.host !== listen ||
      (req.headers.origin !== undefined && req.headers.origin !== origin)
    )
      return reject(403);
    if (!path.startsWith("/v1/")) {
      const file = req.method === "GET" && (files.get(path) ?? unbuilt);
      if (!file) return reject(404);
      if (file === unbuilt) res.statusCode = 503;
      if (file.immutable)
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      // Each public file is compressed once and then kept.
      return send(req, res, file.type, file.body, 9);
    }
    const bearer = req.headers.authorization ?? "";
    const user = bearer.startsWith("Bearer ")
      ? devices?.authenticate(bearer.slice(7), req.headers.cookie)
      : undefined;
    if (devices && !user) return reject(401);
    if (
      req.method === "POST" &&
      (req.headers.origin !== origin ||
        req.headers["content-type"] !== "application/json")
    )
      return reject(403);
    if (path === "/v1/web/devices") {
      if (!user || !devices) return reject(404);
      return void deviceRequest(req, res, devices, user);
    }
    const match = /^\/v1\/snapshot(?:\?since=([a-f0-9-]{36}))?$/.exec(path);
    if (match && req.method === "GET") {
      try {
        // A command commits its receipt with its message and an event. Look
        // for receipts first and never wait in between: the state below then
        // has the message of each one, whether or not it was read before.
        const requests = requested(req);
        const receipts = Object.fromEntries(
          requests.flatMap((id) => {
            const receipt = d.db.receipt(id);
            return receipt === undefined ? [] : [[id, receipt]];
          }),
        );
        const data = state(match[1] ?? "");
        res.setHeader("Vary", "X-Aeolus-Text-Refs, X-Aeolus-Requests");
        let body: Buffer;
        if (data.base !== undefined) body = Buffer.from(JSON.stringify(data));
        else {
          if (full?.revision !== data.revision)
            full = { revision: data.revision };
          if (req.headers["x-aeolus-text-refs"] === "1") {
            body = full.compact ??= Buffer.from(
              JSON.stringify({
                revision: data.revision,
                entryTextRefs: 1,
                state: withTextReferences(data.state),
              }),
            );
          } else body = full.raw ??= Buffer.from(JSON.stringify(data));
        }
        if (requests.length) body = withReceipts(body, receipts);
        send(req, res, "application/json", body);
      } catch {
        reject(503);
      }
      return;
    }
    dispatch(req, res);
  });
  server.maxConnections = 96;
  const ws = new WebSocketServer({
    noServer: true,
    maxPayload: 128,
    perMessageDeflate: false,
  });
  server.on("upgrade", (req, socket, head) => {
    if (
      (req.url !== "/events" && req.url !== "/v1/events") ||
      !allowed(req.socket.remoteAddress) ||
      req.headers.host !== listen ||
      req.headers.origin !== origin ||
      req.method !== "GET"
    ) {
      socket.destroy();
      return;
    }
    ws.handleUpgrade(req, socket, head, (client) => {
      const timer = setTimeout(() => client.terminate(), 5000);
      client.on("error", () => client.terminate());
      client.once("close", () => {
        clearTimeout(timer);
        clients.delete(client);
      });
      if (!devices) {
        clearTimeout(timer);
        clients.set(client, { seq: -1, user: "trusted" });
        return;
      }
      client.on("message", (data, binary) => {
        if (binary || clients.has(client)) {
          client.terminate();
          return;
        }
        clearTimeout(timer);
        const user = devices.authenticate(data.toString(), req.headers.cookie);
        if (!user) return client.close(4001);
        clients.set(client, { seq: -1, user });
      });
    });
  });
  const clients = new Map<WebSocket, { seq: number; user: string }>();
  server.listen(+port, host);
  try {
    await once(server, "listening");
  } catch (e) {
    server.close();
    ws.close();
    throw e;
  }
  let ticks = 0;
  const timer = setInterval(() => {
    if (!clients.size) return;
    const seq = d.db.seq(),
      heartbeat = ++ticks % 60 === 0;
    for (const [client, last] of clients) {
      if (devices && !devices.active(last.user)) {
        clients.delete(client);
        client.close(4001);
        continue;
      }
      if (client.bufferedAmount > 4096) {
        client.terminate();
        continue;
      }
      if (seq !== last.seq || heartbeat) {
        client.send(String(seq));
        last.seq = seq;
      }
    }
  }, 250);
  return {
    ...running,
    close() {
      clearInterval(timer);
      for (const client of ws.clients) client.terminate();
      ws.close();
      server.close();
      server.closeAllConnections();
    },
  };
}
