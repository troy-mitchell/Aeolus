// Serve a web export under the rules of src/server/web.ts: the same
// headers, compression and origin. With a daemon behind it, the exported app
// connects to this address as to a listener.
import { createServer, request } from "node:http";
import { connect } from "node:net";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { gzipSync } from "node:zlib";
import { once } from "node:events";

const types = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  svg: "image/svg+xml",
  txt: "text/plain; charset=utf-8",
  woff2: "font/woff2",
};

/**
 * @param {string} dir The output of `expo export --platform web`
 * @param {string} [daemon] host:port of a running listener
 * @param {object} [options]
 * @param {string} [options.host] An address that the browser resolves to this
 *   computer. Unlike a loopback address it is no secure origin.
 * @param {string} [options.signedIn] The daemon's token. The page then sees a
 *   listener without sign-in, like the one for a trusted tailnet.
 */
export async function serveExport(
  dir,
  daemon,
  { host: name = "127.0.0.1", signedIn } = {},
) {
  const assets = new Map();
  for (const entry of readdirSync(dir, { recursive: true })) {
    const path = join(dir, entry);
    if (!statSync(path).isFile()) continue;
    const file = "/" + relative(dir, path);
    const page = file === "/index.html";
    let raw = readFileSync(path);
    if (page && signedIn)
      raw = Buffer.from(
        raw.toString().replace("<html ", "<html data-tailnet "),
      );
    assets.set(page ? "/" : file, {
      type: types[file.split(".").at(-1)] ?? "application/octet-stream",
      body: gzipSync(raw, { level: 2 }),
      raw: raw.length,
    });
  }
  let listen;
  const server = createServer((req, res) => {
    const file = assets.get(req.url);
    if (file) {
      res.writeHead(200, {
        "Content-Type": file.type,
        "Content-Encoding": "gzip",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy":
          "default-src 'self'; connect-src 'self' ws://" +
          listen +
          "; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      });
      return res.end(file.body);
    }
    if (!daemon || !/^\/(v1\/|license$|\w+-license\.txt$)/.test(req.url))
      return res.writeHead(404).end();
    const [host, port] = daemon.split(":");
    const headers = { ...req.headers, host: daemon };
    if (headers.origin) headers.origin = "http://" + daemon;
    if (signedIn) headers.authorization ??= "Bearer " + signedIn;
    const forward = request(
      { host, port, path: req.url, method: req.method, headers },
      async (answer) => {
        res.writeHead(answer.statusCode, answer.headers);
        res.flushHeaders();
        await served.beforeBody?.(req.url);
        answer.pipe(res);
      },
    );
    forward.on("error", () => res.destroy());
    req.pipe(forward);
  });
  server.on("upgrade", (req, socket) => {
    if (!daemon) return socket.destroy();
    const [host, port] = daemon.split(":");
    const upstream = connect(Number(port), host);
    const lines = ["GET " + req.url + " HTTP/1.1"];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i];
      const value =
        { host: daemon, origin: "http://" + daemon }[name.toLowerCase()] ??
        req.rawHeaders[i + 1];
      lines.push(name + ": " + value);
    }
    upstream.write(lines.join("\r\n") + "\r\n\r\n");
    // The page sends no token, so send it in a frame of this server.
    if (signedIn)
      upstream.once("data", () =>
        upstream.write(
          Buffer.concat([
            Buffer.from([0x81, 0x80 | signedIn.length, 0, 0, 0, 0]),
            Buffer.from(signedIn),
          ]),
        ),
      );
    upstream.pipe(socket).pipe(upstream);
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  listen = name + ":" + server.address().port;
  const served = {
    listen,
    /**
     * Awaited after the headers and before the body of a forwarded answer.
     * @type {((url: string) => unknown) | undefined}
     */
    beforeBody: undefined,
    /** Bytes of the first load: before and after compression. */
    size: [...assets.values()].reduce(
      (sum, a) => ({ raw: sum.raw + a.raw, gzip: sum.gzip + a.body.length }),
      { raw: 0, gzip: 0 },
    ),
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
  return served;
}
