import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { freeAddress } from "./client-fixture.ts";
import { checkout, eventually } from "./web-checkout.ts";

type Result = { status: number | null; stdout: string; stderr: string };

/** A command line and a daemon that belong to one disposable checkout. */
async function installation(t: TestContext, config: object = {}) {
  const dir = mkdtempSync("/tmp/ae-start-");
  const source = checkout(dir + "/source");
  const listen = await freeAddress(),
    origin = "http://" + listen;
  mkdirSync(dir + "/config");
  const file = dir + "/config/config.json";
  const settings = { web: { enabled: true, listen }, ...config };
  const configure = (value: object) =>
    writeFileSync(file, JSON.stringify(value));
  configure(settings);
  writeFileSync(dir + "/cargo", "#!/bin/sh\necho terminal\n", { mode: 0o700 });
  const env = {
    HOME: dir,
    AEOLUS_HOME: dir + "/state",
    AEOLUS_CONFIG: file,
    PATH: [dir, dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
  };
  function run(...args: string[]) {
    const child = spawn(
      process.execPath,
      [source.root + "/bin/aeolus", ...args],
      { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    const output = { stdout: "", stderr: "" };
    for (const name of ["stdout", "stderr"] as const)
      child[name].setEncoding("utf8").on("data", (s) => (output[name] += s));
    const done = once(child, "close").then(([status]): Result => ({
      status,
      ...output,
    }));
    return { child, output, done };
  }
  async function cli(status: number, ...args: string[]) {
    const result = await run(...args).done;
    assert.equal(result.status, status, result.stderr + result.stdout);
    return result;
  }
  /** Every daemon of this checkout, whether or not it answers. */
  const daemons = () =>
    readdirSync("/proc").filter((pid) => {
      if (!/^\d+$/.test(pid)) return false;
      try {
        const command = readFileSync("/proc/" + pid + "/cmdline", "utf8");
        return command.split("\0").includes(source.root + "/src/daemon.ts");
      } catch {
        return false;
      }
    });
  t.after(async () => {
    source.set("hold", false);
    for (const pid of daemons()) process.kill(+pid, "SIGKILL");
    await eventually(() => !daemons().length, "daemons end");
    rmSync(dir, { recursive: true, force: true });
  });
  const token = () => readFileSync(dir + "/state/web.token", "utf8").trim();
  async function get(path: string, headers = {}) {
    const response = await fetch(origin + path, { headers });
    return {
      status: response.status,
      body: Buffer.from(await response.arrayBuffer()),
    };
  }
  /** What a browser would run, compared with the build on disk. */
  async function serves(expected: { page: Buffer; code: Buffer }) {
    const page = await get("/");
    assert.equal(page.status, 200);
    assert.deepEqual(page.body, expected.page);
    const script = /src="([^"]+)"/.exec(String(page.body))![1];
    assert.deepEqual((await get(script)).body, expected.code);
  }
  return {
    ...source,
    dir,
    listen,
    origin,
    settings,
    configure,
    run,
    cli,
    daemons,
    token,
    get,
    serves,
    built: () => ({
      page: source.read("web/index.html"),
      code: source.read("web" + source.script()),
    }),
    socket: dir + "/state/aeolusd.sock",
    /** The process that owns the state. */
    owner() {
      const db = new DatabaseSync(dir + "/state/state.sqlite", {
        readOnly: true,
      });
      try {
        return db.prepare("SELECT pid FROM owner").get()?.pid as number;
      } finally {
        db.close();
      }
    },
    async client() {
      const { stdout } = await cli(0, "web", "status", "--json");
      return JSON.parse(stdout).client.state;
    },
    api: (path: string, headers = {}) =>
      get("/v1/" + path, { authorization: "Bearer " + token(), ...headers }),
  };
}

async function ended(child: ChildProcess) {
  if (child.exitCode === null && !child.signalCode) await once(child, "exit");
}

test(
  "a start builds a changed client once, and a healthy daemon is left alone",
  { timeout: 90000 },
  async (t) => {
    const f = await installation(t);
    // The build takes longer than the wait for the daemon's health.
    f.set("hold", true);
    const first = f.run("daemon", "start");
    await eventually(() => f.builds() === 1, "the first build");
    assert.match(first.output.stderr, /Building the browser client/);
    await wait(6500);
    assert.equal(first.child.exitCode, null, first.output.stderr);
    assert.deepEqual(f.daemons(), []);
    f.set("hold", false);
    const { status, stdout, stderr } = await first.done;
    assert.equal(status, 0, stderr);
    assert.equal(stdout, "");
    assert.doesNotMatch(stderr, /Warning/);
    const earlier = f.built();
    await f.serves(earlier);
    assert.equal(await f.client(), "current");
    const pid = f.owner();
    assert.deepEqual(f.daemons(), [String(pid)]);

    // A healthy daemon stays, even if its client could be newer.
    f.change();
    for (const args of [["daemon", "start"], ["tui"], []]) {
      const again = await f.cli(0, ...args);
      assert.equal(again.stderr, "");
      assert.equal(again.stdout, args[0] === "daemon" ? "" : "terminal\n");
    }
    assert.equal(f.builds(), 1);
    assert.equal(f.owner(), pid);
    await f.serves(earlier);
    assert.equal(await f.client(), "outdated");

    // The terminal starts a daemon as well.
    await f.cli(0, "daemon", "stop");
    await eventually(() => !f.daemons().length, "the daemon stops");
    const terminal = await f.cli(0, "tui");
    assert.equal(terminal.stdout, "terminal\n");
    assert.match(terminal.stderr, /Building the browser client/);
    assert.equal(f.builds(), 2);
    assert.notDeepEqual(f.built(), earlier);
    await f.serves(f.built());

    // A damaged file is replaced before the daemon loads it.
    const intact = f.built();
    writeFileSync(join(f.root, "web" + f.script()), "");
    assert.match(
      (await f.cli(0, "daemon", "restart")).stderr,
      /Building the browser client/,
    );
    assert.equal(f.builds(), 3);
    assert.deepEqual(f.built(), intact);
    await f.serves(intact);

    // Neither an unchanged client nor a change to the daemon needs a build.
    writeFileSync(join(f.root, "src/unrelated.ts"), "export {};\n");
    await f.cli(0, "daemon", "stop");
    await eventually(() => !f.daemons().length, "the daemon stops");
    assert.equal((await f.cli(0, "daemon", "start")).stderr, "");
    const unchanged = await f.cli(0, "daemon", "restart");
    assert.equal(unchanged.stderr, "");
    assert.equal(f.builds(), 3);

    // The foreground daemon builds before it becomes the daemon.
    await f.cli(0, "daemon", "stop");
    await eventually(() => !f.daemons().length, "the daemon stops");
    f.change();
    f.set("hold", true);
    const foreground = f.run("daemon");
    t.after(() => foreground.child.kill("SIGKILL"));
    await eventually(() => f.builds() === 4, "the foreground build");
    assert.equal(existsSync(f.socket), false);
    f.set("hold", false);
    await eventually(
      () =>
        f.get("/").then(
          ({ status }) => status === 200,
          () => false,
        ),
      "the foreground daemon",
    );
    await f.serves(f.built());
    assert.equal(f.owner(), foreground.child.pid);
    assert.deepEqual(f.daemons(), []);
    // A second one reports the first instead of building for it.
    f.change();
    const second = await f.cli(1, "daemon");
    assert.match(second.stderr, /daemon already running/);
    assert.equal(f.builds(), 4);
    foreground.child.kill("SIGTERM");
    await ended(foreground.child);
    assert.equal(foreground.child.exitCode, 0);
  },
);

test(
  "a disabled browser listener never builds",
  { timeout: 30000 },
  async (t) => {
    const f = await installation(t);
    f.configure({ web: { enabled: false } });
    for (const args of [["daemon", "start"], ["daemon", "restart"], ["tui"]])
      assert.equal((await f.cli(0, ...args)).stderr, "");
    assert.equal(f.daemons().length, 1);
    assert.equal(f.builds(), 0);
    assert.equal(existsSync(join(f.root, "web")), false);
    assert.equal(await f.client(), "off");
  },
);

test(
  "a failed build warns and still starts the daemon",
  { timeout: 40000 },
  async (t) => {
    const f = await installation(t);
    f.set("fail", true);
    const first = await f.cli(0, "daemon", "start");
    assert.match(first.stderr, /Warning: .*could not be built.*without it/);
    assert.match(first.stderr, /Cannot resolve \.\/Missing\.tsx/);
    assert.equal((await f.get("/")).status, 503);
    assert.equal((await f.api("snapshot")).status, 200);
    assert.equal(JSON.parse((await f.cli(0, "status")).stdout).runs.length, 0);
    assert.equal(await f.client(), "missing");
    // Nothing to protect here, so a restart behaves like the first start.
    await f.cli(0, "daemon", "stop");
    await eventually(() => !f.daemons().length, "the daemon stops");
    const stopped = await f.cli(0, "daemon", "restart");
    assert.match(stopped.stderr, /Warning: .*without it/);
    assert.equal((await f.api("snapshot")).status, 200);

    f.set("fail", false);
    await f.cli(0, "daemon", "restart");
    const earlier = f.built();
    await f.serves(earlier);
    await f.cli(0, "daemon", "stop");
    await eventually(() => !f.daemons().length, "the daemon stops");
    f.change();
    f.set("fail", true);
    const later = await f.cli(0, "tui");
    assert.match(later.stderr, /Warning: .*with the earlier one/);
    assert.equal(later.stdout, "terminal\n");
    await f.serves(earlier);
    assert.equal(await f.client(), "outdated");
  },
);

test(
  "a restart serves the changed client and keeps every sign-in",
  { timeout: 40000 },
  async (t) => {
    const f = await installation(t);
    await f.cli(0, "daemon", "start");
    const earlier = f.built(),
      pid = f.owner(),
      token = f.token();
    const remembered = await fetch(f.origin + "/v1/web/devices", {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        origin: f.origin,
        "content-type": "application/json",
      },
      body: '{"action":"remember"}',
    });
    assert.equal(remembered.status, 200);
    const { proof } = (await remembered.json()) as { proof: string };
    const device = {
      authorization: "Bearer " + proof,
      cookie: remembered.headers.get("set-cookie")!.split(";")[0],
    };
    assert.equal((await f.api("snapshot", device)).status, 200);

    f.change();
    f.set("hold", true);
    const restart = f.run("daemon", "restart");
    await eventually(() => f.builds() === 2, "the second build");
    // The build runs in front of a daemon that still works.
    assert.equal(f.owner(), pid);
    await f.serves(earlier);
    assert.equal((await f.api("snapshot")).status, 200);
    f.set("hold", false);
    const { status, stderr } = await restart.done;
    assert.equal(status, 0, stderr);
    assert.match(stderr, /running daemon keeps serving/);

    const later = f.built();
    assert.notDeepEqual(later, earlier);
    await f.serves(later);
    assert.deepEqual(
      JSON.parse(String((await f.get("/build.json")).body)),
      JSON.parse(String(f.read("web/build.json"))),
    );
    assert.equal(f.builds(), 2);
    assert.notEqual(f.owner(), pid);
    assert.deepEqual(f.daemons(), [String(f.owner())]);
    assert.equal(await f.client(), "current");
    assert.equal(f.token(), token);
    assert.equal((await f.api("snapshot")).status, 200);
    assert.equal((await f.api("snapshot", device)).status, 200);
    assert.equal(
      (await f.api("snapshot", { ...device, cookie: "" })).status,
      401,
    );
  },
);

test(
  "nothing that fails before a restart touches the running daemon",
  { timeout: 60000 },
  async (t) => {
    const f = await installation(t);
    await f.cli(0, "daemon", "start");
    const earlier = f.built(),
      pid = f.owner();
    f.change();
    async function untouched(error: RegExp, builds: number) {
      const { stderr } = await f.cli(1, "daemon", "restart");
      assert.match(stderr, error);
      assert.equal(f.builds(), builds);
      assert.equal(f.owner(), pid);
      assert.deepEqual(f.daemons(), [String(pid)]);
      await f.serves(earlier);
      assert.equal((await f.api("snapshot")).status, 200);
      return stderr;
    }
    f.set("fail", true);
    const failure = await untouched(/Restart cancelled/, 2);
    assert.match(failure, /running daemon is unchanged/);
    assert.match(failure, /Cannot resolve \.\/Missing\.tsx/);
    f.set("fail", false);

    // Settings and the listener are checked before anything is built.
    f.configure({ ...f.settings, timeoutMs: 0 });
    await untouched(/positive integer/, 2);
    const guard = createServer().listen(0, "127.0.0.1");
    await once(guard, "listening");
    t.after(() => guard.close());
    const { port } = guard.address() as { port: number };
    f.configure({ web: { enabled: true, listen: "127.0.0.1:" + port } });
    await untouched(/occupied/, 2);
    f.configure(f.settings);
    const token = f.token();
    writeFileSync(f.dir + "/state/web.token", "private-value");
    const { stderr } = await f.cli(1, "daemon", "restart");
    assert.match(stderr, /Invalid web\.token/);
    assert.doesNotMatch(stderr, /private-value/);
    writeFileSync(f.dir + "/state/web.token", token + "\n");
    assert.equal(f.owner(), pid);

    // They can also change while a build runs.
    f.set("hold", true);
    const restart = f.run("daemon", "restart");
    await eventually(() => f.builds() === 3, "the third build");
    f.configure({ ...f.settings, timeoutMs: 0 });
    f.set("hold", false);
    const { status, stderr: late } = await restart.done;
    assert.equal(status, 1);
    assert.match(late, /positive integer/);
    assert.equal(f.owner(), pid);
    await f.serves(earlier);
  },
);

test(
  "a restart keeps a daemon whose address the machine has lost",
  { timeout: 20000 },
  async (t) => {
    const f = await installation(t);
    const web = { enabled: true, listen: "100.127.255.254:8769" };
    f.configure({ web });
    // The listener was bound while the network was up.
    const requests: string[] = [];
    const daemon = createHttpServer((req, res) => {
      requests.push(req.url!);
      res.end(JSON.stringify({ ok: true, ...web, authentication: "token" }));
    });
    mkdirSync(f.dir + "/state", { mode: 0o700 });
    await once(daemon.listen(f.socket), "listening");
    t.after(() => daemon.close());
    const { stderr } = await f.cli(1, "daemon", "restart");
    assert.match(stderr, /unavailable/);
    assert.deepEqual([...new Set(requests)], ["/v1/web/status"]);
    assert.equal(f.builds(), 0);
    assert.equal(await f.client(), "unreachable");
  },
);

test(
  "a restart reports a daemon that does not come back or serves no client",
  { timeout: 40000 },
  async (t) => {
    const f = await installation(t);
    await f.cli(0, "daemon", "start");
    // A later version whose listener lost the scripts of the client.
    const server = join(f.root, "src/server/web.ts");
    const code = readFileSync(server, "utf8");
    const broken = code.replace(
      "files.get(path)",
      'files.get(path.replace("/_expo/", "/lost/"))',
    );
    assert.notEqual(broken, code);
    writeFileSync(server, broken);
    const damaged = await f.cli(1, "daemon", "restart");
    assert.match(damaged.stderr, /daemon restarted, but .*\(damaged\)/);
    assert.equal((await f.api("snapshot")).status, 200);

    writeFileSync(join(f.root, "src/daemon.ts"), 'throw Error("broken");\n');
    const gone = await f.cli(1, "daemon", "restart");
    assert.match(gone.stderr, /earlier daemon has stopped.*did not start/);
    assert.match(gone.stderr, /Run aeolus daemon in the foreground/);
    assert.deepEqual(f.daemons(), []);
  },
);

test(
  "two starts at once leave one daemon with a complete client",
  { timeout: 40000 },
  async (t) => {
    const f = await installation(t);
    f.set("hold", true);
    const starts = [f.run("daemon", "start"), f.run("tui")];
    await eventually(() => f.builds() === 2, "both starts build");
    f.set("hold", false);
    for (const { done } of starts) {
      const { status, stderr } = await done;
      assert.equal(status, 0, stderr);
      assert.doesNotMatch(stderr, /Warning/);
    }
    // A daemon that lost ends by itself.
    await eventually(() => f.daemons().length === 1, "one daemon");
    assert.deepEqual(f.daemons(), [String(f.owner())]);
    await f.serves(f.built());
    assert.equal(await f.client(), "current");
  },
);
