// Run one assignment with the native App Server. The worker starts this
// program, gives it the task on stdin and takes stdout as the report, so
// nothing else may be written there. A failure names its kind on stderr.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { activityLabel, validSample } from "../../../contracts/activity.ts";
import type { ExecutorObservation } from "../../../contracts/executor.ts";
import { projectGuidance, servers } from "../../profiles/index.ts";
import { activityWriter } from "../../supervision/writer.ts";
import { guidance, peerNotice } from "../guidance.ts";
import { failureKind, refusal, resetTime, type TurnError } from "./failure.ts";
import { prepareHome } from "./profile.ts";
import { savedThread, saveThread, threadId } from "./session.ts";

const { values: input } = parseArgs({
  options: {
    home: { type: "string" },
    directory: { type: "string" },
    session: { type: "string" },
    resume: { type: "boolean" },
    model: { type: "string" },
    effort: { type: "string" },
    instructions: { type: "string" },
    skills: { type: "string" },
    mcp: { type: "string" },
    peers: { type: "string" },
    activity: { type: "string" },
    observation: { type: "string" },
    // A recovery check sends one request and may not touch anything.
    check: { type: "boolean" },
  },
});

const tools: Record<string, string> = {
  commandExecution: "bash",
  fileChange: "edit",
  mcpToolCall: "tool",
  webSearch: "tool",
  dynamicToolCall: "tool",
  collabAgentToolCall: "tool",
  imageGeneration: "tool",
};
const outputMs = 30000;
// The report is complete. Do not wait for ever for the client to leave.
const exitMs = 5000;

const operationId = (id: unknown) =>
  createHash("sha256").update(String(id)).digest("hex").slice(0, 40);

type Turn = { status?: string; error?: TurnError };

function appServer(dir: string, notify: (method: string, params: any) => void) {
  const env: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: dir };
  delete env.CODEX_SQLITE_HOME;
  // Stay in the worker's process group. Its signals have to reach Codex.
  const child = spawn("codex", ["app-server", "--listen", "stdio://"], {
    env,
    stdio: ["pipe", "pipe", "ignore"],
  });
  type Reply = {
    method: string;
    done(result: any): void;
    fail(e: Error): void;
  };
  const waiting = new Map<number, Reply>();
  let sent = 0;
  let stopped = false;
  const closed = new Promise<void>((resolve) => {
    const end = () => {
      stopped = true;
      for (const { fail } of waiting.values()) fail(Error("Codex ended"));
      waiting.clear();
      notify("closed", undefined);
      resolve();
    };
    child.once("error", end).once("close", end);
  });
  const write = (value: unknown) => {
    if (child.stdin.writable) child.stdin.write(JSON.stringify(value) + "\n");
  };
  child.stdin.on("error", () => {});
  createInterface({ input: child.stdout }).on("line", (line) => {
    let event: any;
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof event?.method === "string") {
      if (event.id === undefined) return notify(event.method, event.params);
      // Nobody can answer a question or an approval during an assignment.
      return write({
        id: event.id,
        error: { code: -32601, message: "Unsupported server request" },
      });
    }
    const reply = waiting.get(event?.id);
    waiting.delete(event?.id);
    if (event?.error || !event?.result)
      reply?.fail(Error("Codex refused " + reply.method));
    else reply?.done(event.result);
  });
  return {
    child,
    closed,
    notice: (method: string) => write({ method }),
    // `accept` runs before the next line is read, so that no event of a turn
    // can arrive before its ID is known.
    call: (method: string, params: object, accept?: (result: any) => void) =>
      new Promise<any>((resolve, fail) => {
        if (stopped) return fail(Error("Codex ended"));
        const id = ++sent;
        const done = (result: any) => {
          accept?.(result);
          resolve(result);
        };
        waiting.set(id, { method, done, fail });
        write({ id, method, params });
      }),
  };
}

function sharedServers(file: string) {
  const list = Object.entries(servers(file)).map(([name, server]) => [
    name,
    "command" in server
      ? { command: server.command, args: server.args, env: server.env }
      : { url: server.url, http_headers: server.headers },
  ]);
  return Object.fromEntries(list);
}

// Codex also offers the skills in ~/.agents/skills. Compare real paths,
// because a shared skill can be a link to one of them.
function personalSkills(listed: any, shared?: string) {
  const kept = new Set<string>();
  for (const name of shared ? readdirSync(shared) : [])
    try {
      kept.add(realpathSync(join(shared!, name, "SKILL.md")));
    } catch {
      // No skill.
    }
  return (listed.data ?? [])
    .flatMap((entry: any) => entry?.skills ?? [])
    .filter((skill: any) => skill?.scope === "user" && !kept.has(skill.path))
    .map((skill: any) => ({ path: skill.path, enabled: false }));
}

async function run() {
  const { home, directory, session, check } = input;
  if (!home || !directory || !session) throw Error("Missing Codex session");
  const task = await text(process.stdin);
  if (!task.trim()) throw Error("Missing task");
  const previous = input.resume ? savedThread(directory) : undefined;
  const everyRequestSeen = prepareHome(home, directory, check);
  const cwd = process.cwd();
  const activity = activityWriter(() => input.activity);

  let cancelled = false;
  let thread = "",
    turn = "",
    report = "";
  // Anything but the task itself. Then the request must not be repeated.
  let started = false;
  let retryAt: number | undefined;
  const errors: TurnError[] = [];
  const open = new Set<string>();
  const outputs = new Map<string, number>();
  // What arrives after the end does not belong to the result any more.
  let over = false;
  let settle: (turn?: Turn) => void;
  const settled = new Promise<Turn | undefined>((resolve) => {
    settle = (turn) => {
      over = true;
      resolve(turn);
    };
  });

  function item(value: any, ended: boolean) {
    if (typeof value?.type !== "string" || value.type === "userMessage") return;
    started = true;
    if (value.type === "agentMessage") {
      const final = value.phase == null || value.phase === "final_answer";
      if (ended && final && typeof value.text === "string") report = value.text;
      return;
    }
    if (!Object.hasOwn(tools, value.type)) return;
    // A recovery check offers no reason to use a tool.
    if (check) return settle();
    const tool = tools[value.type];
    const operation = operationId(value.id);
    if (!ended) {
      open.add(operation);
      return activity.emit({
        kind: "tool.started",
        operation,
        tool,
        label: activityLabel(tool),
      });
    }
    if (!open.delete(operation)) return;
    outputs.delete(operation);
    const failed =
      ["failed", "declined", "cancelled"].includes(value.status) ||
      (Number.isInteger(value.exitCode) && value.exitCode !== 0);
    activity.emit({
      kind: "tool.ended",
      operation,
      tool,
      outcome: failed ? "failed" : "succeeded",
    });
    if (!open.size) activity.emit({ kind: "request.started" });
  }
  function notify(method: string, params: any) {
    if (over) return;
    if (method === "closed") return settle();
    if (method === "account/rateLimits/updated") {
      retryAt = resetTime(params?.rateLimits) ?? retryAt;
      return;
    }
    if (!turn || params?.threadId !== thread) return;
    if (method === "turn/completed" && params.turn?.id === turn)
      return settle(params.turn);
    if (params.turnId !== turn) return;
    if (method === "item/started") item(params.item, false);
    else if (method === "item/completed") item(params.item, true);
    else if (method === "item/commandExecution/outputDelta") {
      const operation = operationId(params.itemId);
      const now = Date.now();
      if (
        !open.has(operation) ||
        now - (outputs.get(operation) ?? 0) < outputMs
      )
        return;
      outputs.set(operation, now);
      activity.emit({ kind: "tool.update", operation, tool: "bash" });
    } else if (method === "thread/tokenUsage/updated") {
      const last = params.tokenUsage?.last;
      const tokens = {
        context: last?.totalTokens,
        cacheRead: last?.cachedInputTokens ?? 0,
        output: last?.outputTokens ?? 0,
        reasoning: last?.reasoningOutputTokens ?? 0,
      };
      if (validSample(tokens)) activity.emit({ kind: "request.usage", tokens });
    } else if (method === "error" && params.error) {
      errors.push(params.error);
      if (check) settle({ status: "failed", error: params.error });
      else if (params.willRetry) activity.emit({ kind: "retry.scheduled" });
    }
  }

  const server = appServer(directory, notify);
  // The worker signals the whole group, so Codex ends its commands by itself.
  // A second signal would cut that short. Never report a cancelled task.
  const cancel = () => {
    cancelled = true;
    settle();
  };
  process.on("SIGTERM", cancel).on("SIGINT", cancel);

  let result: Turn | undefined;
  try {
    await server.call("initialize", {
      clientInfo: { name: "aeolus", version: "1" },
    });
    server.notice("initialized");
    const listed = await server.call("skills/list", { cwds: [cwd] });
    if (input.skills)
      await server.call("skills/extraRoots/set", {
        extraRoots: [input.skills],
      });
    const instructions = [
      ...Object.values(guidance),
      projectGuidance,
      input.instructions && readFileSync(input.instructions, "utf8"),
    ]
      .filter(Boolean)
      .join("\n");
    const revision = createHash("sha256").update(instructions).digest("hex");
    const notice = peerNotice(Number(input.peers));
    await server.call(
      previous ? "thread/resume" : "thread/start",
      {
        ...(previous && { threadId: previous.thread }),
        ...(check
          ? { ephemeral: true, baseInstructions: "Reply OK." }
          : {
              developerInstructions: [instructions, notice]
                .filter(Boolean)
                .join("\n"),
            }),
        model: input.model,
        cwd,
        approvalPolicy: "never",
        sandbox: check ? "read-only" : "danger-full-access",
        config: {
          skills: { config: personalSkills(listed, input.skills) },
          ...(input.mcp && { mcp_servers: sharedServers(input.mcp) }),
        },
      },
      ({ thread: { id } = {} as any }) => {
        if (typeof id === "string" && threadId.test(id)) thread = id;
      },
    );
    if (!thread || (previous && thread !== previous.thread))
      throw Error("Missing or mismatched Codex thread");
    activity.emit({ kind: "session.started", session });
    // A resumed thread keeps its first instructions.
    const update = [
      previous &&
        previous.instructions !== revision &&
        "Replace the previous Aeolus instructions with the following.\n" +
          instructions,
      previous && notice,
    ].filter(Boolean);
    if (update.length)
      await server.call("thread/inject_items", {
        threadId: thread,
        items: [
          {
            type: "message",
            role: "developer",
            content: [{ type: "input_text", text: update.join("\n") }],
          },
        ],
      });
    // Only now the thread knows these instructions.
    if (!check) saveThread(directory, { thread, instructions: revision });
    await server.call(
      "turn/start",
      {
        threadId: thread,
        effort: input.effort,
        input: [{ type: "text", text: task }],
      },
      ({ turn: { id } = {} as any }) => {
        if (typeof id === "string") turn = id;
        activity.emit({ kind: "request.started" });
      },
    );
    if (turn) result = await settled;
  } catch (error) {
    // Codex ended or refused a request. Its own words can hold private data.
    if (!cancelled) console.error((error as Error).message);
  }

  const answered = result?.status === "completed" && !!report.trim();
  const kind = answered ? "success" : failureKind(result?.error);
  if (result?.error) errors.push(result.error);
  const observation: ExecutorObservation | undefined = kind && {
    kind,
    rejected:
      !["success", "output_limit"].includes(kind) &&
      !previous &&
      !started &&
      errors.every((error) => refusal(error, everyRequestSeen)),
    ...(retryAt && ["quota", "throttled"].includes(kind) && { retryAt }),
  };
  if (!cancelled) {
    if (answered) activity.emit({ kind: "message.completed" });
    else
      activity.emit({
        kind: "request.failed",
        error: kind === "output_limit" ? kind : "provider",
      });
    if (!answered)
      console.error("Codex returned no report" + (kind ? ": " + kind : ""));
    if (input.observation)
      try {
        const body = JSON.stringify(observation ?? null);
        writeFileSync(input.observation, body, { mode: 0o600 });
      } catch {
        // Without evidence the daemon draws no conclusion about the service.
      }
  }
  activity.close();

  server.child.stdin.end();
  const timers = [
    setTimeout(() => server.child.kill("SIGTERM"), exitMs),
    setTimeout(() => server.child.kill("SIGKILL"), exitMs + 2000),
  ];
  await server.closed;
  for (const timer of timers) clearTimeout(timer);
  if (cancelled || !answered) process.exitCode = 1;
  else process.stdout.write(report.trim() + "\n");
}

await run().catch((error) => {
  console.error((error as Error).message);
  process.exitCode = 1;
});
