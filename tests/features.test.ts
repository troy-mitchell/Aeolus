import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  writeFileSync,
  rmSync,
  mkdirSync,
  readdirSync,
} from "node:fs";
import { setup, calls } from "./fixture.ts";

const root = mkdtempSync("/tmp/aeolus-services-");
process.env.AEOLUS_HOME = root;
after(() => rmSync(root, { recursive: true, force: true }));
const { config, socket } = await import("../src/core/config.ts");
const { daemonServices, startDaemon } =
  await import("../src/bootstrap/daemon.ts");

test("module settings are explicit and handoff depends on quota", () => {
  const file = root + "/config.json";
  for (const modules of [
    null,
    1,
    [],
    { storage: { enabled: false } },
    { quota: true },
    { mainstage: { enabled: 1 } },
    { delegation: { enabled: true, path: "." } },
  ]) {
    writeFileSync(file, JSON.stringify({ modules }));
    assert.throws(() => config(file), /Invalid module/);
  }
  const cfg = config(root + "/absent");
  const names = () => daemonServices(cfg).map((s) => s.name);
  assert(names().includes("quota"));
  const inspection = daemonServices(cfg).find((s) => s.name === "inspection");
  assert(inspection?.needs.includes("delegation"));
  assert.deepEqual(
    daemonServices(cfg).find((s) => s.name === "mainstage")?.needs,
    ["dispatcher", "storage", "models", "architects"],
  );
  assert(names().indexOf("models") < names().indexOf("mainstage"));
  assert(!names().includes("handoff"));
  cfg.architect.autoHandoff = true;
  assert(names().includes("handoff"));
  cfg.modules = {
    quota: { enabled: false },
    mainstage: { enabled: false },
    delegation: { enabled: false },
  };
  assert.deepEqual(names(), [
    "storage",
    "architects",
    "sessions",
    "recovery",
    "dispatcher",
    "transport",
  ]);
});

test("an occupied non-socket path aborts startup without deleting user data", async () => {
  mkdirSync(socket);
  const cfg = config(root + "/absent");
  cfg.modules = { mainstage: { enabled: false } };
  await assert.rejects(startDaemon(cfg), /EADDRINUSE/);
  assert.deepEqual(readdirSync(socket), []);
});

test("existing subjects stay available without optional services and never probes or transfers", async (t) => {
  const { follow, api, close, cwd, until, dir } = await setup({
    architect: { adapter: "claude", autoHandoff: true },
    modules: {
      quota: { enabled: false },
      mainstage: { enabled: false },
      delegation: { enabled: false },
    },
  });
  t.after(close);
  assert.equal((await api()).quotaEnabled, false);
  await assert.rejects(api("quota?poll=1"), /disabled/);
  await assert.rejects(
    api("mainstage/send", { text: "hello" }),
    /disabled|Configure/,
  );
  for (const [text, status] of [
    ["quota-report", "completed"],
    ["limited", "failed"],
    ["develop", "failed"],
  ]) {
    const a = await follow(text);
    await until((s) =>
      s.runs.some((r: any) => r.id === a.runId && r.status === status),
    );
  }
  assert.equal(calls(cwd).length, 3);
  for (const call of calls(cwd)) {
    assert.doesNotMatch(call.system, /To delegate/);
    assert.match(call.system, /question/);
  }
  assert(
    !readdirSync(dir + "/state/workers").some((x) => x.endsWith(".quota")),
  );
});
