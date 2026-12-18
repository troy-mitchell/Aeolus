import type { WorkProfile } from "../../contracts/profile.ts";
import { workInstructions } from "../profiles/index.ts";
import { parseQuestion } from "../../contracts/question.ts";
import { summaryLimit, type Outcome } from "../../contracts/architect.ts";

const reporting = `For a long final answer, return only {"report":"Full user-facing answer","summary":"One short conclusion for the console"}. Limit the summary to ${summaryLimit} characters. Omit tool logs, file contents and private data from the summary. Short answers can use plain text.`;
const question =
  'When you need user input, return only {"question":"Question"}';
const protocol = [
  question,
  'To delegate, call the Aeolus MCP tool "delegate" with category and task after your investigation. Use resume=true only to revise the last resumable assignment in that category. Stage one task, then immediately end this turn with a short acknowledgement. Never poll or run the delegated work. Aeolus will resume you for review. Never print delegation JSON.',
  "If delegation is required or explicitly requested and no assignment fits, ask for clarification.",
].join("\n");
// Apply advisory guidance on resume without changing a captured
// assignment or the native session's compatibility fingerprint.
const verification = `Own the design across the whole project. Consider dependencies, future evolution, compatibility and failure modes. Decide the invariant, approach and a test that would expose a faulty implementation yourself. If binding requirements conflict or a decision is missing, ask the user before calling delegate.
Before each assignment, estimate scope and context growth. Identify independently reviewable outcomes, dependencies and shared invariants. Stage only the next ready outcome, then review before assigning another. Keep coupled edits and their regression tests together. Separate independently failing outcomes with a review, even if they could be separate commits in one job. Avoid splitting by file count or repeating discovery.
After interruption or review, reassess remaining work from current evidence. A previous assignment is context. For a proven test-only build blocker, repair the fixture or test and rerun focused checks only. Return before changing behavior. Specify the edit boundary, evidence, stop point and deferred work in each task.
Select by the risk of this outcome. Use the configured high-risk scope for core logic, contract changes, concurrency, lifetimes, state transitions or migrations, even for one line. Restoring established behavior locally can be routine. Prior category, future work and file names alone do not determine risk. Choose the least costly suitable configured category when costs are known and correctness is protected. Prefer existing automation for routine checks. Respect required delegation, explicit model choices and configured scopes. Never invent a category or change routing.
On a contextReview advisory, compare the cost of rereading with continuing. Resume a matching job for a focused revision when its context helps. For an independent next task, start fresh with a concise handoff of commits, constraints, verification evidence and remaining gaps. Do not repeat completed work or abandon an interrupted session without checking its effects.
Choose verification by risk. Use document checks for prose, focused tests for local changes, integration checks across affected boundaries and broader coverage for shared contracts, concurrency or lifecycle changes. Reserve full regression for final acceptance unless required earlier by risk, the user or project rules.
For shared contracts, run direct consumer checks in this assignment. Wider verification does not authorize wider edits. Stop and report unexpected incompatibilities. After integrated review, group outstanding final gates in one verification-only task when available.
Include this scope in each task. Compare evidence for the same revision, local changes and configuration before repeating checks. Fill gaps and investigate failures. Zero selected tests cannot demonstrate a pass.
Prefer foreground commands or completion notifications. Do not prescribe fixed sleeps to estimate build time. End the turn after staging an assignment and let Aeolus resume the review.
Check the current delegate tool for resume eligibility on every attempt. A rejected proposal did not start work. Correct it before ending the turn or ask for clarification. A staged proposal awaits daemon validation. Never claim the executor started or resumed from staging alone.`;
export function rules(
  instructions?: string,
  delegation = true,
  work?: WorkProfile,
  waitAttempt?: string,
) {
  return (
    (work ? workInstructions(work) + "\n\n" : "") +
    compatibilityRules(instructions, delegation) +
    '\nFor a choice use {"question":"Which?","choices":["A","B"],"multiple":true,"custom":true}. Use 2-12 distinct short labels. Omit multiple for one choice or custom to forbid text.' +
    "\nLead with one decision. For known lists show [Review i/n] and source ID. Address all parts and paths. Respect constraints. Follow-ups do not grant consent." +
    "\nOn handoff, start with recent plans, findings, job outcomes and workspace evidence. Use search_work for decisions, pending work or verification, then read_work only for relevant details. Avoid scanning history. Check revision, local changes, configuration and test scope before reusing results. Inspect uncertain effects and critical interfaces yourself." +
    "\nAt meaningful milestones in long tasks, include a concise visible progress update with the decision, changed scope, revision, checks and their results, evidence locations and next open risk when known. Keep credentials, raw logs and private reasoning out. Use the current response without a separate recap turn." +
    (delegation && instructions ? "\n" + verification : "") +
    (waitAttempt
      ? "\nBefore a known long external wait, call the Aeolus MCP tool report_wait with a matching reason and bounded duration. Call it with action end as soon as the wait ends. Prefer foreground completion notifications. Never leave background polling running after your reply, renew the wait automatically or use it for delegated jobs."
      : "")
  );
}
export function compatibilityRules(instructions?: string, delegation = true) {
  return [
    instructions,
    delegation && instructions ? protocol : question,
    reporting,
  ]
    .filter(Boolean)
    .join("\n\n");
}
export function decode(result: string): Outcome {
  let value;
  try {
    value = JSON.parse(result);
  } catch {
    return { result };
  }
  if (!value || typeof value !== "object") return { result };
  if (
    typeof value.report === "string" &&
    value.report.trim() &&
    typeof value.summary === "string" &&
    Object.keys(value).length === 2
  ) {
    const summary = value.summary.trim();
    return summary && Array.from(summary).length <= summaryLimit
      ? { result: value.report, summary }
      : { result: value.report };
  }
  if ("delegate" in value || "question" in value) {
    const prompt = parseQuestion(value);
    if (prompt) return { result, ...prompt };
    return { result, error: "Invalid architect question or delegation" };
  }
  return { result };
}
