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
import { timingSafeEqual, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { readWebToken } from "../core/web-token.ts";
import type { WebStatus } from "../contracts/environment.ts";
import { join } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { home } from "../core/config.ts";
import { sourceRoot } from "../core/version.ts";
import type { Dispatcher } from "../control/dispatcher.ts";
import { application } from "./http.ts";
import { browserState, withTextReferences } from "./browser-state.ts";

const compress = promisify(gzip);
const compressed = new WeakMap<Buffer, Promise<Buffer>>();
// Share immutable assets and identical full revisions across readers. Let
// obsolete revisions go and keep compression off the dispatcher's thread.
function send(
  req: IncomingMessage,
  res: ServerResponse,
  type: string,
  raw: Buffer,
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
    packed = compress(raw, { level: 2 }).catch(() => raw);
    compressed.set(raw, packed);
  }
  void packed.then(finish);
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
  return (token: string) =>
    /^[a-f0-9]{64}$/.test(token) &&
    timingSafeEqual(Buffer.from(token), Buffer.from(value));
}
export async function startWeb(d: Dispatcher, listen: string) {
  const [host, port] = listen.split(":"),
    origin = "http://" + listen;
  const trusted = trustedListener(listen, process.env.AEOLUS_TRUST_TAILSCALE);
  delete process.env.AEOLUS_TRUST_TAILSCALE;
  const authorized = trusted ? undefined : secret(),
    dispatch = application(d),
    state = browserState(d);
  const assets = new Map<string, [string, Buffer]>();
  function asset(path: string, type: string, source: string) {
    assets.set(path, [
      type + "; charset=utf-8",
      readFileSync(join(sourceRoot, source)),
    ]);
  }
  asset("/license", "text/plain", "LICENSE");
  asset("/mark.svg", "image/svg+xml", "web/mark.svg");
  for (const name of ["geist", "mono"]) {
    const file = name + ".woff2";
    assets.set("/" + file, [
      "font/woff2",
      readFileSync(join(sourceRoot, "web", file)),
    ]);
  }
  for (const name of ["geist", "mono", "lucide"]) {
    const file = name + "-license.txt";
    asset("/" + file, "text/plain", "web/" + file);
  }
  asset("/zh-CN.json", "application/json", "ui/zh-CN.json");
  assets.set("/marked.js", [
    "text/javascript; charset=utf-8",
    readFileSync(new URL(import.meta.resolve("marked"))),
  ]);
  for (const file of [
    "index.html",
    "style.css",
    "app.js",
    "access.js",
    "model.js",
    "render.js",
    "icons.js",
    "workspace.js",
    "workspace.css",
    "panels.js",
    "progress.js",
  ]) {
    asset(
      file === "index.html" ? "/" : "/" + file,
      file.endsWith(".html")
        ? "text/html"
        : file.endsWith(".css")
          ? "text/css"
          : "text/javascript",
      "web/" + file,
    );
  }
  if (trusted) {
    const [type, html] = assets.get("/")!;
    assets.set("/", [
      type,
      Buffer.from(html.toString().replace("<html ", "<html data-tailnet ")),
    ]);
  }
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
    const file = assets.get(path);
    if (file && req.method === "GET") {
      return send(req, res, file[0], file[1]);
    }
    if (!path.startsWith("/v1/")) return reject(404);
    const bearer = req.headers.authorization ?? "";
    if (
      authorized &&
      (!bearer.startsWith("Bearer ") || !authorized(bearer.slice(7)))
    )
      return reject(401);
    if (
      req.method === "POST" &&
      (req.headers.origin !== origin ||
        req.headers["content-type"] !== "application/json")
    )
      return reject(403);
    const match = /^\/v1\/snapshot(?:\?since=([a-f0-9-]{36}))?$/.exec(path);
    if (match && req.method === "GET") {
      try {
        const data = state(match[1] ?? "");
        res.setHeader("Vary", "X-Aeolus-Text-Refs");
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
      req.url !== "/events" ||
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
      if (!authorized) {
        clearTimeout(timer);
        clients.set(client, -1);
        return;
      }
      client.on("message", (data, binary) => {
        if (binary || clients.has(client) || !authorized(data.toString())) {
          client.terminate();
          return;
        }
        clearTimeout(timer);
        clients.set(client, -1);
      });
    });
  });
  const clients = new Map<WebSocket, number>();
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
      if (client.bufferedAmount > 4096) {
        client.terminate();
        continue;
      }
      if (seq !== last || heartbeat) {
        client.send(String(seq));
        clients.set(client, seq);
      }
    }
  }, 250);
  return {
    status: {
      enabled: true,
      listen,
      authentication: trusted ? "trusted" : "token",
    } satisfies WebStatus,
    close() {
      clearInterval(timer);
      for (const client of ws.clients) client.terminate();
      ws.close();
      server.close();
      server.closeAllConnections();
    },
  };
}
