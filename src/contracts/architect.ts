import type { DependencyIssue } from "./environment.ts";
import type { ActivityRecord } from "./activity.ts";
import type { WorkProfile } from "./profile.ts";
import type { SessionAccess } from "./session.ts";
import type { Form } from "./question.ts";
import type { Observation } from "./work.ts";
import type { Quota } from "./quota.ts";
import type { Config } from "../core/config.ts";
import type { Run } from "../core/db.ts";
import type { Launch } from "./executor.ts";
import type { Limits, SerialReason } from "./parallel.ts";

export const summaryLimit = 320;
export function workspaceNotice(others?: number) {
  return others
    ? `\nOther active sessions sharing this workspace at launch (this turn only): ${others}. Check for concurrent edits. Preserve unrelated changes. Recheck with workspace_sessions as needed.`
    : "";
}
export type DelegationTool = {
  // Read-only, independent of assignment and work history capabilities.
  workspace?: { subject: string; others: number };
  planning?: {
    limits: Limits;
    recentSerial: number;
    subject?: string;
    enclosing?: boolean;
  };
  batch?: { review?: string; decisionOnly?: boolean; withdrawn?: boolean };
  waitAttempt?: string;
  evidence?: { subject: string; attempt: string };
  file: string;
  categories: string[];
  // Missing on legacy launches. Null explicitly requires a fresh job.
  resumeCategory?: string | null;
  allowFreshReview?: boolean;
  jobId: string;
};
export type Spec = {
  // The native home of an architect that has one, resolved by its adapter.
  home?: string;
  work?: WorkProfile;
  refreshWork?: boolean;
  // Attempt-local prefix available to the detached worker only.
  state?: string;
  tool?: DelegationTool;
  // Private worker input. Never accept workspace evidence from model arguments.
  reviewWorkspace?: { cwd: string; key: string; isolated?: boolean };
  adapter: string;
  trackQuota?: boolean;
  // The scheduler has no alternative architect for this attempt.
  preferNativeWait?: true;
  // Opt in to native per-agent summaries. Some clients charge for these.
  agentProgressSummaries?: true;
  // Private display hints from the same run and native binding only.
  previousAgentSlots?: (string | null)[];
  delegation?: boolean;
  // Launch-only. False excludes native helpers, true requests them for
  // independent work. Omitted leaves the client's default availability.
  nativeSubagents?: boolean;
  model?: string;
  effort?: string;
  executor?: Launch;
  // Observe a recovery attempt outside the daemon's writer transaction.
  compareWorkspace?: true;
  instructions?: string;
  session: string;
  resume: boolean;
  prompt: string;
  // Explicit operator hard limit. Omitted means no elapsed limit.
  timeoutMs?: number;
  commandId: string;
  previousUsage?: Record<string, number>;
};
export type Outcome = {
  // A confirmed command ended with unreviewed native work. Always
  // paired with an error so older dispatchers cannot publish success.
  nativeReview?: true;
  // Indexed digests, never native identifiers. Kept in the worker receipt.
  agentSlots?: (string | null)[];
  // Advisory only. Missing on older workers and incomplete inspections.
  workspaceChanged?: boolean;
  // An interrupted generation. Optional native proof, rechecked by the
  // worker after process drain. Never sufficient to replay a user request.
  beforeWork?: true;
  // Native generation failure time (Unix ms). Allows an independent quota
  // lookup after confirmed delivery. Never proof of exhaustion on its own.
  quotaCheckAt?: number;
  // UTF-8 byte length of native observation frames expected at worker exit.
  evidenceBytes?: number;
  resumeDeclined?: true;
  resumeFailure?: "missing" | "incompatible";
  exhausted?: boolean;
  nativeSession?: string;
  totals?: Record<string, number>;
  result: string;
  summary?: string;
  error?: string;
  unconfirmed?: boolean;
  issue?: Run["issue"];
  usage?: unknown;
  context?: number;
  question?: string;
  // Optional review preceding this question. It has no answer address.
  questionContext?: string;
  form?: Form;
  delegate?: {
    // An empty serial category and task make a batch invalid to old daemons.
    batch?: import("./parallel.ts").Batch;
    serialReason?: SerialReason;
    category: string;
    complexity?: import("./executor.ts").Complexity;
    task: string;
    resume?: boolean;
    jobId?: string;
    reviewedWorkspace?: string;
    // A validated duration such as 8h for the first inactivity check.
    checkAfter?: string;
  };
  commandIds?: string[];
  // `at` is the arrival in Unix milliseconds. Older workers omit it.
  replies?: { commandIds: string[]; text: string; at?: number }[];
  // The position in `replies` that already holds the open question, because
  // other replies followed it while native work continued. The question
  // itself settles there, not as an ordinary reply. Older daemons ignore it.
  questionIndex?: number;
};

export type Receipt =
  "queued" | "started" | "completed" | "interrupted" | "unknown" | "rejected";
export type Update =
  // Close the native input stream now. Publish receipts and the final reply
  // only after a clean exit, when the client's session writes have settled.
  | { type: "drain"; finish(): Update }
  // Correlated background work keeps a live input channel open across
  // intermediate replies. Independent of presentation and input receipts.
  // Unknown means return evidence was lost for this invocation. No
  // later result can re-establish that all work was accounted for.
  | { type: "background"; active: boolean | "unknown" }
  | { type: "activity"; event: Omit<ActivityRecord, "v" | "seq" | "at"> }
  | { type: "observation"; event: Observation }
  | {
      type: "quota";
      quota: Quota;
      // The client owns this pending retry. UTC milliseconds, not a
      // terminal refusal or authority to launch another process.
      nativeRetryAt?: number;
      rejected?: boolean;
      terminalRefusal?: boolean;
    }
  | { type: "receipt"; id: string; state: Receipt }
  | { type: "session"; id: string }
  | { type: "progress"; text: string }
  | {
      type: "reply";
      // Absent allows legacy correlation with started commands. An
      // explicit empty list never consumes an outstanding input.
      commandIds?: string[];
      outcome: Outcome;
      // This specific error result belongs to the paired quota denial.
      // The worker still requires an independent input receipt and drain.
      terminalRefusal?: true;
    };

export interface Invocation {
  bin: string;
  args: string[];
  // Adapter defaults for this process only. Preserve operator overrides.
  defaults?: Record<string, string>;
  // Settings of this launch. They replace those of the daemon, and an
  // undefined value removes one.
  env?: Record<string, string | undefined>;
  agentSlots?(): (string | null)[] | undefined;
  // Native diagnostics may contain credentials or private server data.
  privateStderr?: boolean;
  // Private launch data sent on file descriptors 3 and up, in order.
  files?: string[];
  bind?(write: (frame: string) => void, emit: (update: Update) => void): void;
  input(id: string, prompt: string): string;
  // Stop the active native step and deliver this correction only on
  // correlated evidence. Never substitute run cancellation.
  interrupt?(id: string, prompt: string): void;
  read(line: string): Update | undefined;
  // Recheck native evidence after exit, before disposing the invocation.
  failedBeforeWork?(): boolean;
  dispose?(): void;
  cancel: NodeJS.Signals;
}

export interface ArchitectAdapter {
  id: string;
  // Native follow-up instructions, only when the interrupted binding resumes.
  quotaContinuation?: string;
  capabilities: {
    liveAppend: boolean;
    interrupt?: boolean;
    resume: boolean;
    efforts?: readonly string[];
    // The native model provider that can answer a restricted inspection.
    inspection?: "claude" | "codex";
  };
  sessionKey?(instructions?: string, delegation?: boolean): string;
  instructions?(
    instructions?: string,
    delegation?: boolean,
    work?: WorkProfile,
  ): string;
  open(spec: Spec): Invocation;
}

export interface ArchitectModule extends ArchitectAdapter {
  localIssue?(cfg?: Config): DependencyIssue | undefined;
  // The directory with the login and sessions of the client. Only an adapter
  // that offers this accepts a configured home.
  home?(cfg?: Config): string;
  sessions?: SessionAccess;
  // A client may bind a local profile without offering history discovery.
  profile?: SessionAccess["profile"];
  // Select one model family from a shared account query for this binding.
  quotaGroup?(model?: string): string | undefined;
  // Optional overlay on a shared subscription, independent of family probes.
  creditKey?(model?: string): string;
  // True only for an independent control query safe beside a live turn.
  concurrentQuota?: true;
  readQuota(cfg: Config, signal: AbortSignal): Promise<Quota>;
}
