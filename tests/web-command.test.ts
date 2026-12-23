import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer, type Server, type Socket } from "node:net";
import {
  createServer as createHttpServer,
  type RequestListener,
} from "node:http";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { inputDigest } from "../src/core/web-client.ts";
import { versionInfo } from "../src/core/version.ts";
import { servedIssue } from "../src/modules/environment/web-client.ts";
import { webFiles } from "../src/server/web-files.ts";
import { freeAddress } from "./client-fixture.ts";
import { setup } from "./fixture.ts";
import { checkout } from "./web-checkout.ts";

function commands(dir: string, root = resolve(".")) {
  return (status: number, ...args: string[]) => {
    const r = spawnSync(process.execPath, [root + "/bin/aeolus", ...args], {
      cwd: dir,
      env: {
        HOME: dir,
        PATH: dir,
        AEOLUS_CONFIG: dir + "/config/config.json",
        AEOLUS_HOME: dir + "/state",
      },
      encoding: "utf8",
      timeout: 10000,
    });
    assert.equal(r.status, status, r.stderr + r.stdout);
    return r.stdout + r.stderr;
  };
}

test("web commands distinguish pending settings, private listener and disabled service without exposing tokens", async (t) => {
  const f = await setup();
  t.after(f.close);
  const cli = commands(f.dir);
  const file = f.dir + "/config/config.json",
    tokenFile = f.dir + "/state/web.token";
  const status = () => JSON.parse(cli(0, "web", "status", "--json"));
  assert.match(cli(0, "--help"), /setup.*architect[^]*web enable[^]*pi login/);
  assert.deepEqual(status(), {
    active: { enabled: false },
    configured: { enabled: false },
    restartRequired: false,
    daemon: { state: "running", ...versionInfo() },
    client: { state: "off", reason: "The daemon has no browser listener." },
  });
  const guard = createServer();
  guard.listen(0, "127.0.0.1");
  await once(guard, "listening");
  t.after(() => guard.close());
  const listen = "127.0.0.1:" + (guard.address() as { port: number }).port;
  const original = readFileSync(file, "utf8");
  assert.match(
    cli(1, "web", "enable", "0.0.0.0:8769"),
    /Invalid configuration/,
  );
  assert.match(cli(1, "web", "enable", listen), /occupied/);
  const plan = f.dir + "/web-plan.json";
  writeFileSync(plan, JSON.stringify({ web: { enabled: true, listen } }));
  assert.match(cli(1, "setup", "--from", plan, "--check"), /occupied/);
  assert.match(cli(1, "setup", "--from", plan), /occupied/);
  assert.equal(readFileSync(file, "utf8"), original);
  writeFileSync(
    file,
    JSON.stringify({ ...JSON.parse(original), web: { enabled: true, listen } }),
  );
  const check = JSON.parse(cli(1, "doctor", "--json"));
  assert(
    check.checks.some(
      (c: any) => c.id === "web.listener" && c.issue === "occupied",
    ),
  );
  assert(!JSON.stringify(check).includes(listen));
  writeFileSync(file, original);
  guard.close();
  await once(guard, "close");
  cli(0, "setup", "--from", plan, "--check");
  assert.equal(readFileSync(file, "utf8"), original);
  cli(0, "web", "enable", listen);
  assert.equal(status().restartRequired, true);
  assert.equal(existsSync(tokenFile), false);
  await f.restart();
  const token = readFileSync(tokenFile, "utf8").trim();
  assert.deepEqual(status().active, {
    enabled: true,
    listen,
    authentication: "token",
  });
  assert.equal(status().restartRequired, false);
  assert(!cli(0, "web", "status").includes(token));
  assert(!cli(0, "doctor", "--json").includes(token));
  cli(0, "web", "enable", listen);
  assert.match(cli(0, "setup", "--from", plan), /up to date/);
  // Disabling a service remains possible after the Fast configuration is lost.
  writeFileSync(
    file,
    JSON.stringify({
      web: { enabled: true, listen },
      ui: { language: "zh-CN" },
    }),
  );
  cli(0, "web", "disable");
  assert.equal(status().restartRequired, true);
  assert.equal(status().active.enabled, true);
  await f.restart();
  assert.equal(status().active.enabled, false);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).ui.language, "zh-CN");
  assert.equal(readFileSync(tokenFile, "utf8").trim(), token);
});

test("enable and doctor reject a malformed token without replacing it", async (t) => {
  const f = await setup();
  t.after(f.close);
  const cli = commands(f.dir);
  const token = f.dir + "/state/web.token";
  writeFileSync(token, "private-value", { mode: 0o600 });
  const error = cli(1, "web", "enable");
  assert.match(error, /Invalid web.token/);
  assert(!error.includes("private-value"));
  const plan = f.dir + "/web-plan.json";
  writeFileSync(plan, JSON.stringify({ web: { enabled: true } }));
  const preview = cli(1, "setup", "--from", plan, "--check");
  assert.match(preview, /Invalid web.token/);
  assert(!preview.includes("private-value"));
  const file = f.dir + "/config/config.json";
  writeFileSync(
    file,
    JSON.stringify({
      ...JSON.parse(readFileSync(file, "utf8")),
      web: { enabled: true },
    }),
  );
  const result = JSON.parse(cli(1, "doctor", "--json"));
  assert(
    result.checks.some((c: any) => c.id === "web" && c.issue === "invalid"),
  );
  assert.equal(readFileSync(token, "utf8"), "private-value");
});

test(
  "web status judges the client that the listener really serves",
  { timeout: 60000 },
  async (t) => {
    const dir = mkdtempSync("/tmp/ae-status-");
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const source = checkout(dir);
    const listen = await freeAddress(),
      address = "http://" + listen;
    // The daemon alone never builds, so each state is written by hand.
    const build = () =>
      assert.equal(spawnSync(dir + "/scripts/build-web.sh").status, 0);
    const f = await setup({ web: { enabled: true, listen } }, process.env, {
      root: dir,
      report() {},
    });
    t.after(f.close);
    const cli = commands(f.dir, dir);
    const token = readFileSync(f.dir + "/state/web.token", "utf8").trim();
    function client(state: string, action?: string) {
      const json = cli(0, "web", "status", "--json");
      const text = cli(0, "web", "status");
      const report = JSON.parse(json);
      assert.equal(report.client.state, state, json);
      assert.equal(report.client.action, action, json);
      assert.equal(!report.client.reason, state === "current", json);
      assert.equal(report.address, address);
      assert.deepEqual(report.active, {
        enabled: true,
        listen,
        authentication: "token",
      });
      assert.deepEqual(report.daemon, {
        state: "running",
        ...versionInfo(dir),
      });
      assert.equal(report.restartRequired, false);
      assert.match(text, new RegExp("^Client      " + state + "\\b", "m"));
      assert(text.includes("Active      " + address + " (token)"));
      assert(text.includes("Daemon      " + versionInfo(dir).version));
      if (action) assert(text.includes("Run " + action + "."));
      for (const secret of [token, f.dir, dir])
        assert(!(json + text).includes(secret), secret);
      return report.client.build;
    }
    const restart = "aeolus daemon restart";
    client("missing", restart);
    build();
    // A file on disk is not a file that the daemon serves.
    client("missing", restart);
    await f.restart();
    const inputs = inputDigest(dir);
    assert.equal(client("current"), inputs);

    // Losing the files afterwards changes nothing for a browser.
    rmSync(join(dir, "web"), { recursive: true });
    assert.equal(client("current"), inputs);
    source.change();
    assert.equal(client("outdated", restart), inputs);
    build();
    assert.equal(client("restart", restart), inputs);
    await f.restart();
    assert.equal(client("current"), inputDigest(dir));

    // A trusted listener marks its page. That is no damage.
    const { files } = webFiles(dir, { trusted: true });
    const loaded = new Map(
      Array.from(files, ([name, { body }]) => [name, body] as const),
    );
    loaded.delete("/license");
    assert.match(String(loaded.get("/")), /data-tailnet/);
    assert.equal(servedIssue(loaded, inputDigest(dir)), undefined);

    // The page counts, and so does each file of the build.
    const page = String(source.read("web/index.html"));
    const damage: Record<string, () => void> = {
      "a lost script": () => rmSync(join(dir, "web" + source.script())),
      "an empty script": () =>
        writeFileSync(join(dir, "web" + source.script()), ""),
      "another script": () =>
        writeFileSync(join(dir, "web" + source.script()), "alert(1)"),
      "a lost style": () => rmSync(join(dir, "web/page.css")),
      "a font that no page names": () =>
        writeFileSync(join(dir, "web/font.woff2"), "wOF"),
      "a page without a script": () =>
        writeFileSync(join(dir, "web/index.html"), page.split("<script")[0]),
    };
    for (const [name, change] of Object.entries(damage)) {
      rmSync(join(dir, "web"), { recursive: true });
      build();
      await f.restart(change);
      const report = client("damaged", restart);
      assert.equal(report, inputDigest(dir), name);
    }
    // Repairing the files does not repair what the daemon loaded.
    rmSync(join(dir, "web"), { recursive: true });
    build();
    client("damaged", restart);
  },
);

test(
  "web status recognizes a stopped daemon, another service and a silent one",
  { timeout: 90000 },
  async (t) => {
    const dir = mkdtempSync("/tmp/ae-status-");
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(dir + "/config");
    mkdirSync(dir + "/state", { mode: 0o700 });
    const listen = await freeAddress();
    writeFileSync(
      dir + "/config/config.json",
      JSON.stringify({ web: { enabled: true, listen } }),
    );
    const token = "ab".repeat(32);
    writeFileSync(dir + "/state/web.token", token, { mode: 0o600 });
    async function open(server: Server, at: string | number) {
      if (typeof at === "number") server.listen(at, "127.0.0.1");
      else server.listen(at);
      await once(server, "listening");
      const sockets = new Set<Socket>();
      server.on("connection", (socket) =>
        sockets.add(socket.on("error", () => {})),
      );
      const close = async () => {
        for (const socket of sockets) socket.destroy();
        if (!server.listening) return;
        server.close();
        await once(server, "close");
      };
      t.after(close);
      return close;
    }
    async function status() {
      const run = (...args: string[]) => {
        const child = spawn(
          process.execPath,
          [resolve("bin/aeolus"), "web", "status", ...args],
          {
            env: {
              HOME: dir,
              PATH: dir,
              AEOLUS_CONFIG: dir + "/config/config.json",
              AEOLUS_HOME: dir + "/state",
            },
          },
        );
        let output = "";
        for (const stream of [child.stdout, child.stderr])
          stream.setEncoding("utf8").on("data", (s) => (output += s));
        return once(child, "close").then(([code]) => {
          assert.equal(code, 0, output);
          assert(!output.includes(token));
          assert.doesNotMatch(output, /foreign-text/);
          return output;
        });
      };
      const [json, text] = await Promise.all([run("--json"), run()]);
      const report = JSON.parse(json);
      assert(text.includes(report.client.reason), text);
      assert.equal(report.address, "http://" + listen);
      return report;
    }
    const port = +listen.split(":")[1];

    let report = await status();
    assert.equal(report.active, "stopped");
    assert.deepEqual(report.daemon, { state: "stopped" });
    assert.equal(report.client.state, "stopped");
    assert.equal(report.client.action, "aeolus daemon start");

    // Another service has the address. It learns no credential.
    const seen: string[] = [];
    const other: RequestListener = (req, res) => {
      seen.push(req.url + JSON.stringify(req.rawHeaders));
      res.setHeader("Content-Type", "text/html");
      res.end(
        '<html data="foreign-text"><script src="/foreign-text.js"></script>',
      );
    };
    let close = await open(createHttpServer(other), port);
    report = await status();
    assert.equal(report.active, "stopped");
    assert.equal(report.client.state, "foreign");
    assert.equal(report.client.action, "aeolus setup web");

    // The same, although a daemon claims to listen there.
    let web: object = {
      enabled: true,
      listen,
      authentication: "token",
    };
    await open(
      createHttpServer((req, res) =>
        res.end(
          JSON.stringify(
            req.url === "/v1/health"
              ? { ok: true, version: "1.2.3", commit: "abc1234", dirty: false }
              : req.url === "/v1/web/status"
                ? web
                : { error: "not found" },
          ),
        ),
      ),
      dir + "/state/aeolusd.sock",
    );
    report = await status();
    assert.equal(report.client.state, "foreign");
    assert.deepEqual(report.active, web);
    assert.deepEqual(report.daemon, {
      state: "running",
      version: "1.2.3",
      commit: "abc1234",
      dirty: false,
    });
    assert.equal(seen.length, 4);
    assert(seen.every((request) => request.startsWith("/[")));
    assert.doesNotMatch(seen.join(), /authorization|cookie/i);
    assert(!seen.join().includes(token));
    // An older daemon cannot tell where it listens.
    web = { error: "not found" };
    report = await status();
    assert.equal(report.active, "unknown");
    assert.equal(report.client.state, "foreign");
    web = { enabled: true, listen, authentication: "token" };
    await close();

    report = await status();
    assert.equal(report.client.state, "unreachable");
    assert.match(report.client.reason, /Nothing listens/);

    // Something that speaks another protocol.
    close = await open(
      createServer((socket) => socket.end("SSH-2.0-foreign-text\r\n")),
      port,
    );
    assert.equal((await status()).client.state, "foreign");
    await close();

    // Neither silence nor an answer without an end blocks the command.
    close = await open(createServer(), port);
    report = await status();
    assert.equal(report.client.state, "unreachable");
    assert.match(report.client.reason, /in time/);
    await close();
    close = await open(
      createHttpServer((_, res) => {
        const timer = setInterval(() => res.write("foreign-text "), 50);
        res.on("close", () => clearInterval(timer));
      }),
      port,
    );
    report = await status();
    assert.equal(report.client.state, "unreachable");
    assert.match(report.client.reason, /in time/);
    await close();
  },
);
