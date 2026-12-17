// Explicit Pi extension that reports bounded activity for one attempt. It is
// the only writer of the file named by --aeolus-activity. Records carry
// tool names and fixed labels, never arguments, output, prompts or paths.
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  writeSync,
} from "node:fs";
import { createHash } from "node:crypto";
import {
  activityLabel,
  displayTool,
  activityLimits,
  type ActivityRecord,
} from "../../../contracts/activity.ts";

type Context = { sessionManager?: { getSessionId?(): string | undefined } };
type Extension = {
  registerFlag(
    name: string,
    options: { type: "string"; description: string },
  ): void;
  getFlag(name: string): unknown;
  on(name: string, callback: (event: any, ctx: Context) => unknown): void;
};

export const toolName = displayTool;
export function operationId(id: unknown) {
  const raw = String(id ?? "");
  return /^[\w.:-]{1,128}$/.test(raw)
    ? raw
    : "h" + createHash("sha256").update(raw).digest("hex").slice(0, 40);
}
// Continue after the last complete record when Pi recreates the extension
// for the same attempt, so the daemon never discards later records.
function resume(fd: number) {
  const size = fstatSync(fd).size;
  const length = Math.min(size, activityLimits.line * 2);
  const tail = Buffer.alloc(length);
  readSync(fd, tail, 0, length, size - length);
  const lines = tail.toString("utf8").split("\n");
  let seq = 0,
    overflow = false;
  for (const line of lines.reverse())
    try {
      const record = JSON.parse(line);
      if (Number.isSafeInteger(record.seq)) {
        seq = record.seq;
        overflow = record.kind === "overflow";
        break;
      }
    } catch {
      // A torn or partial line. Look at the previous one.
    }
  return { size, seq, overflow };
}

export function requestError(message: unknown) {
  const text = typeof message === "string" ? message : "";
  if (/timed? ?out/i.test(text)) return "timeout" as const;
  return text ? ("provider" as const) : ("other" as const);
}

export default function activity(pi: Extension) {
  pi.registerFlag("aeolus-activity", {
    type: "string",
    description: "Attempt-local activity file owned by this extension",
  });
  pi.registerFlag("aeolus-resume", {
    type: "string",
    description: "Expected session of an interrupted job",
  });
  let fd: number | undefined;
  let seq = 0,
    bytes = 0,
    closed = false;
  function emit(record: Omit<ActivityRecord, "v" | "seq" | "at">) {
    const file = pi.getFlag("aeolus-activity");
    if (closed || typeof file !== "string") return;
    try {
      if (fd === undefined) {
        fd = openSync(
          file,
          constants.O_RDWR |
            constants.O_APPEND |
            constants.O_CREAT |
            constants.O_NOFOLLOW |
            constants.O_NONBLOCK,
          0o600,
        );
        if (!fstatSync(fd).isFile()) throw Error("Not a regular file");
        ({ size: bytes, seq, overflow: closed } = resume(fd));
        if (closed) return;
      }
      let line =
        JSON.stringify({ v: 1, seq: seq + 1, at: Date.now(), ...record }) +
        "\n";
      if (Buffer.byteLength(line) > activityLimits.line) return;
      if (bytes + Buffer.byteLength(line) > activityLimits.file - 256) {
        line =
          JSON.stringify({
            v: 1,
            seq: seq + 1,
            at: Date.now(),
            kind: "overflow",
          }) + "\n";
        closed = true;
      }
      // One write per complete line keeps appends whole on local files.
      const length = Buffer.byteLength(line);
      if (
        bytes + length > activityLimits.file ||
        writeSync(fd, line) !== length
      ) {
        closed = true;
        return;
      }
      bytes += length;
      seq++;
    } catch {
      // Activity is optional evidence. Never disturb the executor.
      closed = true;
    } finally {
      if (closed && fd !== undefined) {
        closeSync(fd);
        fd = undefined;
      }
    }
  }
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
  pi.on("before_provider_request", (_event, ctx) => {
    // Pi can log and ignore thrown extension errors. Reject a substituted
    // session before it can send the first request.
    const expected = pi.getFlag("aeolus-resume");
    if (
      typeof expected === "string" &&
      expected !== ctx.sessionManager?.getSessionId?.()
    )
      process.exit(78);
    emit({ kind: "request.started" });
  });
  pi.on("message_end", ({ message }) => {
    if (message?.role !== "assistant") return;
    if (message.stopReason === "error")
      emit({
        kind: "request.failed",
        error: requestError(message.errorMessage),
      });
    else if (message.stopReason === "aborted")
      emit({ kind: "request.failed", error: "aborted" });
    // A turn that only requests tools is not progress. The tool results are.
    else if (message.stopReason !== "toolUse")
      emit({ kind: "message.completed" });
  });
  pi.on("agent_end", (event) => {
    if (event?.willRetry === true) emit({ kind: "retry.scheduled" });
  });
  pi.on("tool_execution_start", (event) => {
    const tool = toolName(event?.toolName);
    emit({
      kind: "tool.started",
      operation: operationId(event?.toolCallId),
      tool,
      label: activityLabel(tool),
    });
  });
  pi.on("tool_execution_end", (event) => {
    emit({
      kind: "tool.ended",
      operation: operationId(event?.toolCallId),
      tool: toolName(event?.toolName),
      outcome: event?.isError ? "failed" : "succeeded",
    });
  });
  pi.on("session_shutdown", () => {
    if (fd !== undefined) closeSync(fd);
    fd = undefined;
    closed = true;
  });
}
