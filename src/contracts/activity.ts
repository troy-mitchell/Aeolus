import { readNote, type ArchitectLine, type DisplayNote } from "./progress.ts";
import { commandSummary } from "./command-summary.ts";
import { boundedLine } from "./display-line.ts";
import {
  validSubagent,
  type SubagentUpdate,
  type Subagents,
} from "./subagents.ts";

// Tool activity crosses a private, attempt-local file. Every record is
// untrusted input even when a local extension produced it.
export const activityLimits = {
  line: 1024,
  file: 1024 * 1024,
  tail: 40,
  open: 16,
} as const;

// One assistant response. Never use token observations as billing evidence.
export type TokenSample = {
  context: number;
  cacheRead?: number;
  output?: number;
  // May already be included in output. Never sum the two.
  reasoning?: number;
};

export function validSample(value: unknown): value is TokenSample {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "context" in value &&
    typeof value.context === "number" &&
    value.context > 0 &&
    Object.entries(value).every(
      ([key, n]) =>
        ["context", "cacheRead", "output", "reasoning"].includes(key) &&
        typeof n === "number" &&
        Number.isSafeInteger(n) &&
        n >= 0 &&
        n <= 1_000_000_000,
    )
  );
}

// Advisory only. No budget, admission, cancellation or retry semantics.
export function reviewContext(requests: number, peak = 0) {
  return requests >= 128 || peak >= 200_000;
}

export type ActivityRecord = {
  // Absolute count reported by the native client. Zero clears the hint.
  backgroundCommands?: number;
  subagent?: SubagentUpdate;
  note?: DisplayNote;
  tokens?: TokenSample;
  v: 1;
  seq: number;
  at: number;
  kind:
    | "architect.note"
    | "background.commands"
    | "subagent.update"
    | "session.started"
    | "request.started"
    | "request.usage"
    | "request.failed"
    | "message.completed"
    | "retry.scheduled"
    | "tool.update"
    | "tool.started"
    | "tool.ended"
    | "tool.unconfirmed"
    | "overflow";
  commandClass?: "search" | "remote-search" | "remote" | "build" | "shell";
  operation?: string;
  tool?: string;
  label?: string;
  outcome?: "succeeded" | "failed";
  repeatedFailure?: true;
  repeatedWrite?: true;
  error?: "timeout" | "aborted" | "output_limit" | "provider" | "other";
  session?: string;
};

// A display row retained for the activity view. A label can hold a masked
// command. The row never contains output, prompts or the content of a file.
export type ActivityTail = {
  // Pair the end with a start inside this attempt without exposing a tool ID.
  startedSeq?: number;
  seq: number;
  at: number;
  kind: ActivityRecord["kind"] | "gap";
  tool?: string;
  label?: string;
  outcome?: ActivityRecord["outcome"];
  error?: ActivityRecord["error"];
};

// Elapsed intervals between observed events, never a billing measure.
type Timing = {
  tokens?: TokenSample & { peak: number; samples: number };
  lastUsage?: Pick<TokenSample, "output" | "reasoning">;
  requests: number;
  modelMs: number;
  toolMs: number;
  betweenMs: number;
};

// Owned by the dispatcher on the attempt record.
export type AttemptActivity = {
  backgroundCommands?: number;
  notes?: ArchitectLine[];
  notesTruncated?: true;
  subagents?: Subagents;
  v: 1;
  offset: number;
  fileId?: string;
  seq: number;
  repeatedFailures?: number;
  repeatedWrites?: number;
  timing?: Timing;
  lastActivityAt?: number;
  lastProgressAt?: number;
  open: {
    operation: string;
    tool: string;
    label: string;
    at: number;
    commandClass?: ActivityRecord["commandClass"];
    outputAt?: number;
    seq?: number;
    // Retain acknowledgement even while another tool takes the foreground.
    warned?: true;
  }[];
  // The currently published architect review. Private to this attempt.
  review?: { step: number; through: number; since: number };
  completed: number;
  failed: number;
  retries: number;
  // The last identical failing tool and how often it repeated in a row.
  repeat?: { key: string; count: number };
  // Latest observed provider request. Sequence guards against stale
  // timing after another writer advances the activity stream.
  request?: { seq: number; at: number };
  requestFailed?: ActivityRecord["error"];
  // A new request followed the failure and nothing has completed since.
  retrying?: boolean;
  recovered?: boolean;
  session?: string;
  gap?: boolean;
  overflow?: boolean;
  persistedAt?: number;
  tail: ActivityTail[];
};

// Safe projection on the run record for snapshots.
export type RunActivity = {
  backgroundCommands?: number;
  latest?: ArchitectLine;
  subagents?: Subagents;
  current?: { tool: string; label: string; at: number };
  operations: number;
  repeatedFailures?: number;
  repeatedWrites?: number;
  timing?: Timing;
  lastActivityAt?: number;
  lastProgressAt?: number;
  completed: number;
  failed: number;
  requestStartedAt?: number;
  requestTimedOut?: true;
  retry?: "retrying" | "recovered";
  gap?: boolean;
};

const kinds = new Set<string>([
  "background.commands",
  "architect.note",
  "subagent.update",
  "request.usage",
  "session.started",
  "request.started",
  "request.failed",
  "message.completed",
  "retry.scheduled",
  "tool.update",
  "tool.started",
  "tool.ended",
  "tool.unconfirmed",
  "overflow",
]);
const fields = new Set([
  "backgroundCommands",
  "subagent",
  "note",
  "commandClass",
  "tokens",
  "v",
  "seq",
  "at",
  "kind",
  "operation",
  "tool",
  "label",
  "outcome",
  "repeatedFailure",
  "repeatedWrite",
  "error",
  "session",
]);
const errors = new Set([
  "timeout",
  "aborted",
  "output_limit",
  "provider",
  "other",
]);
const toolName = /^[A-Za-z0-9_.:-]{1,64}$/;
const operationId = /^[\w.:-]{1,128}$/;
const sessionId = /^[A-Za-z0-9][\w.-]{0,126}[A-Za-z0-9]$/;
// The command of an architect can be any bounded line. activityLabel() masks it.
const safeLabel = /^[\p{L}\p{N} ._:()-]{1,80}$/u;

const labels: Record<string, string> = {
  bash: "Running command",
  aeolus_check: "Running verification",
  aeolus_log: "Inspecting output",
  read: "Reading file",
  edit: "Editing file",
  write: "Writing file",
  grep: "Searching files",
  find: "Searching files",
  ls: "Listing files",
  subagent: "Subagent",
};
// An unknown extension name is arbitrary user data, even if it looks like
// an identifier. Only these built-in names may appear in a display.
export function displayTool(name: unknown) {
  return typeof name === "string" && Object.hasOwn(labels, name)
    ? name
    : "tool";
}
export function activityLabel(tool: string, candidate?: string) {
  return (
    (tool === "bash" && commandSummary(candidate)) ||
    (Object.hasOwn(labels, tool) ? labels[tool] : "Running tool")
  );
}

// The tools of an executor can append to its file, so its labels stay limited
// to plain words and are never displayed.
export function parseActivity(
  line: string,
  source: "executor" | "architect" = "executor",
): ActivityRecord | undefined {
  if (Buffer.byteLength(line) > activityLimits.line) return;
  let data: any;
  try {
    data = JSON.parse(line);
  } catch {
    return;
  }
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    Object.keys(data).some((k) => !fields.has(k)) ||
    data.v !== 1 ||
    !Number.isSafeInteger(data.seq) ||
    data.seq < 1 ||
    !Number.isSafeInteger(data.at) ||
    data.at < 1 ||
    !kinds.has(data.kind)
  )
    return;
  if (
    data.kind === "background.commands"
      ? !Number.isSafeInteger(data.backgroundCommands) ||
        data.backgroundCommands < 0 ||
        data.backgroundCommands > activityLimits.open
      : data.backgroundCommands !== undefined
  )
    return;
  if (
    data.kind === "subagent.update"
      ? !validSubagent(data.subagent)
      : data.subagent !== undefined
  )
    return;
  if (data.kind === "architect.note") {
    if (!(data.note = readNote(data.note))) return;
  } else if (data.note !== undefined) return;
  if (
    data.kind === "request.usage"
      ? !validSample(data.tokens)
      : data.tokens !== undefined
  )
    return;
  if (
    data.commandClass !== undefined &&
    (data.kind !== "tool.started" ||
      data.tool !== "bash" ||
      !["search", "remote-search", "remote", "build", "shell"].includes(
        data.commandClass,
      ))
  )
    return;
  if (data.kind === "tool.update" && data.tool !== "bash") return;
  const tool = data.kind.startsWith("tool.");
  if (tool) {
    if (
      typeof data.operation !== "string" ||
      !operationId.test(data.operation) ||
      typeof data.tool !== "string" ||
      !toolName.test(data.tool)
    )
      return;
  } else if (data.operation !== undefined || data.tool !== undefined) return;
  if (
    data.label !== undefined &&
    (data.kind !== "tool.started" ||
      typeof data.label !== "string" ||
      (!safeLabel.test(data.label) &&
        !(
          source === "architect" &&
          data.tool === "bash" &&
          boundedLine(data.label, 120)
        )))
  )
    return;
  if (
    (data.kind === "tool.ended") !==
      (data.outcome === "succeeded" || data.outcome === "failed") ||
    (data.kind !== "tool.ended" && data.outcome !== undefined)
  )
    return;
  if (
    (data.repeatedFailure !== undefined &&
      (data.kind !== "tool.ended" ||
        data.repeatedFailure !== true ||
        data.outcome !== "failed")) ||
    (data.repeatedWrite !== undefined &&
      (data.kind !== "tool.ended" ||
        data.repeatedWrite !== true ||
        data.tool !== "write"))
  )
    return;
  if (
    (data.kind === "request.failed") !== errors.has(data.error) ||
    (data.kind !== "request.failed" && data.error !== undefined)
  )
    return;
  if (
    data.session !== undefined &&
    (data.kind !== "session.started" ||
      typeof data.session !== "string" ||
      !sessionId.test(data.session))
  )
    return;
  return data as ActivityRecord;
}

export function emptyActivity(): AttemptActivity {
  return {
    v: 1,
    offset: 0,
    seq: 0,
    open: [],
    completed: 0,
    failed: 0,
    retries: 0,
    tail: [],
  };
}

export function summary(a: AttemptActivity): RunActivity {
  const current = a.open.at(-1);
  return {
    ...(!a.gap &&
      !a.overflow &&
      a.backgroundCommands && {
        backgroundCommands: a.backgroundCommands,
      }),
    ...(a.notes?.length && { latest: structuredClone(a.notes.at(-1)) }),
    ...(a.subagents && { subagents: structuredClone(a.subagents) }),
    current: current && {
      tool: displayTool(current.tool),
      label: activityLabel(current.tool, current.label),
      at: current.at,
    },
    operations: a.open.length,
    repeatedFailures: a.repeatedFailures,
    repeatedWrites: a.repeatedWrites,
    timing: a.timing && structuredClone(a.timing),
    lastActivityAt: a.lastActivityAt,
    lastProgressAt: a.lastProgressAt,
    completed: a.completed,
    failed: a.failed,
    requestStartedAt:
      !current && a.request?.seq === a.seq ? a.request.at : undefined,
    requestTimedOut: a.requestFailed === "timeout" ? true : undefined,
    retry: a.retrying ? "retrying" : a.recovered ? "recovered" : undefined,
    gap: a.gap || a.overflow || undefined,
  };
}
