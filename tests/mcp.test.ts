import type { Run } from "../src/core/db.ts";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  statSync,
} from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { delegationServer } from "../src/modules/delegation/mcp.ts";
import { compile } from "../src/modules/delegation/policy.ts";
import { rules } from "../src/modules/architects/protocol.ts";
import { projected } from "../src/modules/sessions/metrics.ts";
import { stdio, staged } from "../src/modules/delegation/bridge.ts";
import { architect, type Spec } from "../src/modules/architects/index.ts";
import { runWorker } from "../src/control/worker.ts";
function fixture(t: TestContext) {
  const dir = mkdtempSync("/tmp/aeolus-mcp-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base = dir + "/a";
  const tool = {
    categories: ["code", "tests"],
    file: base + ".delegate",
    jobId: crypto.randomUUID(),
  };
  const spec: Spec = {
    adapter: "claude",
    commandId: crypto.randomUUID(),
    tool,
    session: crypto.randomUUID(),
    prompt: "prepare",
    instructions: "assigned",
    resume: false,
    timeoutMs: 10000,
  };
  return { base, tool, spec };
}
test("planning with history fits the previous instruction and tool budget", async (t) => {
  const { tool, base } = fixture(t);
  const policy = compile(
    "assignments:\n  code: {scope: Changes, executor: worker}\n  tests: {scope: Tests, executor: worker}\n",
    {
      dir: base,
      architect: { adapter: "claude" },
      executors: { worker: { command: "/bin/true", args: [] } },
    },
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = delegationServer({
    ...tool,
    batch: {},
    waitAttempt: "a",
    workspace: { subject: "s", others: 2 },
    evidence: { subject: "s", attempt: "a" },
    resumeCategory: null,
    planning: {
      subject: "s",
      limits: { global: 3, project: 3, account: 3 },
      recentSerial: 0,
    },
  });
  const client = new Client({ name: "fixture", version: "1" });
  await server.connect(a);
  await client.connect(b);
  t.after(async () => {
    await client.close();
    await server.close();
  });
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((item) => item.name).sort(), [
    "delegate",
    "delegate_batch",
    "inspect_workspace",
    "read_work",
    "report_wait",
    "search_work",
    "workspace_sessions",
  ]);
  const instructions = rules(policy.instructions, true, undefined, "a", 2);
  assert.match(instructions, /this turn only\): 2/);
  assert.match(
    instructions,
    /invariants and tests that expose defects yourself/,
  );
  assert.match(instructions, /Never push or merge into main or master/);
  // Same policy and privileges at 13a6768, before workspace discovery.
  // Compare the projection only. Native caching and billing vary.
  const estimate = projected(instructions + JSON.stringify(tools));
  assert(estimate <= 4745, "Instruction and catalog estimate " + estimate);
});

test("current serial proposals require a bounded reason without blocking legitimate continued work", async (t) => {
  const tool = {
    ...fixture(t).tool,
    batch: {},
    resumeCategory: null,
    planning: {
      limits: { global: 5, project: 3, account: 2 },
      recentSerial: 3,
    },
  };
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = delegationServer(tool);
  const client = new Client({ name: "test", version: "1" });
  await server.connect(a);
  await client.connect(b);
  t.after(async () => {
    await client.close();
    await server.close();
  });
  for (const entry of (await client.listTools()).tools) {
    assert.match(entry.description!, /5\/3\/2/);
    assert.match(entry.description!, /Reassess parallel work after 3/);
  }
  const args = { category: "code", task: "Change locking protocol" };
  const call = (more: Record<string, unknown>) =>
    client.callTool({
      name: "delegate",
      arguments: { ...args, ...more },
    });
  const stale = await call({ resume: true });
  assert(stale.isError);
  assert.match(JSON.stringify(stale.content), /Omit resume.*delegate_batch/);
  for (const bad of [
    {},
    { serialReason: "private reason" },
    { serialReason: [] },
    { serialReason: "shared_state", complexity: "max" },
    { serialReason: "shared_state", effort: "max" },
    { serialReason: "shared_state", maxComplexity: "complex" },
  ])
    assert((await call(bad)).isError);
  assert(
    !(await call({ serialReason: "shared_state", complexity: "complex" }))
      .isError,
  );
  assert.equal(staged(tool).complexity, "complex");
  assert.equal(staged(tool).serialReason, "shared_state");
  writeFileSync(tool.file, JSON.stringify(args));
  assert.throws(() => staged(tool), /Missing serial decision/);
  assert.equal(
    staged({ ...tool, planning: undefined }).serialReason,
    undefined,
  );
  writeFileSync(
    tool.file,
    JSON.stringify({ ...args, serialReason: "arbitrary" }),
  );
  assert.throws(() => staged(tool));
});

test("batch staging shares a single outbox and rejects invalid graphs and overrides", async (t) => {
  const { tool: legacy } = fixture(t);
  const tool = { ...legacy, batch: {} };
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = delegationServer(tool);
  const client = new Client({ name: "test", version: "1" });
  await server.connect(a);
  await client.connect(b);
  t.after(async () => {
    await client.close();
    await server.close();
  });
  const tools = (await client.listTools()).tools;
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    "delegate",
    "delegate_batch",
  ]);
  const first = {
    name: "api",
    category: "code",
    task: "Define interface",
    complexity: "standard",
  };
  const second = {
    name: "ui",
    category: "tests",
    task: "Test interface",
    verificationOnly: true,
    after: ["api"],
    resources: ["device"],
  };
  const stage = (args: Record<string, unknown>) =>
    client.callTool({ name: "delegate_batch", arguments: args });
  for (const jobs of [
    [],
    [first, first],
    [second],
    [{ ...first, after: ["ui"] }, second],
    [{ ...first, category: "bad" }],
    [{ ...first, checkAfter: "35s" }],
    [{ ...first, cwd: "other" }],
    [{ ...first, executor: "other" }],
    [{ ...first, complexity: "high" }],
    [{ ...first, effort: "max" }],
    [{ ...first, resources: ["one", "one"] }],
    [{ ...first, verificationOnly: "true" }],
    [{ ...first, task: "label" }],
    Array.from({ length: 13 }, (_, i) => ({
      ...first,
      name: "job" + i,
      task: "Job number " + i,
    })),
  ])
    assert((await stage({ jobs })).isError);
  for (const repository of ["/tmp", "..", "p/../q", "./.git", "a//b", "x\\y"])
    assert((await stage({ jobs: [first], repository })).isError);
  assert(
    (
      await stage({
        jobs: [first],
        review: { job: "fake", decision: "accept", evidence: "ok" },
      })
    ).isError,
  );
  const batch = { jobs: [second, first], repository: "apps/lib" };
  assert(!(await stage(batch)).isError);
  assert.equal(statSync(tool.file).mode & 0o777, 0o600);
  assert(
    (
      await client.callTool({
        name: "delegate",
        arguments: { category: "code", task: "Another job" },
      })
    ).isError,
  );
  assert.deepEqual(staged(tool), {
    category: "",
    task: "",
    jobId: tool.jobId,
    batch,
  });
  assert.throws(() => staged(legacy));
  assert.throws(() => staged({ ...tool, batch: { review: "other" } }));
  writeFileSync(tool.file, JSON.stringify({ batch: { jobs: [second] } }));
  assert.throws(() => staged(tool));
});
test("only a withdrawn decision can confirm work completed by the architect", (t) => {
  const { tool } = fixture(t);
  const handback = { ...tool, batch: { review: "job", withdrawn: true } };
  const review = {
    job: "job",
    decision: "reject",
    evidence: "Reviewed and tested manually",
    completedByArchitect: true,
  };
  const write = (value: object, jobs: object[] = []) =>
    writeFileSync(
      tool.file,
      JSON.stringify({ batch: { review: value, jobs } }),
    );
  write(review);
  assert.deepEqual(staged(handback).batch?.review, review);
  assert.throws(() => staged({ ...tool, batch: { review: "job" } }));
  for (const field of [
    { evidence: " " },
    { decision: "accept" },
    { completedByArchitect: "yes" },
    { job: "stale" },
  ]) {
    write({ ...review, ...field });
    assert.throws(() => staged(handback));
  }
  write(review, [
    { name: "new", category: "code", task: "Implement another feature" },
  ]);
  assert.throws(() => staged(handback));
});

test("a staged batch keeps the previous aggregate whitespace limit and exact task text", (t) => {
  const tool = { ...fixture(t).tool, batch: {} };
  const receipt = (padding: string) => {
    const jobs = ["parser", "renderer", "lexer"].map((name) => ({
      name,
      category: "code",
      task: "Check " + name + padding + " boundaries",
    }));
    writeFileSync(tool.file, JSON.stringify({ batch: { jobs } }));
    return jobs;
  };
  const jobs = receipt(" ".repeat(21333));
  assert(jobs.reduce((n, job) => n + job.task.length, 0) > 64000);
  assert.deepEqual(staged(tool).batch?.jobs, jobs);
  receipt("x".repeat(21333));
  assert.throws(() => staged(tool), /distinct bounded outcomes/);
});

test("shared context lowers once and cannot hide missing task scope or bypass size bounds", async (t) => {
  const tool = { ...fixture(t).tool, batch: {} };
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = delegationServer(tool);
  const client = new Client({ name: "test", version: "1" });
  await server.connect(a);
  await client.connect(b);
  t.after(async () => {
    await client.close();
    await server.close();
  });
  const stage = (shared: unknown, jobs: unknown[]) =>
    client.callTool({ name: "delegate_batch", arguments: { shared, jobs } });
  const jobs = ["parse", "render"].map((name) => ({
    name,
    category: "code",
    task: "Update " + name,
  }));
  const shared = "Preserve the public API and check the stable fixture.";
  for (const bad of [" ", "x".repeat(2049), { cwd: "other" }])
    assert((await stage(bad, jobs)).isError);
  for (const task of ["label", "Review " + "x".repeat(31988)])
    assert((await stage(shared, [{ ...jobs[0], task }])).isError);
  assert(
    (
      await stage(
        shared,
        ["a", "b", "c"].map((name) => ({
          name,
          category: "code",
          task: "Check " + name + " " + "x".repeat(21315),
        })),
      )
    ).isError,
  );
  assert(!(await stage(shared, jobs)).isError);
  const receipt = staged(tool).batch!;
  assert(!("shared" in receipt));
  assert.deepEqual(
    receipt.jobs.map((j) => j.task),
    jobs.map((j) => j.task + "\n\nShared constraints and evidence:\n" + shared),
  );
  assert.deepEqual(staged(tool).batch, receipt);
});
test("a takeover review cannot stage a fresh job or a serial bypass", async (t) => {
  const { tool: legacy } = fixture(t);
  const tool = { ...legacy, batch: { review: "job1", decisionOnly: true } };
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = delegationServer(tool);
  const client = new Client({ name: "test", version: "1" });
  await server.connect(a);
  await client.connect(b);
  t.after(async () => {
    await client.close();
    await server.close();
  });
  assert.deepEqual(
    (await client.listTools()).tools.map((x) => x.name),
    ["delegate_batch"],
  );
  const review = {
    job: "job1",
    decision: "reject",
    evidence: "Missing required output",
  };
  const jobs = [{ name: "extra", category: "code", task: "Write new data" }];
  assert(
    (
      await client.callTool({
        name: "delegate_batch",
        arguments: { jobs, review },
      })
    ).isError,
  );
  const batch = { review, jobs: [] };
  assert(
    !(await client.callTool({ name: "delegate_batch", arguments: batch }))
      .isError,
  );
  assert.deepEqual(staged(tool).batch, batch);
  writeFileSync(tool.file, JSON.stringify({ batch: { review, jobs } }));
  assert.throws(() => staged(tool));
  writeFileSync(
    tool.file,
    JSON.stringify({ category: "code", task: "Write new data" }),
  );
  assert.throws(() => staged(tool));
});
test("the MCP server advertises only assigned categories and rejects all overrides", async (t) => {
  const { tool } = fixture(t);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = delegationServer(tool);
  const client = new Client({ name: "test", version: "1" });
  await server.connect(a);
  await client.connect(b);
  t.after(async () => {
    await client.close();
    await server.close();
  });
  const list = await client.listTools();
  assert.deepEqual(
    list.tools.map((x) => x.name),
    ["delegate"],
  );
  assert.match(list.tools[0].description!, /split independent outcomes/);
  assert.match(list.tools[0].description!, /after .*design.*instructions/i);
  assert.match(
    list.tools[0].description!,
    /define.*acceptance.*verification scope/i,
  );
  assert.match(
    (list.tools[0].inputSchema.properties?.task as any).description,
    /target files.*constraints.*acceptance checks.*expected outcomes.*failures.*stop point.*deferred work/,
  );
  assert.deepEqual(
    (list.tools[0].inputSchema.properties?.category as any).enum,
    tool.categories,
  );
  const send = (body: Record<string, unknown>) =>
    client.callTool({
      name: "delegate",
      arguments: { category: "code", task: "inspect changes", ...body },
    });
  for (const body of [
    { category: "missing" },
    { task: "  " },
    { task: "placeholder" },
    { task: "Later, later!" },
    { task: "123 !!!" },
    { task: "x".repeat(32001) },
    { resume: "yes" },
    { cwd: "/tmp" },
    { executor: "unknown" },
    { model: "other" },
    { effort: "low" },
    { sessionId: "other" },
    { checkAfter: "0m" },
    { checkAfter: "30s" },
    { checkAfter: "8d" },
    { checkAfter: "1.5h" },
    { checkAfter: 60 },
  ]) {
    assert((await send(body)).isError, JSON.stringify(Object.keys(body)));
  }
  const result = await send({ resume: true, checkAfter: "8h" });
  assert(!result.isError);
  assert(JSON.stringify(result.content).includes(tool.jobId));
  assert.match(JSON.stringify(result.content), /Execution is unconfirmed/);
  assert.equal(statSync(tool.file).mode & 0o777, 0o600);
  assert((await send({ task: "second assignment" })).isError);
  assert.deepEqual(staged(tool), {
    category: "code",
    task: "inspect changes",
    resume: true,
    checkAfter: "8h",
    jobId: tool.jobId,
  });
});
for (const resumeCategory of [null, "code"]) {
  test(
    "the current attempt limits resume to " + (resumeCategory ?? "none"),
    async (t) => {
      const { tool } = fixture(t);
      const current = { ...tool, resumeCategory };
      const [a, b] = InMemoryTransport.createLinkedPair();
      const server = delegationServer(current);
      const client = new Client({ name: "revision", version: "1" });
      await server.connect(a);
      await client.connect(b);
      t.after(async () => {
        await client.close();
        await server.close();
      });
      const [delegate] = (await client.listTools()).tools;
      assert.match(
        (delegate.inputSchema.properties?.resume as any).description,
        resumeCategory ? /Eligible category: code/ : /No eligible child/,
      );
      const task = "Repair the missing assertion and run the focused test";
      const request = (category: string, resume: boolean) =>
        client.callTool({
          name: "delegate",
          arguments: { category, task, resume },
        });
      const rejected = await request("tests", true);
      assert(rejected.isError);
      assert.match(JSON.stringify(rejected.content), /No task staged/);
      assert.doesNotMatch(JSON.stringify(rejected.content), /delegate_batch/);
      assert.equal(statSync(tool.file + ".declined").size, 0);
      assert(!(await request("code", !!resumeCategory)).isError);
      assert.equal(staged(current).resume, !!resumeCategory);
      if (resumeCategory)
        assert.throws(
          () => staged({ ...current, resumeCategory: null }),
          /Invalid/,
        );
    },
  );
}
test("two independent MCP servers cannot stage two jobs for the same attempt", async (t) => {
  const { tool } = fixture(t);
  const submit = async (task: string) => {
    const client = new Client({ name: "race", version: "1" });
    try {
      await client.connect(new StdioClientTransport(stdio(tool)));
      return await client.callTool({
        name: "delegate",
        arguments: { category: "tests", task },
      });
    } finally {
      await client.close();
    }
  };
  const replies = await Promise.all([
    submit("first task"),
    submit("second task"),
  ]);
  assert.equal(replies.filter((r) => r.isError).length, 1);
  assert.equal(
    staged(tool).task,
    replies[0].isError ? "second task" : "first task",
  );
});
test("only an assigned architect receives an attempt-scoped MCP registration", (t) => {
  const { spec, tool } = fixture(t);
  for (const adapter of ["claude", "codex"]) {
    const args = architect({ ...spec, adapter }).args;
    assert(args.join(" ").includes(tool.jobId));
    assert(args.includes(adapter === "claude" ? "--mcp-config" : "-c"));
    const disabled = architect({
      ...spec,
      adapter,
      instructions: undefined,
      tool: undefined,
    });
    const launch = [...disabled.args, ...(disabled.files ?? [])].join(" ");
    assert(!launch.includes("mcp_servers.aeolus"));
    assert(!launch.includes("--mcp-config"));
    assert(!launch.includes("To delegate"));
  }
});
test("the worker accepts a task in a language without word spaces", (t) => {
  const { tool } = fixture(t);
  const task = "检查构建结果";
  writeFileSync(tool.file, JSON.stringify({ category: "tests", task }));
  assert.equal(staged(tool).task, task);
});
test("the worker validates the staged request independently of the tool process", (t) => {
  const { tool } = fixture(t);
  for (const invalid of [
    { category: "other" },
    { task: null },
    { task: "unknown" },
    { task: " " },
    { task: "x".repeat(32001) },
    { resume: 1 },
    { complexity: "max" },
    { complexity: null },
    { effort: "max" },
    { executorTarget: { effort: "max" } },
    { checkAfter: "59s" },
    { checkAfter: "8d" },
    { checkAfter: 3600 },
  ]) {
    writeFileSync(
      tool.file,
      JSON.stringify({ category: "code", task: "inspect changes", ...invalid }),
    );
    assert.throws(() => staged(tool), /Invalid/);
  }
});
for (const mode of [
  "completed",
  "declined",
  "clarified",
  "corrected",
  "malformed",
  "question",
  "failed",
  "rejected",
  "delayed exit",
]) {
  test("staged work after " + mode, async (t) => {
    const { base, tool, spec } = fixture(t);
    const task = { category: "code", task: "modify tests" };
    if (["declined", "clarified", "corrected"].includes(mode))
      writeFileSync(tool.file + ".declined", "");
    if (mode !== "declined" && mode !== "clarified")
      writeFileSync(
        tool.file,
        mode === "malformed" ? "{" : JSON.stringify(task),
      );
    let probes = 0;
    if (mode === "delayed exit") {
      const kill = process.kill.bind(process);
      t.mock.method(process, "kill", (pid: number, signal: number) => {
        if (pid < 0 && signal === 0 && !probes++) return true;
        return kill(pid, signal);
      });
    }
    await runWorker(base, spec, (s) => {
      const cli = architect(s);
      const result = {
        type: "result",
        result:
          mode === "question" || mode === "clarified"
            ? '{"question":"Which?"}'
            : "Executor started",
        is_error: mode === "failed",
        user_message_uuids: [s.commandId],
      };
      const frames = [
        {
          type: "command_lifecycle",
          command_uuid: s.commandId,
          state: mode === "rejected" ? "rejected" : "completed",
        },
        result,
      ];
      return {
        ...cli,
        bin: process.execPath,
        args: [
          "-e",
          "process.stdin.once('data',()=>console.log(" +
            JSON.stringify(frames.map((v) => JSON.stringify(v)).join("\n")) +
            "))",
        ],
      };
    });
    const done = JSON.parse(readFileSync(base + ".done", "utf8"));
    assert.notEqual(done.error, "Executor started");
    assert.notEqual(done.result, "Executor started");
    assert(
      !done.replies?.some(
        (r: { text: string }) => r.text === "Executor started",
      ),
    );
    if (mode === "declined") {
      assert.match(done.question, /No assignment was staged/);
      assert(!done.delegate);
    } else if (mode === "clarified") {
      assert.equal(done.question, "Which?");
      assert(!done.delegate);
    } else if (["completed", "corrected", "delayed exit"].includes(mode)) {
      assert.deepEqual(done.delegate, { ...task, jobId: tool.jobId });
      assert.equal(done.result, "");
    } else {
      assert(!done.delegate);
      assert(done.error);
    }
  });
}

test("wait capability is independent of delegation and cannot renew or expose arguments", async (t) => {
  const { tool } = fixture(t);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = delegationServer({
    ...tool,
    categories: [],
    waitAttempt: "current",
  });
  const client = new Client({ name: "test", version: "1" });
  await server.connect(a);
  await client.connect(b);
  t.after(async () => {
    await client.close();
    await server.close();
  });
  assert.deepEqual(
    (await client.listTools()).tools.map((x) => x.name),
    ["report_wait"],
  );
  const call = (args: Record<string, string>) =>
    client.callTool({ name: "report_wait", arguments: args });
  const start = {
    action: "start",
    duration: "2h",
    reason: "CI checks",
    interval: "60s",
  };
  for (const args of [
    { action: "end" },
    { ...start, reason: "private text" },
    { ...start, duration: "8d" },
    { ...start, interval: "1d" },
    { ...start, cmd: "secret" },
  ])
    assert((await call(args)).isError);
  const race = await Promise.all([call(start), call(start)]);
  assert.equal(race.filter((x) => !x.isError).length, 1);
  assert.equal(
    JSON.parse(readFileSync(tool.file + ".wait", "utf8")).attempt,
    "current",
  );
  assert(!(await call({ action: "end" })).isError);
  assert((await call(start)).isError);
});

test("concurrent project waits survive restart and retire independently without delegation", async (t) => {
  const { setup, calls } = await import("./fixture.ts");
  const { mkdirSync } = await import("node:fs");
  const f = await setup({
    architect: { adapter: "claude" },
    modules: {
      delegation: { enabled: false },
      quota: { enabled: false },
    },
  });
  const clients: Client[] = [];
  const ids: string[] = [];
  t.after(async () => {
    for (const client of clients) await client.close();
    for (const id of ids) {
      if (
        (await f.api()).runs.find((r: Run) => r.id === id)?.status === "running"
      )
        await f.api("runs/" + id + "/cancel", {});
    }
    await f.until((s) => s.runs.every((r: Run) => r.status !== "running"));
    await f.close();
  });
  const other = f.dir + "/other";
  mkdirSync(other);
  for (const cwd of [f.cwd, other]) {
    const { runId } = await f.follow("block", "claude", cwd);
    ids.push(runId);
    await f.until((s) =>
      s.runs.some((r: Run) => r.id === runId && r.activity?.completed),
    );
    const { args, system } = calls(cwd)[0];
    assert.match(system, /report_wait/);
    const server = JSON.parse(args[args.indexOf("--mcp-config") + 1]).mcpServers
      .aeolus;
    const client = new Client({ name: "fixture", version: "1" });
    clients.push(client);
    await client.connect(new StdioClientTransport(server));
    const reason = cwd === f.cwd ? "Build" : "CI checks";
    assert(
      !(
        await client.callTool({
          name: "report_wait",
          arguments: { action: "start", duration: "5m", reason },
        })
      ).isError,
    );
  }
  const both = await f.until(
    (s) => s.runs.filter((r: Run) => r.externalWait).length === 2,
  );
  await f.restart();
  const snapshot = await f.api();
  assert.deepEqual(
    snapshot.runs.map((r: Run) => r.externalWait),
    both.runs.map((r: Run) => r.externalWait),
  );
  assert(
    !(
      await clients[0].callTool({
        name: "report_wait",
        arguments: { action: "end" },
      })
    ).isError,
  );
  const next = await f.until(
    (s) => !s.runs.find((r: Run) => r.id === ids[0]).externalWait,
  );
  assert.equal(
    next.runs.find((r: Run) => r.id === ids[1]).externalWait.reason,
    "CI checks",
  );
});
