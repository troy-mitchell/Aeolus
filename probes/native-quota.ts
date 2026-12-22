// Installed Claude Code, a disposable home and a synthetic local provider.
import assert from "node:assert/strict";
import {
  spawn,
  spawnSync,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { withPrivateInputs } from "../src/core/launch.ts";
import { architect, type Update } from "../src/modules/architects/index.ts";
import { reply } from "./replies.ts";

function reject(res: ServerResponse) {
  const reset = String(Math.floor(Date.now() / 1000) + 7);
  res
    .writeHead(429, {
      "content-type": "application/json",
      "anthropic-ratelimit-unified-status": "rejected",
      "anthropic-ratelimit-unified-reset": reset,
      "anthropic-ratelimit-unified-representative-claim": "five_hour",
      "anthropic-ratelimit-unified-5h-status": "rejected",
      "anthropic-ratelimit-unified-5h-reset": reset,
      "anthropic-ratelimit-unified-5h-utilization": "1",
      "retry-after": "6",
    })
    .end(
      JSON.stringify({
        type: "error",
        error: { type: "rate_limit_error", message: "fixture limit" },
      }),
    );
}

async function exercise(restart: boolean) {
  const home = mkdtempSync(join(tmpdir(), "aeolus-native-quota-"));
  const saved = process.env.CLAUDE_CONFIG_DIR;
  const session = crypto.randomUUID();
  const childPrompt = "Count the synthetic sample";
  const continuation = "Finish the same sample";
  const correction = "Continue the earlier helper";
  const marker = "child-context-" + crypto.randomUUID();
  let task = "",
    index = 0,
    childCalls = 0,
    revivals = 0,
    stopped = false,
    restored = false;
  let pid: number | undefined;
  let failure: unknown;
  function signal(sig: NodeJS.Signals) {
    if (!pid) return;
    try {
      process.kill(-pid, sig);
    } catch {}
  }
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url?.split("?")[0] !== "/v1/messages") {
      res.writeHead(404).end();
      return;
    }
    try {
      let body = "";
      for await (const b of req) body += b;
      const data = JSON.parse(body);
      const messages = JSON.stringify(data.messages);
      const number = ++index;
      assert(number <= 12, "Unexpected additional requests");
      function tool(name: string, args: object) {
        reply(res, "claude", data, number, "", { name, args, native: true });
      }
      if (number === 1)
        return tool("Agent", {
          subagent_type: "general-purpose",
          description: "Check a sample",
          prompt: childPrompt,
          run_in_background: true,
        });
      const child = data.messages[0]?.content?.some?.(
        (p: any) => p.text === childPrompt,
      );
      if (child) {
        childCalls++;
        if (!restart && childCalls === 1) return reject(res);
        if (restart) {
          if (childCalls === 1)
            return tool("Bash", { command: "printf " + marker });
          const history = data.messages.some((m: any) =>
            m.content?.some?.(
              (p: any) =>
                p.type === "tool_result" &&
                JSON.stringify(p.content)?.includes(marker),
            ),
          );
          assert(history, "Missing earlier tool result");
          if (!stopped) {
            stopped = true;
            signal("SIGTERM");
            return;
          }
          assert(messages.includes(continuation), "Missing continuation");
          restored = true;
        }
      } else if (restart) {
        // Keep the first parent call open until the child's tool has returned.
        if (!stopped) return;
        if (!revivals && messages.includes(correction)) {
          assert(task);
          revivals++;
          return tool("SendMessage", {
            to: task,
            message: continuation,
            summary: "Continue sample",
          });
        }
      }
      reply(res, "claude", data, number, "Done");
    } catch (e) {
      failure ??= e;
      res.destroy();
      signal("SIGKILL");
    }
  });
  try {
    process.env.CLAUDE_CONFIG_DIR = home;
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address !== "string");
    const env = {
      HOME: home,
      PATH: process.env.PATH,
      IS_SANDBOX: process.env.IS_SANDBOX,
      CLAUDE_CONFIG_DIR: home,
      ANTHROPIC_API_KEY: "fixture",
      ANTHROPIC_BASE_URL: "http://127.0.0.1:" + address.port,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    };
    const version = spawnSync("claude", ["--version"], {
      env,
      cwd: home,
      timeout: 10000,
      encoding: "utf8",
    });
    assert.equal(version.status, 0, "Install claude on PATH");
    async function run(previousAgentSlots?: (string | null)[]) {
      const commandId = crypto.randomUUID();
      const prompt = previousAgentSlots
        ? correction
        : "Start a synthetic helper";
      const cli = architect({
        adapter: "claude",
        work: { cwd: home, root: home },
        session,
        commandId,
        prompt,
        preferNativeWait: true,
        resume: !!previousAgentSlots,
        previousAgentSlots,
      });
      const proc = withPrivateInputs(
        home,
        cli.files,
        (fds) =>
          spawn(cli.bin, cli.args, {
            env: { ...cli.defaults, ...env },
            cwd: home,
            detached: true,
            stdio: ["pipe", "pipe", "pipe", ...fds],
          }) as ChildProcessWithoutNullStreams,
      );
      pid = proc.pid;
      const closed = once(proc, "close");
      const timeout = setTimeout(() => {
        failure ??= Error("Client deadline elapsed");
        signal("SIGKILL");
      }, 24000);
      proc.stderr.resume();
      proc.stdin.on("error", () => {});
      const events: Update[] = [];
      const write = (line: string) => {
        if (line) proc.stdin.write(line);
      };
      cli.bind!(write, (e) => events.push(e));
      let replies = 0;
      try {
        write(cli.input(commandId, prompt));
        for await (const line of createInterface({ input: proc.stdout })) {
          const frame = JSON.parse(line);
          if (
            frame.subtype === "task_started" &&
            frame.task_type === "local_agent"
          ) {
            if (!task) task = frame.task_id;
            assert.equal(frame.task_id, task, "Unexpected replacement child");
          }
          const update = cli.read(line);
          if (!update) continue;
          events.push(update);
          if (
            update.type === "reply" &&
            update.commandIds?.includes(commandId)
          ) {
            assert(!update.outcome.error);
            if (!replies++) proc.stdin.end();
          }
        }
        const [code] = await closed;
        pid = undefined;
        if (failure) throw failure;
        const rows = events.flatMap((e) =>
          e.type === "activity" &&
          e.event.subagent &&
          "slot" in e.event.subagent
            ? [e.event.subagent]
            : [],
        );
        assert(rows.length && rows.every((r) => r.slot === 1));
        assert(task && !JSON.stringify(rows).includes(task));
        if (restart && !previousAgentSlots) {
          assert(stopped);
          const slots = cli.agentSlots?.();
          assert(slots?.[0]);
          return slots;
        }
        assert.equal(code, 0);
        assert.equal(replies, 1);
        assert.equal(rows.at(-1)?.status, "completed");
        if (restart) {
          assert(restored && revivals === 1 && childCalls === 3);
          assert.equal(rows[0].status, "unknown");
          assert(rows[0].previousSession);
          assert(rows.slice(1).every((r) => !r.previousSession));
          const revival = events.findIndex(
            (e) =>
              e.type === "activity" &&
              e.event.subagent &&
              "slot" in e.event.subagent &&
              e.event.subagent.resumed,
          );
          assert(revival > 0);
          assert(
            events
              .slice(0, revival)
              .some(
                (e) =>
                  e.type === "activity" &&
                  e.event.note?.kind === "title" &&
                  e.event.note.text === "Check a sample",
              ),
          );
          assert(rows.at(-1)?.resumed);
        } else {
          assert(rows.every((r) => !r.previousSession));
          assert.equal(childCalls, 2);
          assert(
            events.some(
              (e) => e.type === "quota" && e.nativeRetryAt && !e.rejected,
            ),
          );
        }
      } finally {
        clearTimeout(timeout);
        signal("SIGKILL");
        await closed.catch(() => {});
        pid = undefined;
        cli.dispose?.();
      }
    }
    const slots = await run();
    if (restart) {
      assert(slots);
      await run(slots);
    }
    console.log(
      version.stdout.trim(),
      restart
        ? "resumed original child with tool history"
        : "retried child after plan limit",
      childCalls,
      "child requests",
    );
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
    server.close();
    server.closeAllConnections();
    rmSync(home, { recursive: true, force: true });
  }
}

await exercise(false);
await exercise(true);
