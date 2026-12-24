import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { request } from "node:http";
import { once } from "node:events";
import fs, {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { WebSocket } from "ws";
import {
  clientIssue,
  configuration,
  filesDigest,
  inputDigest,
  outputDigest,
  recordBuild,
} from "../src/core/web-client.ts";
import { webFiles } from "../src/server/web-files.ts";
import { freeAddress } from "./client-fixture.ts";
import { setup } from "./fixture.ts";

const hash = "00e8ef5c207103ef564c0ddc61be3db7";
const script = `/_expo/static/js/web/index-${hash}.js`;
const code = "console.log('client');\n".repeat(100);
const html = `<!doctype html>\n<html lang="en"><script src="${script}" defer></script></html>\n`;
const build = {
  "index.html": html,
  [script.slice(1)]: code,
  "_expo/static/js/web/loader.js": "unhashed",
  "assets/a b.png": "image",
  "page.css": "body{}",
  "mark.svg": "<svg/>",
  "geist.woff2": "wOF2" + "x".repeat(2000),
  "geist-license.txt": "font license",
  "data.bin": "unknown",
};

function directory(t: TestContext) {
  // The path itself must not influence a build.
  const dir = mkdtempSync(join(tmpdir(), "ae web-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function write(root: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
}
/** The smallest tree that has every kind of input. */
const sources = {
  "package.json": '{"version":"1.2.3","scripts":{}}',
  "client/model.js": "1",
  "client/AGENTS.md": "not an input",
  "ui/zh-CN.json": "{}",
  "ui/AGENTS.md": "not an input",
  "app/src/App.tsx": "2",
  "app/src/ui/Text.tsx": "3",
  "app/public/index.html": "4",
  ...Object.fromEntries(configuration.map((name) => ["app/" + name, name])),
};
function record(root: string) {
  const inputs = inputDigest(root),
    outputs = outputDigest(join(root, "web"));
  write(root, { "web/build.json": JSON.stringify({ inputs, outputs }) });
}

test("the digest names contents, not their order, times or place", (t) => {
  const [first, second] = [directory(t), directory(t)];
  write(first, sources);
  write(second, Object.fromEntries(Object.entries(sources).reverse()));
  for (const name of Object.keys(sources)) utimesSync(join(second, name), 1, 1);
  const digest = inputDigest(first);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(inputDigest(second), digest);
  // Node happens to sort a directory. Nothing promises that.
  const list = fs.readdirSync as (...args: unknown[]) => unknown[];
  const reversed = t.mock.method(fs, "readdirSync", (...args: unknown[]) =>
    list(...args).reverse(),
  );
  syncBuiltinESMExports();
  try {
    assert.equal(inputDigest(second), digest);
    assert(reversed.mock.callCount() > 0);
  } finally {
    reversed.mock.restore();
    syncBuiltinESMExports();
  }

  // What does not reach the browser does not make a build outdated.
  write(second, {
    "client/AGENTS.md": "changed",
    "app/AGENTS.md": "new",
    "app/tests/web.mjs": "new",
    "app/node_modules/react/index.js": "new",
    "package.json": '{"version":"1.2.3","scripts":{"test":"other"}}',
  });
  assert.equal(inputDigest(second), digest);

  const changes: Record<string, string>[] = Object.keys(sources)
    .filter((name) => !name.endsWith(".md") && name !== "package.json")
    .map((name) => ({ [name]: "changed" }));
  changes.push(
    { "package.json": '{"version":"1.2.4"}' },
    { "app/src/ui/Added.tsx": "" },
    { "app/public/added/file": "" },
    { "client/added.js": "" },
    // The same bytes, divided in another way.
    { "app/src/App.tsx": "", "app/src/ui/Text.tsx": "23" },
  );
  const seen = new Set([digest]);
  for (const change of changes) {
    const copy = directory(t);
    write(copy, { ...sources, ...change });
    const changed = inputDigest(copy);
    assert(!seen.has(changed), Object.keys(change).join());
    seen.add(changed);
  }
});

test("every configuration file of the app is an input", () => {
  const present = readdirSync("app", { withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && /\.(js|json|ts|yaml)$/.test(entry.name),
    )
    .map((entry) => entry.name)
    .filter((name) => name !== "expo-env.d.ts");
  assert.deepEqual(present.sort(), [...configuration].sort());
  assert.match(inputDigest(resolve(".")), /^[a-f0-9]{64}$/);
});

test("a checkout knows a missing and an outdated client", (t) => {
  const root = directory(t);
  write(root, sources);
  assert.equal(clientIssue(root), "missing");
  write(root, { "web/index.html": html });
  assert.equal(clientIssue(root), "outdated");
  record(root);
  assert.equal(clientIssue(root), undefined);
  write(root, { "app/src/App.tsx": "changed" });
  assert.equal(clientIssue(root), "outdated");
  for (const broken of ["", "null", "{}", '{"inputs":null}']) {
    write(root, { "web/build.json": broken });
    assert.equal(clientIssue(root), "outdated", broken);
  }
  // A build from before the second digest could have lost a file.
  const inputs = inputDigest(root);
  write(root, { "web/build.json": JSON.stringify({ inputs }) });
  assert.equal(clientIssue(root), "outdated");
  // A copy without the sources cannot confirm its build.
  record(root);
  rmSync(join(root, "app"), { recursive: true });
  assert.equal(clientIssue(root), "outdated");
});

test("a checkout notices each change to the files of its client", (t) => {
  const root = directory(t),
    web = join(root, "web");
  write(root, sources);
  const changes: Record<string, () => void> = {
    "a changed page": () => write(web, { "index.html": html + " " }),
    "a shorter script": () => write(web, { [script.slice(1)]: "" }),
    "a missing script": () => rmSync(join(web, script)),
    "a renamed file": () =>
      renameSync(join(web, "mark.svg"), join(web, "mark2.svg")),
    "a link in place of a file": () => {
      rmSync(join(web, "page.css"));
      symlinkSync(join(root, "app/index.ts"), join(web, "page.css"));
    },
    "an added file": () => write(web, { "assets/new.png": "" }),
  };
  for (const [name, change] of Object.entries(changes)) {
    rmSync(web, { recursive: true, force: true });
    write(web, build);
    record(root);
    // Neither the time of a file nor an empty directory reaches a browser.
    utimesSync(join(web, "index.html"), 1, 1);
    mkdirSync(join(web, "empty"));
    assert.equal(clientIssue(root), undefined);
    change();
    assert.equal(clientIssue(root), "damaged", name);
    // Building again also covers this, so the sources come first.
    write(root, { "client/model.js": name });
    assert.equal(clientIssue(root), "outdated");
  }
});

test("only a complete export of unchanged sources gets a record", (t) => {
  const root = directory(t),
    web = join(root, "export");
  write(root, { ...sources, "app/public/fonts/a b.woff2": "font" });
  const inputs = inputDigest(root);
  assert.equal(recordBuild(root, web, inputs), "incomplete: index.html");
  write(web, { "index.html": "<html>", [script.slice(1)]: code });
  assert.equal(recordBuild(root, web, inputs), "incomplete: a script");
  write(web, { "index.html": html });
  assert.equal(recordBuild(root, web, inputs), "incomplete: fonts/a b.woff2");
  write(web, { "fonts/a b.woff2": "fon" });
  assert.equal(recordBuild(root, web, inputs), "incomplete: fonts/a b.woff2");
  write(web, { "fonts/a b.woff2": "font", [script.slice(1)]: "" });
  assert.equal(
    recordBuild(root, web, inputs),
    "incomplete: " + script.slice(1),
  );
  write(web, { [script.slice(1)]: code });
  assert.equal(recordBuild(root, web, "0".repeat(64)), "changed");
  assert(!readdirSync(web).includes("build.json"));

  assert.equal(recordBuild(root, web, inputs), undefined);
  const outputs = outputDigest(web);
  assert.deepEqual(JSON.parse(readFileSync(join(web, "build.json"), "utf8")), {
    inputs,
    outputs,
  });
  // The daemon can compare what it holds, in any order, without the disk.
  const loaded = new Map(
    ["index.html", "build.json", script.slice(1), "fonts/a b.woff2"].map(
      (name) => [name, readFileSync(join(web, name))],
    ),
  );
  assert.equal(filesDigest(loaded), outputs);
  loaded.set("index.html", Buffer.from(html + " "));
  assert.notEqual(filesDigest(loaded), outputs);
  // A checkout of another version can take a source away meanwhile.
  rmSync(join(root, "app/index.ts"));
  assert.equal(recordBuild(root, web, inputs), "changed");
});

test("the static map has exactly the files of the build", (t) => {
  const root = directory(t);
  write(root, { LICENSE: "license", secret: "private" });
  write(join(root, "web"), { ...build, license: "shadow" });
  symlinkSync(join(root, "secret"), join(root, "web/link.txt"));
  const { files, unbuilt } = webFiles(root);
  assert.equal(unbuilt, undefined);
  const types = Object.fromEntries(
    [...files].map(([name, file]) => [name, file.type]),
  );
  assert.deepEqual(types, {
    "/": "text/html; charset=utf-8",
    [script]: "text/javascript; charset=utf-8",
    "/_expo/static/js/web/loader.js": "text/javascript; charset=utf-8",
    "/assets/a%20b.png": "image/png",
    "/page.css": "text/css; charset=utf-8",
    "/mark.svg": "image/svg+xml; charset=utf-8",
    "/geist.woff2": "font/woff2",
    "/geist-license.txt": "text/plain; charset=utf-8",
    "/data.bin": "application/octet-stream",
    "/license": "text/plain; charset=utf-8",
  });
  assert.equal(files.get("/license")!.body.toString(), "license");
  // Only a name that changes with the content may stay in a browser's cache.
  assert.deepEqual(
    [...files].filter(([, file]) => file.immutable).map(([name]) => name),
    [script],
  );
  assert.equal(files.get("/")!.body.toString(), html);
  assert.equal(
    webFiles(root, { trusted: true }).files.get("/")!.body.toString(),
    html.replace("<html ", "<html data-tailnet "),
  );
});

test("the page of the app accepts the tailnet mark", () => {
  assert.match(readFileSync("app/public/index.html", "utf8"), /<html /);
});

test(
  "a checkout serves its client only after a build and reports an outdated one",
  { timeout: 40000 },
  async (t) => {
    const root = directory(t);
    for (const name of [
      "bin",
      "src",
      "client",
      "ui",
      "package.json",
      "LICENSE",
    ])
      cpSync(name, join(root, name), { recursive: true });
    for (const name of ["src", "public", ...configuration])
      cpSync("app/" + name, join(root, "app", name), { recursive: true });
    symlinkSync(resolve("node_modules"), join(root, "node_modules"));

    const listen = await freeAddress(),
      origin = "http://" + listen;
    let log = "";
    const f = await setup(
      { web: { enabled: true, listen }, ui: { language: "zh-CN" } },
      process.env,
      { root, report: (text) => (log += text) },
    );
    t.after(f.close);
    const token = readFileSync(f.dir + "/state/web.token", "utf8").trim();
    const headers = { authorization: "Bearer " + token };
    // fetch() would resolve the dots of a path before sending it.
    async function get(path: string, extra = {}, method = "GET") {
      const [host, port] = listen.split(":");
      const req = request({
        host,
        port,
        method,
        path,
        headers: extra,
        agent: false,
      });
      req.end();
      const [res] = await once(req, "response");
      const chunks: Buffer[] = [];
      for await (const chunk of res) chunks.push(chunk);
      return {
        status: res.statusCode as number,
        headers: res.headers as Record<string, string | undefined>,
        body: Buffer.concat(chunks),
      };
    }
    const policy =
      `default-src 'self'; connect-src 'self' ws://${listen}; object-src 'none'; ` +
      "base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
    function guarded(res: Awaited<ReturnType<typeof get>>, cache = "no-store") {
      assert.equal(res.headers["content-security-policy"], policy);
      assert.equal(res.headers["x-content-type-options"], "nosniff");
      assert.equal(res.headers["referrer-policy"], "no-referrer");
      assert.equal(res.headers["cache-control"], cache);
    }
    async function working() {
      const snapshot = await get("/v1/snapshot", headers);
      assert.equal(snapshot.status, 200);
      assert.equal((await get("/v1/snapshot")).status, 401);
      const { throughSeq } = JSON.parse(snapshot.body.toString()).state;
      const events = new WebSocket("ws://" + listen + "/events", { origin });
      await once(events, "open");
      events.send(token);
      assert.equal(Number((await once(events, "message"))[0]), throughSeq);
      events.terminate();
    }
    async function check() {
      const local = await f.api("environment");
      const remote = await get("/v1/environment", headers);
      assert.deepEqual(JSON.parse(remote.body.toString()), local);
      assert.equal(local.ready, true);
      assert(!JSON.stringify(local).includes(root));
      return local.checks.find((c: any) => c.id === "web.client");
    }
    const item = (issue: string) => ({
      id: "web.client",
      level: "warning",
      issue,
      action: "aeolus daemon restart",
    });

    // Without a build.
    for (const path of ["/", "/projects", "/client/model.js"]) {
      const page = await get(path);
      assert.equal(page.status, 503);
      guarded(page);
      assert.equal(page.headers["content-type"], "text/html; charset=utf-8");
      const text = page.body.toString();
      assert.match(text, /<html lang="zh-CN">[^]*网页客户端尚未构建/);
      assert.match(text, /<pre>\.\/bin\/aeolus daemon restart<\/pre>/);
      // The policy allows nothing inline, and there is no other file.
      assert.doesNotMatch(text, /<script|<style|<link|style=|src=/);
      assert(!text.includes(root));
    }
    assert.equal((await get("/", {}, "POST")).status, 404);
    assert.equal((await get("/", { host: "other" })).status, 403);
    assert.equal((await get("/", { origin: "http://other" })).status, 403);
    await working();
    // The mobile app can read each notice even before a browser build.
    for (const [path, file] of [
      ["/license", "LICENSE"],
      ["/lucide-license.txt", "app/public/lucide-license.txt"],
      ["/instrument-license.txt", "app/public/instrument-license.txt"],
    ]) {
      const text = await get(path);
      assert.equal(text.status, 200);
      assert.deepEqual(text.body, readFileSync(file));
    }
    assert.deepEqual(await check(), item("missing"));
    assert.match(log, /is not built\. Run aeolus daemon restart/);

    // With one.
    log = "";
    await f.restart(() => {
      write(join(root, "web"), build);
      record(root);
    });
    const page = await get("/", { "accept-encoding": "gzip" });
    assert.equal(page.status, 200);
    guarded(page);
    assert.equal(page.body.toString(), html);
    const file = await get(script, { "accept-encoding": "gzip" });
    guarded(file, "public, max-age=31536000, immutable");
    assert.equal(file.headers["content-encoding"], "gzip");
    assert.equal(file.headers.vary, "Accept-Encoding");
    assert.equal(gunzipSync(file.body).toString(), code);
    const plain = await get(script);
    assert.equal(plain.headers["content-encoding"], undefined);
    assert.equal(plain.body.toString(), code);
    const font = await get("/geist.woff2", { "accept-encoding": "gzip" });
    guarded(font);
    assert.equal(font.headers["content-encoding"], undefined);
    assert.equal(font.headers["content-type"], "font/woff2");
    for (const path of [
      "/projects",
      "/index.html",
      "/client/model.js",
      "/LICENSE",
      "/../LICENSE",
      "/_expo/../../LICENSE",
      "/%2e%2e/LICENSE",
      "//LICENSE",
      "/page.css?v=1",
      "/_expo/",
      "/web.token",
    ]) {
      const refused = await get(path);
      assert.equal(refused.status, 404, path);
      guarded(refused);
      assert.equal(refused.body.length, 0);
    }
    assert.equal((await get(script, { host: "other" })).status, 403);
    await working();
    assert.equal(await check(), undefined);
    assert.doesNotMatch(log, /browser client/);

    // A later change. The daemon keeps what it compared and read at startup.
    write(root, { "app/src/App.tsx": "changed" });
    assert.equal(await check(), undefined);
    log = "";
    await f.restart(() => write(root, { "client/model.js": "changed" }));
    assert.equal((await get("/")).status, 200);
    assert.deepEqual(await check(), item("outdated"));
    assert.match(log, /does not match its sources\. Run aeolus daemon restart/);
    record(root);
    assert.deepEqual(await check(), item("outdated"));

    // The command line describes the next start instead.
    const doctor = () => {
      const { stdout } = spawnSync(
        process.execPath,
        [join(root, "bin/aeolus"), "doctor", "--json"],
        {
          encoding: "utf8",
          env: {
            HOME: f.dir,
            PATH: f.dir,
            AEOLUS_HOME: f.dir + "/state",
            AEOLUS_CONFIG: f.dir + "/config/config.json",
          },
        },
      );
      return JSON.parse(stdout).checks.find((c: any) => c.id === "web.client");
    };
    assert.equal(doctor(), undefined);
    write(root, { "app/src/App.tsx": "changed again" });
    assert.deepEqual(doctor(), item("outdated"));
  },
);
