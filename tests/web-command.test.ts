import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setup } from "./fixture.ts";

function commands(dir: string) {
  return (status: number, ...args: string[]) => {
    const r = spawnSync(process.execPath, [resolve("bin/aeolus"), ...args], {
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
