import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { claim, conflict } from "../src/core/workspace.ts";
import type { Run, Subject } from "../src/core/db.ts";
import { calls, setup } from "./fixture.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { delegationServer } from "../src/modules/delegation/mcp.ts";

const subject: Subject = {
  id: "s",
  cwd: "/work",
  key: "/work",
  title: "sample",
  adapter: "a",
  session: "s1",
  resume: true,
  turns: 1,
};
const other = { ...subject, id: "other", session: "s2" };
const running: Run = { id: "one", subject: "s", text: "a", status: "running" };
const queued: Run = { ...running, id: "two", status: "queued" };

test("loading workspace tools does not capture the daemon state directory before startup", () => {
  const code = `
    await import("./src/modules/delegation/mcp.ts");
    process.env.AEOLUS_HOME = process.argv[1];
    const { home } = await import("./src/core/config.ts");
    process.stdout.write(home);
  `;
  const expected = join(tmpdir(), "configured-later");
  assert.equal(
    execFileSync(
      process.execPath,
      ["--input-type=module", "-e", code, expected],
      {
        env: { ...process.env, AEOLUS_HOME: join(tmpdir(), "before-start") },
        encoding: "utf8",
      },
    ),
    expected,
  );
});

test("the native identity remains exclusive across directories, including a newly reported ID", () => {
  const live = claim(subject, { ...running, session: "observed" });
  for (const session of ["s1", "observed"]) {
    const peer = { ...other, key: "/elsewhere", session };
    assert.equal(conflict(live, claim(peer, queued)), "session");
    assert.equal(
      conflict(live, claim({ ...peer, adapter: "b" }, queued)),
      undefined,
    );
  }
  assert.equal(
    conflict(live, claim({ ...other, key: "/work/nested" }, queued)),
    undefined,
  );
  assert.equal(conflict(live, claim(subject, queued)), "session");
});

test("only siblings in one conversation serialize while private checkouts and unknown writers stay protected", () => {
  const worker = {
    ...running,
    parent: "p",
    executor: "pi",
    executorSession: "job",
  };
  const live = claim(subject, worker);
  const next = { ...queued, parent: "p", executor: "pi" };
  assert.equal(conflict(live, claim(subject, next)), "workspace");
  assert.equal(conflict(live, claim(other, next)), undefined);
  assert.equal(
    conflict(live, claim(other, { ...next, executorSession: "job" })),
    "session",
  );
  const isolated = claim(subject, {
    ...worker,
    source: {
      root: "/work",
      relative: ".",
      identity: "1",
      common: "git",
      base: "a",
      branch: "b",
    },
    checkout: {
      directory: "/build/one",
      owner: "s",
      job: "one",
      branch: "tmp",
      base: "a",
      state: "ready",
    },
  });
  assert.equal(conflict(isolated, claim(subject, next)), undefined);
  assert.equal(
    conflict(isolated, claim({ ...other, key: "/build/one/tree" }, next)),
    "workspace",
  );
  assert.equal(
    conflict({ ...live, uncertain: true }, claim(other, next)),
    "uncertain",
  );
  assert.equal(
    conflict(
      { ...live, uncertain: true },
      claim({ ...other, key: "/works" }, next),
    ),
    undefined,
  );
});

test("real workers share a Git root through a symlink and a nested path across daemon restart", async (t) => {
  const f = await setup();
  t.after(f.close);
  execFileSync("git", ["init", "-q", f.cwd]);
  mkdirSync(join(f.cwd, "nested"));
  const alias = join(f.dir, "link");
  symlinkSync(f.cwd, alias);
  const start = (cwd: string) =>
    f.api("projects/create", { cwd, text: "block" });
  const first = await start(f.cwd);
  await f.until((s) => s.runs[0]?.progress);
  const [launch] = calls(f.cwd);
  const config = JSON.parse(
    launch.args[launch.args.indexOf("--mcp-config") + 1],
  );
  const tool = JSON.parse(config.mcpServers.aeolus.args.at(-1));
  assert.equal(tool.workspace.others, 0);
  const server = delegationServer(tool);
  const client = new Client({ name: "sample", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  t.after(async () => {
    await client.close();
    await server.close();
  });
  const count = (args: Record<string, string> = {}) =>
    client.callTool({ name: "workspace_sessions", arguments: args });
  const check = async (otherActiveSessions: number) => {
    const result = await count();
    assert.deepEqual(result.content, [
      { type: "text", text: JSON.stringify({ otherActiveSessions }) },
    ]);
  };
  await check(0);
  assert((await count({ subject: "foreign" })).isError);
  const second = await start(alias);
  const third = await start(join(f.cwd, "nested"));
  const before = await f.until(
    (s) => s.runs.length === 3 && s.runs.every((r: any) => r.progress),
  );
  assert.equal(new Set(before.subjects.map((s: any) => s.key)).size, 1);
  assert.equal(new Set(before.subjects.map((s: any) => s.session)).size, 3);
  assert.equal(new Set(before.runs.map((r: any) => r.attempt)).size, 3);
  assert(before.subjects.every((s: any) => s.workspacePeers === 2));
  await check(2);
  assert.match(calls(f.cwd)[1].system, /this turn only\): 1/);
  assert.match(calls(join(f.cwd, "nested"))[0].system, /this turn only\): 2/);
  assert.deepEqual(
    before.timeline.map((turn: any) => turn.run),
    [0, 1, 2],
  );
  await f.restart();
  const after = await f.api();
  await check(2);
  assert.ok(after.runs.every((r: any) => r.status === "running"));
  assert.deepEqual(
    after.runs.map((r: any) => r.attempt),
    before.runs.map((r: any) => r.attempt),
  );
  await f.api("runs/" + second.runId + "/cancel", {});
  const state = await f.until((s) => s.runs[1]?.status === "cancelled");
  await check(1);
  assert.equal(state.subjects[0].workspacePeers, 1);
  assert.deepEqual(
    state.runs.filter((r: any) => r.status === "running").map((r: any) => r.id),
    [first.runId, third.runId],
  );
  for (const run of [first, third])
    await f.api("runs/" + run.runId + "/cancel", {});
  await f.until((s) => s.runs.every((r: any) => r.status === "cancelled"));
  assert((await count()).isError);
});
