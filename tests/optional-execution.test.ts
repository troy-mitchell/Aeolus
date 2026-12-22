import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { calls, setup } from "./fixture.ts";
import { noAssignments } from "../src/modules/delegation/setting.ts";
import { compatibilityRules } from "../src/modules/architects/protocol.ts";

const worker = { adapter: "pi", runtime: process.execPath };
const assignments = { code: { executor: "worker", scope: "Implement work" } };
const file = (f: { dir: string }) => f.dir + "/config/delegation.yaml";
const policy = (f: { dir: string }, id: string) => {
  const db = new DatabaseSync(f.dir + "/state/state.sqlite", {
    readOnly: true,
  });
  try {
    const row = db.prepare("SELECT body FROM runs WHERE id=?").get(id)!;
    return JSON.parse(String(row.body)).policy;
  } finally {
    db.close();
  }
};
const categories = (call: any) => {
  const mcp = JSON.parse(call.args[call.args.indexOf("--mcp-config") + 1]);
  return JSON.parse(mcp.mcpServers.aeolus.args.at(-1)).categories;
};

for (const [name, cfg] of [
  ["no assignment", {}],
  ["disabled delegation", { modules: { delegation: { enabled: false } } }],
  ["missing private provider", { executors: { worker } }],
  [
    "missing binary",
    { executors: { worker: { ...worker, runtime: "/nonexistent/fixture" } } },
  ],
] as const)
  test(
    name + " keeps the architect active without an executor tool",
    async (t) => {
      const f = await setup(cfg);
      t.after(f.close);
      if ("executors" in cfg || "modules" in cfg)
        writeFileSync(file(f), JSON.stringify({ assignments }));
      const { runId } = await f.follow("inspect");
      const s = await f.until((s) => s.runs[0]?.status === "completed");
      assert.equal(s.delegationAvailable, false);
      assert.equal(s.runs.length, 1);
      const call = calls(f.cwd)[0];
      assert.ok(call.system.includes(noAssignments));
      assert.match(call.system, /default reasoning effort/);
      assert.doesNotMatch(
        call.system,
        /To delegate|delegate_batch|Implement work/,
      );
      assert.deepEqual(categories(call), []);
      assert.equal(policy(f, runId)?.instructions ?? "", "");
    },
  );
test("optional capture filters the prompt and the advertised tools, retaining binding identity after repair", async (t) => {
  const f = await setup({
    executors: { worker, other: { command: process.execPath, args: [] } },
  });
  t.after(f.close);
  writeFileSync(
    file(f),
    JSON.stringify({
      assignments: {
        ...assignments,
        tests: { executor: "other", scope: "Verify work" },
      },
    }),
  );
  const first = await f.follow("inspect");
  const s = await f.until((s) => s.runs[0]?.status === "completed");
  assert(s.delegationAvailable);
  const call = calls(f.cwd)[0];
  assert.deepEqual(categories(call), ["tests"]);
  assert.match(call.system, /Verify work/);
  assert.doesNotMatch(call.system, /Implement work/);
  const before = policy(f, first.runId);
  assert.deepEqual(before.targets, { tests: "other" });
  assert(!JSON.stringify(s).includes("bindingInstructions"));
  const dir = f.dir + "/state/executors/pi/worker";
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(
    dir + "/settings.json",
    JSON.stringify({ defaultProvider: "local", defaultModel: "fixture" }),
  );
  await f.restart();
  const next = await f.api("subjects/" + first.subjectId + "/send", {
    text: "inspect again",
  });
  await f.until((s) => s.runs[1]?.status === "completed");
  assert.deepEqual(policy(f, first.runId), before);
  const after = policy(f, next.runId);
  assert.equal(after.bindingInstructions, undefined);
  assert.equal(
    compatibilityRules(before.bindingInstructions),
    compatibilityRules(after.instructions),
  );
  assert.deepEqual(categories(calls(f.cwd)[1]), ["code", "tests"]);
});
test("a required executor cannot silently turn into direct work", async (t) => {
  const f = await setup({ executors: { worker } });
  t.after(f.close);
  writeFileSync(
    file(f),
    JSON.stringify({ requireDelegation: true, assignments }),
  );
  const first = await f.follow("inspect");
  const failed = await f.until((s) => s.runs[0]?.status === "failed");
  assert.match(
    JSON.stringify(failed.entries),
    /Required executor unavailable.*aeolus doctor/,
  );
  assert.equal(existsSync(f.cwd + "/calls"), false);
  await f.api("subjects/" + first.subjectId + "/configure", {
    delegation: "off",
  });
  await f.api("subjects/" + first.subjectId + "/send", { text: "direct" });
  await f.until((s) => s.runs[1]?.status === "completed");
  assert.match(
    calls(f.cwd)[0].system,
    /Only Aeolus executor delegation is off/,
  );
});
