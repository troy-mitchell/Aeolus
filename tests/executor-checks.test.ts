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
