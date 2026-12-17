// Real project clients, a disposable profile and synthetic loopback replies.
// Run a short shell tool, interrupt a blocked tool, then verify one correction.
import assert from "node:assert/strict";
import {
  spawn,
  spawnSync,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { architect } from "../src/modules/architects/index.ts";
import { withPrivateInputs } from "../src/core/launch.ts";
import { request } from "../src/modules/architects/codex/protocol.ts";
import { reply } from "./replies.ts";

async function exercise(adapter: "claude" | "codex") {
  const claude = adapter === "claude";
  const home = mkdtempSync(join(tmpdir(), "aeolus-interrupt-"));
  const marker = join(home, "active");
  const prompt = "Start the sample step";
  const correction = "Return the revised result";
  const answer = "Revised result";
  const commandId = crypto.randomUUID(),
    next = crypto.randomUUID(),
    control = crypto.randomUUID();
  const calls: { initial: boolean; correction: boolean }[] = [];
  const server = createServer(async (req, res) => {
    const path = claude ? "/v1/messages" : "/v1/responses";
    if (req.method !== "POST" || req.url?.split("?")[0] !== path)
      return void res.writeHead(404).end();
    let raw = "";
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    const index = calls.push({
      initial: raw.includes(prompt),
      correction: raw.includes(correction),
    });
    if (index > 3) return void res.writeHead(400).end();
    const command =
      index === 1 ? "printf ready" : "printf '%s' $$ > active; exec sleep 40";
    const tool = claude
      ? { name: "Bash", args: { command } }
      : { name: "exec_command", args: { cmd: command, yield_time_ms: 30000 } };
    reply(
      res,
      adapter,
      body,
      index,
      answer,
      index <= 2 ? { ...tool, native: true } : undefined,
    );
  });
  const original = process.cwd();
  let dispose: (() => void) | undefined,
    child: ChildProcessWithoutNullStreams | undefined,
    timer: NodeJS.Timeout | undefined;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address !== "string");
    const url = "http://127.0.0.1:" + address.port;
    writeFileSync(
      join(home, "config.toml"),
      [
        'model_provider="fixture"',
        'model="gpt-5.4"',
        "[model_providers.fixture]",
        'name="Local fixture"',
        'base_url="' + url + '/v1"',
        'wire_api="responses"',
        "requires_openai_auth=false",
        "supports_websockets=false",
      ].join("\n"),
    );
    const env = {
      HOME: home,
      PATH: process.env.PATH,
      CODEX_HOME: home,
      CLAUDE_CONFIG_DIR: home,
      ANTHROPIC_API_KEY: "fixture",
      ANTHROPIC_BASE_URL: url,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    };
    process.chdir(home);
    const version = spawnSync(adapter, ["--version"], {
      env,
      timeout: 10000,
      encoding: "utf8",
    });
    assert.equal(version.status, 0, "Install " + adapter + " on PATH");
    const cli = architect({
      adapter,
      session: crypto.randomUUID(),
      commandId,
      resume: false,
      prompt,
    });
    dispose = cli.dispose;
    const proc = (child = withPrivateInputs(
      home,
      cli.files,
      (fds) =>
        spawn(cli.bin, cli.args, {
          env,
          cwd: home,
          detached: true,
          stdio: ["pipe", "pipe", "pipe", ...fds],
        }) as ChildProcessWithoutNullStreams,
    ));
    const closed = once(proc, "close");
    proc.stderr.resume();
    proc.stdin.on("error", () => {});
    const write = (line: string) => proc.stdin.write(line);
    const activity: string[] = [];
    cli.bind!(write, (update) => {
      if (update.type === "activity") activity.push(update.event.kind);
    });
    const starts: string[] = [],
      ends: string[] = [];
    let threadId = "",
      turnId = "",
      interrupt = false,
      ack = false,
      stopped = false;
    let sent = 0,
      consumed = 0,
      replies = 0;
    function correct() {
      if (!ack || (!claude && !stopped) || sent) return;
      sent++;
      write(
        claude
          ? cli.input(next, correction)
          : request("correction", "turn/start", {
              threadId,
              clientUserMessageId: next,
              input: [{ type: "text", text: correction }],
            }),
      );
    }
    const check = setInterval(() => {
      if (
        interrupt ||
        starts.length < 2 ||
        !existsSync(marker) ||
        (!claude && !turnId)
      )
        return;
      interrupt = true;
      write(
        claude
          ? JSON.stringify({
              type: "control_request",
              request_id: control,
              request: { subtype: "interrupt" },
            }) + "\n"
          : request(control, "turn/interrupt", { threadId, turnId }),
      );
    }, 20);
    timer = setTimeout(() => {
      if (proc.pid)
        try {
          process.kill(-proc.pid, "SIGKILL");
        } catch {}
    }, 25000);
    try {
      write(cli.input(commandId, prompt));
      for await (const line of createInterface({ input: proc.stdout })) {
        const e = JSON.parse(line);
        if (!interrupt) cli.read(line);
        if (claude) {
          const blocks = e.message?.content;
          if (Array.isArray(blocks))
            for (const part of blocks) {
              if (part.type === "tool_use" && part.name === "Bash")
                starts.push(part.id);
              if (part.type === "tool_result" && !part.is_error)
                ends.push(part.tool_use_id);
            }
          if (
            e.type === "control_response" &&
            e.response?.request_id === control
          )
            ack = e.response.subtype === "success";
          if (e.type === "command_lifecycle") {
            if (e.command_uuid === commandId && e.state === "cancelled")
              stopped = true;
            if (e.command_uuid === next && e.state === "completed") consumed++;
          }
          if (
            e.type === "result" &&
            !e.is_error &&
            e.user_message_uuids?.includes(next) &&
            e.result === answer
          )
            replies++;
        } else {
          const p = e.params;
          if (e.method === "turn/started" && !interrupt) {
            threadId = p.threadId;
            turnId = p.turn.id;
          }
          if (
            p?.threadId === threadId &&
            p?.turnId === turnId &&
            p.item?.type === "commandExecution"
          ) {
            if (e.method === "item/started") starts.push(p.item.id);
            if (e.method === "item/completed" && p.item.exitCode === 0)
              ends.push(p.item.id);
          }
          if (e.id === control) ack = !!e.result && !e.error;
          if (
            e.method === "turn/completed" &&
            p.threadId === threadId &&
            p.turn.id === turnId
          )
            stopped = p.turn.status === "interrupted";
          if (
            e.method === "item/completed" &&
            p.threadId === threadId &&
            p.item.clientId === next
          )
            consumed++;
          if (
            e.method === "item/completed" &&
            p.threadId === threadId &&
            p.item.type === "agentMessage" &&
            p.item.text === answer
          )
            replies++;
          if (e.method === "turn/completed" && p.turn.status === "completed")
            proc.stdin.end();
        }
        correct();
        if (claude && consumed && replies) proc.stdin.end();
      }
      const [code] = await closed;
      assert.equal(code, 0);
    } finally {
      clearInterval(check);
    }
    assert.deepEqual(activity, ["tool.started", "tool.ended", "tool.started"]);
    assert.equal(starts.length, 2);
    assert.equal(new Set(starts).size, 2);
    assert.deepEqual(ends, [starts[0]]);
    assert(interrupt && ack && stopped);
    assert.deepEqual([sent, consumed, replies], [1, 1, 1]);
    assert.deepEqual(
      calls.map((c) => c.correction),
      [false, false, true],
    );
    assert(calls[0].initial);
    const pid = Number(readFileSync(marker, "utf8"));
    assert(Number.isSafeInteger(pid) && pid > 1);
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let n = 0; n < 40 && alive(); n++) await delay(25);
    assert(!alive(), "Interrupted command is still running");
    console.log(
      version.stdout.trim(),
      "two tool starts, normal completion, interrupt, command exit and one correction verified on loopback",
    );
  } finally {
    clearTimeout(timer);
    if (child?.pid && child.exitCode === null && !child.signalCode) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
      await once(child, "close").catch(() => {});
    }
    server.closeAllConnections();
    server.close();
    dispose?.();
    process.chdir(original);
    rmSync(home, { recursive: true, force: true });
  }
}
for (const adapter of ["claude", "codex"] as const) await exercise(adapter);
