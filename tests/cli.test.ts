import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { displayVersion, versionInfo } from "../src/core/version.ts";
import test from "node:test";
import { promisify } from "node:util";

test("CLI sends explicit targets and preserves the original message", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aeolus-cli-"));
  const requests: unknown[] = [];
  const ids = new Set<string>();
  const server = createServer(async (req, res) => {
    if (req.url === "/v1/snapshot") {
      const job = {
        parent: "p",
        subject: "s",
        executor: "worker",
        executorTarget: { modelId: "fast" },
      };
      res.end(
        JSON.stringify({
          runs: [
            { subject: "s" },
            job,
            {
              ...job,
              activity: {
                completed: 3,
                failed: 1,
                timing: {
                  requests: 1,
                  tokens: {
                    samples: 1,
                    peak: 41,
                    cacheRead: 9,
                    output: 4,
                    reasoning: 3,
                  },
                },
              },
            },
            { ...job, subject: "other" },
            { ...job, executor: "second" },
            { ...job, executorTarget: undefined },
          ],
        }),
      );
      return;
    }
    if (req.url === "/v1/metrics/handoff") {
      res.end('[{"promptEstimate":321}]');
      return;
    }
    if (req.url === "/v1/quota") {
      res.end('{"codex":{"state":"available"}}');
      return;
    }
    if (req.url === "/v1/runs/idle") {
      res.end("{}");
      return;
    }
    if (req.url === "/v1/runs/r" && req.method === "GET") {
      res.end(JSON.stringify({ questionId: "q" }));
      return;
    }
    let text = "";
    for await (const part of req) text += part.toString();
    const { requestId, ...message } = JSON.parse(text);
    ids.add(requestId);
    requests.push([req.url, message]);
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((done) =>
    server.listen(join(dir, "aeolusd.sock"), done),
  );
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const cli = (...args: string[]) =>
    promisify(execFile)(process.execPath, [resolve("bin/aeolus"), ...args], {
      cwd: dir,
      env: { HOME: dir, AEOLUS_HOME: dir },
    });
  assert.equal(
    JSON.parse((await cli("quota")).stdout).codex.state,
    "available",
  );
  assert.deepEqual(JSON.parse((await cli("metrics", "handoff")).stdout), [
    { promptEstimate: 321 },
  ]);
  await assert.rejects(cli("metrics", "handoff", "extra"), /usage/);
  const groups = JSON.parse((await cli("metrics")).stdout);
  assert.equal(groups.length, 4);
  assert.deepEqual(groups[0], {
    subject: "s",
    executor: "worker",
    model: "fast",
    jobs: 2,
    partialJobs: 1,
    peakContext: 41,
    totals: {
      requests: 1,
      completed: 3,
      failed: 1,
      samples: 1,
      cacheRead: 9,
      output: 4,
      reasoning: 3,
      reasoningSamples: 1,
    },
  });
  assert.deepEqual(groups[3].totals, {});
  await assert.rejects(cli("new", "/project", "work"), /usage/);
  await assert.rejects(cli("ask"), /ask TEXT/);
  await assert.rejects(cli("send", "s"), /send ID TEXT/);
  await assert.rejects(cli("resolve", "r"), /confirmed-stopped/);
  await cli("ask", " follow-up\nverbatim ");
  await cli("send", "s", "continue");
  await assert.rejects(cli("answer", "idle", "confirm"), /no pending question/);
  await cli("answer", "r", "yes");
  await cli("cancel", "r");
  await cli("rotate", "s");
  await cli("resolve", "r", "--confirmed-stopped");
  assert.deepEqual(requests, [
    ["/v1/mainstage/send", { text: " follow-up\nverbatim " }],
    ["/v1/subjects/s/send", { text: "continue" }],
    ["/v1/runs/r/answer", { text: "yes", questionId: "q" }],
    ["/v1/runs/r/cancel", {}],
    ["/v1/subjects/s/rotate", {}],
    ["/v1/runs/r/resolve", { confirmStopped: true }],
  ]);
  assert.equal(ids.size, requests.length);
  assert.ok([...ids].every((id) => typeof id === "string" && id.length > 0));
});

test("CLI boots the private daemon and shuts it down on request", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ae-cli-"));
  const cli = (...args: string[]) =>
    promisify(execFile)(process.execPath, [resolve("bin/aeolus"), ...args], {
      cwd: dir,
      env: { HOME: dir, AEOLUS_HOME: dir, PATH: process.env.PATH },
    });
  t.after(async () => {
    await cli("daemon", "stop").catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  });
  await assert.rejects(cli("daemon", "unknown"), /usage/);
  await cli("daemon", "start");
  await cli("daemon", "start");
  assert.deepEqual(JSON.parse((await cli("daemon", "status")).stdout), {
    ok: true,
    ...versionInfo(),
  });
  assert.equal(JSON.parse((await cli("status")).stdout).mainstage, false);
  await assert.rejects(cli("answer", "absent", "no"), /unknown runs/);
  assert.equal(JSON.parse((await cli("daemon", "stop")).stdout).stopping, true);
});

test("terminal launch forwards the socket, preserves exit status and rejects malformed responses", async (t) => {
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "ae-tui-"));
  const server = createServer((req, res) =>
    res.end(req.url === "/v1/health" ? '{"ok":true}' : "broken"),
  );
  await new Promise<void>((resolve) =>
    server.listen(join(dir, "aeolusd.sock"), resolve),
  );
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(join(dir, "tui/target/debug"), { recursive: true });
  // Redirect only the build directory. Exercise the actual CLI with a fake
  // cargo and binary even on checkouts where the TUI has already been built.
  const redirect = join(dir, "terminal.mjs");
  writeFileSync(
    redirect,
    `
    import url from "node:url";
    import {syncBuiltinESMExports} from "node:module";
    const original = url.fileURLToPath;
    url.fileURLToPath = (path,...args) => path.pathname?.endsWith("/tui/")
      ? process.env.HOME + "/tui/" : original(path,...args);
    syncBuiltinESMExports();
  `,
  );
  const cli = (...args: string[]) =>
    promisify(execFile)(
      process.execPath,
      ["--import", redirect, resolve("bin/aeolus"), ...args],
      { cwd: dir, env: { HOME: dir, AEOLUS_HOME: dir, PATH: dir } },
    );
  const fake = '#!/bin/sh\nprintf "%s %s" "$AEOLUS_SOCKET" "$*"\n';
  await assert.rejects(cli("tui"), /ENOENT/);
  writeFileSync(join(dir, "cargo"), fake, { mode: 0o700 });
  const locked = " --locked --quiet --manifest-path " + dir + "/tui/Cargo.toml";
  assert.equal((await cli("tui")).stdout, dir + "/aeolusd.sock run --release" + locked);
  await assert.rejects(cli("tui", "--wrong"), /usage/);
  writeFileSync(join(dir, "tui/target/debug/aeolus-tui"), fake, {
    mode: 0o700,
  });
  mkdirSync(join(dir, "tui/target/release"), { recursive: true });
  writeFileSync(join(dir, "tui/target/release/aeolus-tui"), fake, { mode: 0o700 });
  assert.equal((await cli()).stdout, dir + "/aeolusd.sock run --release" + locked);
  assert.equal((await cli("tui", "--debug")).stdout, dir + "/aeolusd.sock run" + locked);
  await assert.rejects(cli("status"), /SyntaxError/);
  writeFileSync(
    join(dir, "cargo"),
    "#!/bin/sh\nkill -TERM $$\n",
  );
  await assert.rejects(cli(), { code: 1 });
});

test("daemon reports invalid settings in the foreground and fails readiness in the background", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ae-invalid-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { writeFileSync } = await import("node:fs");
  const file = join(dir, "config.json");
  writeFileSync(file, '{"timeoutMs":0}');
  const cli = (...args: string[]) =>
    promisify(execFile)(
      process.execPath,
      [resolve("bin/aeolus"), "daemon", ...args],
      { cwd: dir, env: { HOME: dir, AEOLUS_HOME: dir, AEOLUS_CONFIG: file } },
    );
  await assert.rejects(cli(), /positive integer/);
  await assert.rejects(cli("start"), /Startup failed/);
});

test("version flags work outside the checkout without starting a daemon", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aeolus-version-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const flag of ["--version", "-V"]) {
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      [resolve("bin/aeolus"), flag],
      {
        cwd: dir,
        env: { HOME: dir, AEOLUS_HOME: dir, PATH: process.env.PATH },
      },
    );
    assert.equal(stdout, "aeolus " + displayVersion(versionInfo()) + "\n");
    assert.equal(stderr, "");
  }
  assert.deepEqual(readdirSync(dir), []);
});

test("restart starts an idle daemon, reloads settings and preserves a detached worker", async (t) => {
  const { writeFileSync, existsSync, readFileSync, mkdirSync } =
    await import("node:fs");
  const { setTimeout: wait } = await import("node:timers/promises");
  const dir = mkdtempSync(join(tmpdir(), "ae-restart-"));
  mkdirSync(join(dir, "config"));
  const file = join(dir, "config", "config.json");
  const cli = (...args: string[]) =>
    promisify(execFile)(process.execPath, [resolve("bin/aeolus"), ...args], {
      cwd: dir,
      env: {
        HOME: dir,
        AEOLUS_HOME: join(dir, "state"),
        AEOLUS_CONFIG: file,
        PATH: dir,
      },
    });
  t.after(async () => {
    await cli("daemon", "stop").catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(
    join(dir, "claude"),
    "#!" +
      process.execPath +
      "\n" +
      `
const fs=require("node:fs");
process.stdin.once("data",data=>{
const {uuid}=JSON.parse(data);
const receipt=state=>console.log(JSON.stringify({type:"command_lifecycle",command_uuid:uuid,state}));
receipt("started");
fs.appendFileSync("calls","started");
const timer=setInterval(()=>{
if(fs.existsSync("release")){
clearInterval(timer);
console.log(JSON.stringify({type:"result",result:"finished",user_message_uuids:[uuid]}));
receipt("completed");
}
},50);
});
`,
    { mode: 0o700 },
  );
  await assert.rejects(cli("daemon", "restart", "extra"), /usage/);
  await cli("daemon", "restart");
  const status = async () => JSON.parse((await cli("status")).stdout);
  assert.equal((await status()).quotaEnabled, true);
  writeFileSync(file, '{"timeoutMs":0}');
  await assert.rejects(cli("daemon", "restart"), /positive integer/);
  assert.equal((await status()).quotaEnabled, true);
  writeFileSync(
    file,
    '{"architect":{"adapter":"claude","efforts":{"claude":"unknown"}}}',
  );
  await assert.rejects(
    cli("daemon", "restart"),
    /Unsupported reasoning effort/,
  );
  assert.equal((await status()).quotaEnabled, true);
  writeFileSync(
    file,
    '{"modules":{"quota":{"enabled":false}},"timeoutMs":15000}',
  );
  await cli("daemon", "restart");
  assert.equal((await status()).quotaEnabled, false);
  const { router } = await import("./router-fixture.ts");
  const service = await router();
  t.after(service.close);
  writeFileSync(
    file,
    JSON.stringify({ models: service.models, timeoutMs: 15000 }),
  );
  await cli("daemon", "restart");
  await cli("ask", "Inspect " + dir);

  for (let i = 0; i < 1000 && !existsSync(join(dir, "calls")); i++)
    await wait(50);
  assert.equal(readFileSync(join(dir, "calls"), "utf8"), "started");
  const before = (await status()).runs[0];
  writeFileSync(file, "{}");
  await cli("daemon", "restart");
  const snapshot = await status();
  assert.equal(snapshot.quotaEnabled, true);
  assert.equal(snapshot.runs[0].status, "running");
  writeFileSync(join(dir, "release"), "");
  let run;
  for (let i = 0; i < 200; i++) {
    run = (await status()).runs[0];
    if (run.status === "completed") break;
    await wait(100);
  }
  assert.equal(run.status, "completed");
  assert.equal(run.attempt, before.attempt);
  assert.equal(readFileSync(join(dir, "calls"), "utf8"), "started");
});

test("restart fails closed on shutdown errors, missing acknowledgement and a stuck legacy daemon", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ae-stop-"));
  let reply = '{"error":"stop failed"}';
  const server = createServer((req, res) => {
    assert.equal(req.url, "/v1/daemon/stop");
    if (reply) res.end(reply);
  });
  await new Promise<void>((done) =>
    server.listen(join(dir, "aeolusd.sock"), done),
  );
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const restart = () =>
    promisify(execFile)(
      process.execPath,
      [resolve("bin/aeolus"), "daemon", "restart"],
      { cwd: dir, env: { HOME: dir, AEOLUS_HOME: dir } },
    );
  await assert.rejects(restart(), /stop failed/);
  reply = "";
  await assert.rejects(restart(), /request timed out/);
  reply = "{}";
  await assert.rejects(restart(), /acknowledge/);
  reply = '{"stopping":true}';
  await assert.rejects(restart(), /waiting for daemon shutdown/);
});
