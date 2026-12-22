import type { ChildLabels } from "./progress.ts";

// Attempt-local presentation data only. Native handles, names, prompts
// and output never cross the adapter boundary. Counters are observations,
// not billable increments or additions to the architect's usage.
export const maxSubagents = 64;
const statuses = [
  "running",
  "completed",
  "failed",
  "stopped",
  "unknown",
] as const;
const roles = ["explore", "plan", "review", "worker", "general"] as const;
const steps = [
  "read",
  "edit",
  "write",
  "search",
  "command",
  "tool",
  "reply",
  "wait",
] as const;

export type Subagent = {
  slot: number;
  // The client reported an unfinished child from a previous session.
  // Absence is significant: an unknown current child stays in this attempt.
  previousSession?: true;
  resumed?: true;
  status: (typeof statuses)[number];
  role?: (typeof roles)[number];
  step?: (typeof steps)[number];
  tokens?: number;
  tools?: number;
};
export type SubagentUpdate = Subagent | { truncated: true };
export type Subagents = {
  items: (Subagent & ChildLabels & { at: number })[];
  truncated?: true;
};

export function counter(value: unknown) {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
    return value;
}

const keys = new Set([
  "slot",
  "previousSession",
  "resumed",
  "status",
  "role",
  "step",
  "tokens",
  "tools",
]);
export function validSubagent(value: unknown): value is SubagentUpdate {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if ("truncated" in value)
    return value.truncated === true && Object.keys(value).length === 1;
  const row = value as Subagent;
  return (
    Object.keys(row).every((k) => keys.has(k)) &&
    Number.isSafeInteger(row.slot) &&
    row.slot > 0 &&
    row.slot <= maxSubagents &&
    (row.previousSession === undefined ||
      (row.previousSession === true &&
        row.status === "unknown" &&
        row.resumed === undefined &&
        row.tokens === undefined &&
        row.tools === undefined)) &&
    (row.resumed === undefined || row.resumed === true) &&
    statuses.includes(row.status) &&
    (row.role === undefined || roles.includes(row.role)) &&
    (row.step === undefined ||
      (row.status === "running" && steps.includes(row.step))) &&
    (row.tokens === undefined || counter(row.tokens) !== undefined) &&
    (row.tools === undefined || counter(row.tools) !== undefined)
  );
}
