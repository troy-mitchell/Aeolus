import test from "node:test";
import assert from "node:assert/strict";
import { checks } from "../src/modules/executors/pi/checks.ts";
import type { LogHost } from "../src/modules/executors/pi/logs.ts";

function fixture() {
  let run!: Parameters<NonNullable<LogHost["registerTool"]>>[0]["execute"];
  const events = new Map<string, (event: any, ctx: any) => unknown>();
  const calls: { finish: (code: number) => void; signal: AbortSignal }[] = [];
  const ctx = {
    cwd: process.cwd(),
    executeTool(name: string, args: any, { signal }: { signal: AbortSignal }) {
      assert.equal(name, "bash");
      assert.equal(args.command, "example");
      assert.equal(args.timeout, 900);
      const barrier = Promise.withResolvers<unknown>();
      calls.push({
        signal,
        finish: (code) =>
          barrier.resolve({
            isError: code !== 0,
            result: {
              content: [{ type: "text", text: "private" }],
              structuredContent: { exit_code: code },
            },
          }),
      });
      signal.addEventListener("abort", () => barrier.reject(Error("aborted")));
      return barrier.promise;
    },
  };
  checks(
    {
      on(name, f) {
        events.set(name, f);
      },
      registerTool(t) {
        run = t.execute;
      },
    },
    () => "opaque",
  );
  return {
    calls,
    execute: (args: object) => run("id", args, undefined, null, ctx),
    fire: (name: string, signal?: AbortSignal) =>
      events.get(name)!(
        { entries: [], message: { stopReason: "toolUse" } },
        { signal },
      ) as any,
  };
}
const background = { command: "example", background: true };
test("a foreground check awaits native Bash and preserves failure and output", async () => {
  const f = fixture();
  const pending = f.execute({ command: "example" });
  f.calls[0].finish(3);
  const result = await pending;
  assert(result.isError);
  assert.match(result.content[0].text, /exit 3.*\nprivate/);
});
test("background checks deliver once out of order and drain before settling", async () => {
  const f = fixture();
  await f.execute(background);
  await f.execute(background);
  assert.equal(await f.fire("turn_end"), undefined);
  f.calls[1].finish(0);
  await new Promise((resolve) => setImmediate(resolve));
  const note = await f.fire("turn_end");
  assert.match(
    note.entries[0].content,
    /Check 2 command succeeded exit 0.*opaque/,
  );
  assert(!JSON.stringify(note).includes("private"));
  assert.equal(note.continue, undefined);
  const drain = f.fire("agent_before_settle");
  f.calls[0].finish(1);
  const final = await drain;
  assert.equal(final.continue, true);
  assert.match(final.entries[0].content, /Check 1 failed/);
  assert.equal(await f.fire("agent_before_settle"), undefined);
});
test("a single wait consumes all notices and abort cannot schedule a late turn", async () => {
  const f = fixture();
  await f.execute(background);
  const wait = f.execute({});
  f.calls[0].finish(0);
  assert.match((await wait).content[0].text, /Check 1 command succeeded/);
  assert.equal(await f.fire("agent_before_settle"), undefined);
  for (let i = 0; i < 4; i++) await f.execute(background);
  await assert.rejects(f.execute(background), /pending/);
  const abort = new AbortController();
  const drain = f.fire("agent_before_settle", abort.signal);
  abort.abort();
  assert.equal(await drain, undefined);
  assert(f.calls.slice(1).every((c) => c.signal.aborted));
  f.fire("session_shutdown");
  await assert.rejects(f.execute(background), /cancelled/);
});

test("verification lookup binds unchanged inputs, never executes and loses stale success", async (t) => {
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const dir = mkdtempSync("/tmp/aeolus-evidence-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let entries: unknown[] = [];
  let run!: Parameters<NonNullable<LogHost["registerTool"]>>[0]["execute"];
  let count = 0,
    code = 0,
    mutate = false;
  const ctx = {
    cwd: dir,
    sessionManager: { getBranch: () => entries },
    async executeTool() {
      count++;
      if (mutate) writeFileSync(dir + "/source", "changed");
      return {
        isError: code !== 0,
        result: {
          content: [{ type: "text", text: "private-output" }],
          structuredContent: { exit_code: code },
        },
      };
    },
  };
  checks(
    {
      on() {},
      registerTool(t) {
        run = t.execute;
      },
      appendEntry(customType, data) {
        entries.push({ type: "custom", customType, data });
      },
    },
    () => "log",
  );
  const scope = {
    level: "focused",
    configuration: "config-v2",
    environment: "toolchain-1",
  };
  const request = async (compareOnly: boolean, extra: object = {}) =>
    (
      await run(
        "id",
        { command: "private-command", evidence: scope, compareOnly, ...extra },
        undefined,
        null,
        ctx,
      )
    ).content[0].text;
  assert.match(await request(true), /No matching/);
  await request(false);
  entries = JSON.parse(JSON.stringify(entries));
  assert(!JSON.stringify(entries).includes("private"));
  assert.match(await request(true), /Matching command/);
  assert.match(await request(true), /restored inputs.*rebuilt/);
  for (const key of ["configuration", "environment", "level"]) {
    assert.match(
      await request(true, {
        evidence: { ...scope, [key]: key === "level" ? "full" : "new" },
      }),
      /No matching/,
    );
  }
  assert.match(await request(true, { command: "other" }), /No matching/);
  assert.equal(count, 1);
  code = 1;
  await request(false);
  assert.match(await request(true), /No matching/);
  code = 0;
  await request(false);
  writeFileSync(dir + "/source", "edit");
  assert.match(await request(true), /No matching/);
  mutate = true;
  await request(false);
  assert.match(await request(true), /No matching/);
  assert.equal(count, 4);
  const { recordCheck } =
    await import("../src/modules/executors/pi/evidence.ts");
  const host = {
    appendEntry(customType: string, data: unknown) {
      entries.push({ type: "custom", customType, data });
    },
  };
  const first = recordCheck(host, ctx, "private-command", scope)!;
  const second = recordCheck(host, ctx, "private-command", scope)!;
  second(60, 1, true);
  first(120, 0, false);
  assert.match(await request(true), /No matching/);
});

test("cancelling one submitted check delivers its outcome once and leaves siblings running", async () => {
  const f = fixture();
  assert.match((await f.execute(background)).content[0].text, /submitted/);
  await f.execute(background);
  const note = await f.execute({ cancel: 1 });
  assert(note.isError);
  assert.match(note.content[0].text, /Completion unknown/);
  assert(f.calls[0].signal.aborted);
  assert(!f.calls[1].signal.aborted);
  await assert.rejects(f.execute({ cancel: 1 }), /delivered/);
  f.calls[1].finish(0);
  const rest = await f.execute({});
  assert.doesNotMatch(rest.content[0].text, /Check 1/);
  assert.match(rest.content[0].text, /Check 2 command succeeded/);
  assert.equal(await f.fire("agent_before_settle"), undefined);
});
test("a managed check rejects a redundant SSH hop before submitting work", async () => {
  const f = fixture();
  for (const command of [
    "ssh build 'make test'",
    "ssh -o BatchMode=yes -o ConnectTimeout=15 build 'make test'",
    "  /usr/bin/ssh -T -oBatchMode=yes -- 'build' 'make test'",
  ]) {
    for (const background of [false, true]) {
      const result = await f.execute({ host: "build", command, background });
      assert(result.isError);
      assert.match(result.content[0].text, /host already opens SSH/);
      assert.match(result.content[0].text, /No command was launched/);
      assert.doesNotMatch(result.content[0].text, /make test|Remote token/);
    }
  }
  assert.equal(f.calls.length, 0);
  assert.equal(await f.fire("agent_before_settle"), undefined);
  const ok = await f.execute({ command: "example", background: true });
  assert.match(ok.content[0].text, /^Check 1 submitted/);
  f.calls[0].finish(0);
  assert.match((await f.execute({})).content[0].text, /succeeded exit 0/);
});

test("native SSH checks distinguish failed setup, confirmed status and lost transport", async () => {
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const dir = mkdtempSync("/tmp/ae-remote-");
  let run!: Parameters<NonNullable<LogHost["registerTool"]>>[0]["execute"];
  checks(
    {
      on() {},
      registerTool(t) {
        run = t.execute;
      },
    },
    () => "opaque",
  );
  let calls = 0;
  let mode = "run";
  const ctx = {
    cwd: dir,
    async executeTool(name: string, args: { command: string }) {
      calls++;
      assert.equal(name, "bash");
      if (mode === "disconnect") throw Error("lost");
      if (mode === "status") {
        assert.match(args.command, /pgrep/);
        return {
          isError: false,
          result: { structuredContent: { exit_code: 0 }, content: [] },
        };
      }
      if (mode === "stale")
        return {
          isError: false,
          result: {
            structuredContent: { exit_code: 0 },
            content: [{ text: "launched\nAEOLUS_EXIT_old=0" }],
          },
        };
      // Replace transport only and execute the real remote shell envelope.
      const script = 'ssh(){ bash -c "${!#}"; }; ' + args.command;
      const res = spawnSync("bash", ["-c", script], {
        cwd: dir,
        encoding: "utf8",
        timeout: 30000,
      });
      return {
        isError: res.status !== 0,
        result: {
          structuredContent: { exit_code: res.status },
          content: [{ type: "text", text: res.stdout }],
        },
      };
    },
  };
  const check = (body: object) => run("id", body, undefined, null, ctx);
  const command = "printf '%s' 'hello world'";
  try {
    for (const host of ["-F", "test;echo", "dev x", "user@-bad"])
      await assert.rejects(check({ command, host }), /host/);
    assert(
      (await check({ host: "build", command: "grep -r foo /proc" })).isError,
    );
    assert.equal(calls, 0);
    const ok = await check({ host: "build", command });
    assert.match(ok.content[0].text, /succeeded exit 0/);
    const failed = await check({
      host: "build",
      command: "echo setup > missing/file; echo launched",
    });
    assert(failed.isError);
    assert.doesNotMatch(failed.content[0].text, /launched/);
    mode = "stale";
    assert((await check({ host: "build", command })).isError);
    mode = "disconnect";
    const lost = await check({ host: "build", command });
    assert(lost.isError);
    const inspect = lost.content[0].text.match(/[a-f0-9-]{36}/)?.[0];
    assert(inspect);
    mode = "status";
    const state = await check({ host: "build", inspect });
    assert.match(state.content[0].text, /still active/);
    assert.equal(calls, 5);
    // Fake transport is essential here. Never invoke a real nested client.
    mode = "disconnect";
    for (const command of [
      "ssh other true",
      "ssh user@build true",
      "ssh -J jump build true",
      "ssh -p 2222 build true",
      "ssh -oHostName=other build true",
      "printf '%s' 'ssh build true'",
    ]) {
      const reply = await check({ host: "build", command });
      assert.match(reply.content[0].text, /Remote completion unknown/, command);
    }
    assert.equal(calls, 11);
    mode = "run";
    const source =
      "cat > sample.c <<'CODE'\n// don't detach\ncopy(&src, &dst);\nCODE\n";
    const refused = await check({
      host: "build",
      command: source + "make & echo launched",
    });
    assert(refused.isError);
    assert.match(refused.content[0].text, /detached/);
    assert.equal(calls, 11);
    const inspected = await check({
      host: "build",
      command: source + "grep -F 'copy(' sample.c",
    });
    assert.match(
      inspected.content[0].text,
      /succeeded exit 0.*\ncopy\(&src, &dst\);/,
    );
    assert.equal(calls, 12);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unsafe tool version probe never reaches local or remote Bash", async () => {
  const f = fixture();
  for (const args of [
    { command: "west twister --version" },
    { command: "west twister --version", host: "build", background: true },
  ]) {
    const result = await f.execute(args);
    assert(result.isError);
    assert.match(result.content[0].text, /west twister --help/);
  }
  assert.equal(f.calls.length, 0);
  assert.equal(await f.fire("agent_before_settle"), undefined);
});
