import { serialReasons } from "../../contracts/parallel.ts";
import { proposal } from "./proposal.ts";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import type { DelegationTool, Outcome } from "../../contracts/architect.ts";
import { duration, minute } from "../../contracts/supervision.ts";

export function stdio(tool: DelegationTool) {
  return {
    command: process.execPath,
    args: [
      fileURLToPath(new URL("./mcp.ts", import.meta.url)),
      JSON.stringify(tool),
    ],
  };
}

// A bare label cannot describe both an action and its target. Segment
// words without requiring whitespace or a particular project language.
const words = new Intl.Segmenter("en", { granularity: "word" });
export function taskDescription(text: string) {
  let first: string | undefined;
  for (const part of words.segment(text)) {
    if (!part.isWordLike || !/\p{L}/u.test(part.segment)) continue;
    const word = part.segment.toLowerCase();
    if (first && first !== word) return true;
    first = word;
  }
  return false;
}

export function resumeAllowed(tool: DelegationTool, category: string) {
  return tool.resumeCategory === undefined || tool.resumeCategory === category;
}

// The server can stage work but never runs it. Only a clean architect exit
// allows the worker to include this request in its final atomic receipt.
export function staged(tool: DelegationTool): NonNullable<Outcome["delegate"]> {
  const value = JSON.parse(readFileSync(tool.file, "utf8"));
  if (value?.batch !== undefined) {
    if (!tool.batch || Object.keys(value).length !== 1)
      throw Error("Invalid batch receipt");
    const batch = proposal(
      value.batch,
      tool.categories,
      tool.batch.review,
      tool.batch.decisionOnly,
    );
    if (!batch.jobs.every((j) => taskDescription(j.task)))
      throw Error("Invalid task description");
    return { category: "", task: "", batch, jobId: tool.jobId };
  }
  if (tool.batch?.review) throw Error("A batch review needs a decision");
  validateDelegation(value);
  if (tool.planning && !value.serialReason)
    throw Error("Missing serial decision");
  const { category, task, resume, checkAfter } = value;
  if (
    !tool.categories.includes(category) ||
    !taskDescription(task) ||
    (resume && !resumeAllowed(tool, category))
  )
    throw Error("Invalid delegation receipt");
  return {
    category,
    task,
    resume,
    checkAfter,
    ...(value.serialReason && { serialReason: value.serialReason }),
    jobId: tool.jobId,
  };
}

// The worker and the daemon may have different versions. Validate a
// recovered receipt at the consuming boundary too, before changing state.
export function validateDelegation(value: NonNullable<Outcome["delegate"]>) {
  const { category, task, resume, checkAfter, jobId, serialReason } = value;
  if (
    (serialReason !== undefined && !serialReasons.includes(serialReason)) ||
    typeof category !== "string" ||
    !category ||
    typeof task !== "string" ||
    !task.trim() ||
    task.length > 32000 ||
    (resume !== undefined && typeof resume !== "boolean") ||
    (jobId !== undefined &&
      (typeof jobId !== "string" || !/^[\w-]{1,128}$/.test(jobId)))
  )
    throw Error("Invalid delegation receipt");
  try {
    return checkAfter === undefined ? undefined : duration(checkAfter, minute);
  } catch {
    throw Error("Invalid delegation receipt");
  }
}
