import { logs, type LogHost } from "./logs.ts";
import { commandPolicy, guardCommand } from "./commands.ts";
import { checks } from "./checks.ts";
// Explicit Pi extension that reports bounded activity for one attempt. It is
// the only writer of the file named by --aeolus-activity. Records carry
// tool names and fixed labels, never arguments, output, prompts or paths.
import { repetitions } from "./repetitions.ts";
import { activityWriter } from "../../supervision/writer.ts";
import { createHash } from "node:crypto";
import {
  activityLabel,
  displayTool,
  validSample,
  reviewContext,
} from "../../../contracts/activity.ts";

type Context = {
  cwd?: string;
  sessionManager?: { getSessionId?(): string | undefined };
};
type Extension = LogHost & {
  registerFlag(
    name: string,
    options: { type: "string"; description: string },
  ): void;
  getFlag(name: string): unknown;
  on(name: string, callback: (event: any, ctx: Context) => unknown): void;
};

function classify(command: string) {
  const p = commandPolicy(command);
  return p.search
    ? p.remote
      ? ("remote-search" as const)
      : ("search" as const)
    : p.build
      ? ("build" as const)
      : p.remote
        ? ("remote" as const)
        : ("shell" as const);
}
export const toolName = displayTool;
export function operationId(id: unknown) {
  const raw = String(id ?? "");
  return /^[\w.:-]{1,128}$/.test(raw)
    ? raw
    : "h" + createHash("sha256").update(raw).digest("hex").slice(0, 40);
}
export function requestError(message: unknown) {
  const text = typeof message === "string" ? message : "";
  if (/timed? ?out/i.test(text)) return "timeout" as const;
  return text ? ("provider" as const) : ("other" as const);
}

export default function activity(pi: Extension) {
  const saveLog = logs(pi);
  if (saveLog) checks(pi, saveLog);
  pi.registerFlag("aeolus-activity", {
    type: "string",
    description: "Attempt-local activity file owned by this extension",
  });
  pi.registerFlag("aeolus-resume", {
    type: "string",
    description: "Expected session of an interrupted job",
  });
  const { emit, close } = activityWriter(() => pi.getFlag("aeolus-activity"));
  pi.on("session_start", (_event, ctx) => {
    const id = ctx.sessionManager?.getSessionId?.();
    emit({
      kind: "session.started",
      session:
        typeof id === "string" &&
        /^[A-Za-z0-9][\w.-]{0,126}[A-Za-z0-9]$/.test(id)
          ? id
          : undefined,
    });
  });
  let requests = 0;
  let peak = 0;
  let reminded = false;
  let correction = false;
  let corrected = false;
  pi.on("turn_end", (event) => {
    if (
      event?.message?.stopReason !== "toolUse" ||
      !Array.isArray(event.entries)
    )
      return;
    const notes: string[] = [];
    if (correction && !corrected) {
      corrected = true;
      notes.push(
        "A tool failed repeatedly or a large file was regenerated. Inspect the first failure and current effects. Correct the cause or use a narrower edit. Avoid repeating unchanged commands or regenerating an entire file. If still blocked, return the evidence and remaining scope for review.",
      );
    }
    if (!reminded && reviewContext(requests, peak)) {
      reminded = true;
      notes.push(
        "This assignment has a long history. Stay within scope. Keep a short checkpoint of changes, checks and open issues. Use focused reads, avoid repeated logs and return at the agreed acceptance boundary. Report unfinished work explicitly.",
      );
    }
    if (!notes.length) return;
    return {
      entries: [
        ...event.entries,
        {
          type: "custom_message",
          customType: "aeolus-context",
          display: false,
          content: notes.join(" "),
        },
      ],
    };
  });
  pi.on("before_provider_request", (_event, ctx) => {
    // Pi can log and ignore thrown extension errors. Reject a substituted
    // session before it can send the first request.
    const expected = pi.getFlag("aeolus-resume");
    if (
      typeof expected === "string" &&
      expected !== ctx.sessionManager?.getSessionId?.()
    )
      process.exit(78);
    requests++;
    emit({ kind: "request.started" });
  });
  pi.on("message_end", ({ message }) => {
    if (message?.role !== "assistant") return;
    const usage = message.usage;
    const tokens = {
      context: usage?.totalTokens,
      ...(usage?.cacheRead !== undefined ? { cacheRead: usage.cacheRead } : {}),
      ...(usage?.output !== undefined ? { output: usage.output } : {}),
      ...(usage?.reasoning !== undefined ? { reasoning: usage.reasoning } : {}),
    };
    if (validSample(tokens)) {
      peak = Math.max(peak, tokens.context);
      emit({ kind: "request.usage", tokens });
    }
    if (message.stopReason === "error")
      emit({
        kind: "request.failed",
        error: requestError(message.errorMessage),
      });
    else if (message.stopReason === "aborted")
      emit({ kind: "request.failed", error: "aborted" });
    else if (message.stopReason === "length")
      emit({ kind: "request.failed", error: "output_limit" });
    // A turn that only requests tools is not progress. The tool results are.
    else if (message.stopReason !== "toolUse")
      emit({ kind: "message.completed" });
  });
  pi.on("agent_end", (event) => {
    if (event?.willRetry === true) emit({ kind: "retry.scheduled" });
  });
  const repeats = repetitions();
  pi.on("tool_call", (event, ctx) => guardCommand(event, ctx?.cwd));
  const updates = new Map<string, number>();
  pi.on("tool_execution_update", (event) => {
    if (event.toolName !== "bash") return;
    const operation = operationId(event.toolCallId);
    const now = Date.now();
    if (now - (updates.get(operation) ?? 0) < 30000) return;
    updates.set(operation, now);
    emit({ kind: "tool.update", operation, tool: "bash" });
  });
  pi.on("tool_execution_start", (event, ctx) => {
    const operation = operationId(event?.toolCallId);
    repeats.start(
      operation,
      event?.toolName,
      event?.args,
      ctx?.cwd ?? process.cwd(),
    );
    const tool = toolName(event?.toolName);
    emit({
      kind: "tool.started",
      operation,
      tool,
      label: activityLabel(tool),
      ...(tool === "bash" && typeof event.args?.command === "string"
        ? { commandClass: classify(event.args.command) }
        : {}),
    });
  });
  pi.on("tool_execution_end", (event) => {
    updates.delete(operationId(event?.toolCallId));
    const operation = operationId(event?.toolCallId);
    const flags = repeats.end(
      operation,
      !!event?.isError,
      event?.result?.content,
    );
    correction ||= !!(flags.repeatedFailure || flags.repeatedWrite);
    emit({
      kind: "tool.ended",
      ...flags,
      operation,
      tool: toolName(event?.toolName),
      outcome: event?.isError ? "failed" : "succeeded",
    });
  });
  pi.on("session_shutdown", close);
}
