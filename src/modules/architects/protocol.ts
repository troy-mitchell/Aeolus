import { assignmentPolicy } from "../../contracts/parallel.ts";
import { noAssignments } from "../delegation/setting.ts";
import type { WorkProfile } from "../../contracts/profile.ts";
import { workInstructions } from "../profiles/index.ts";
import { parseQuestion, trailingQuestion } from "../../contracts/question.ts";
import { recoverReport, report } from "../../contracts/report.ts";
import { summaryLimit, type Outcome } from "../../contracts/architect.ts";

const reporting = `For a long final answer, return only {"report":"Full user-facing answer","summary":"One short conclusion for the console"}. Limit the summary to ${summaryLimit} characters. Omit tool logs, file contents and private data from the summary. Short answers can use plain text.`;
const question =
  'When you need user input, return only {"question":"Question"}';
const protocol = [
  question,
  'To delegate, call the Aeolus MCP tool "delegate" with category and task after your investigation. Use resume=true only to revise the last resumable assignment in that category. Stage one task, then immediately end this turn with a short acknowledgement. Never poll or run the delegated work. Aeolus will resume you for review. Never print delegation JSON.',
  "If delegation is required or explicitly requested and no assignment fits, ask for clarification.",
].join("\n");
// Compatibility keys retain the serial protocol for established sessions.
const batchProtocol = [
  question,
  'To delegate, follow current tools over stale single-task hints. One proposal per turn can contain multiple jobs. For independent outcomes call the Aeolus MCP tool "delegate_batch". Use "delegate" with serialReason for coupled work or revisions. Check current eligibility before resume=true. Never poll, run a staged job or print delegation JSON.',
  "If delegation is required or explicitly requested and no assignment fits, ask for clarification.",
].join("\n");
// Apply advisory guidance on resume without changing a captured
// assignment or the native session's compatibility fingerprint.
const verification = `Own the design and interfaces across outcomes. Consider future evolution, compatibility and failure modes. Decide invariants and tests that expose defects yourself. Set each job's stop point and deferred work. If requirements conflict or a decision is missing, ask the user before delegating.
Before each delegation and after each review, inspect worktrees, local and remote builds, free space, output users and reusable results. Estimate peak space per filesystem including rotated outputs and concurrent jobs. Avoid replicas. Name what to reuse and retire. Reclaim only authorized temporary resources owned by this task after checks and all users finish, before allocating more if space is tight. Preserve edits, evidence and anything of uncertain ownership.
Identify independently reviewable outcomes, dependencies, shared writes and exclusive checks each time. When available use delegate_batch to propose independent outcomes together. Group coupled edits with regression tests. Split by review boundary, never file count. Run independent edits and private checks concurrently. If only validation needs a shared build or device, reserve it only on a verificationOnly job with after listing the edits to integrate first. Use inspect_workspace when isolation is unclear.
Batch edits require a clean authorized development branch. In enclosing projects pass the verified relative Git root as repository. Never discard changes. Keep coupled work serial. Use serial delegation if commits or isolation are unavailable. Review each job's diff and checks separately. Integrate verified temporary branch commits only into the authorized development branch, preserving ancestry. Never push or merge into main or master.
After review or interruption verify prior effects and reassess unfinished work. For a proven test-only build blocker, fix the fixture or test and rerun focused checks. Return before changing behavior. Put common constraints in shared once. Cite paths, symbols and revisions instead of copying reports or source. Reuse findings, inspect changes and follow all required project reads.
Choose by current risk. Use the configured high-risk scope for core logic, contracts, concurrency, lifetimes, state transitions and migrations even for one line. Restoring local behavior can be routine. File names, prior category and future work alone never decide risk. Prefer automation and the least costly suitable configured category when known. Honor explicit models, scopes and required delegation. Never change routing.
Estimate context growth. On contextReview weigh rereading against continuation. Resume an eligible focused revision if context helps. For independent work start fresh with commits, constraints, evidence and gaps. On toolReview diagnose repeated failures or regeneration and narrow the next task. Never delegate the roadmap.
Choose verification by risk. Specify document checks for prose, focused tests for local edits, integration checks across boundaries and broader coverage for contracts, concurrency or lifecycle changes. Reserve full regression for acceptance unless risk, the user or project rules require it sooner.
Run direct consumer checks for shared contracts without wider edits. Stop on unexpected incompatibilities. After integration, group outstanding final gates in one verification-only task when available. Require the revision, checks and residual risks.
Compare the same revision, local changes and configuration. Reuse successful gates for unchanged inputs. Test disputed behavior and revert each injection before continuing. Investigate failures and fill gaps. Zero selected tests cannot prove success.
Use foreground commands or completion notifications, never fixed sleeps to estimate duration. End the turn after staging and let Aeolus resume review. Staging awaits daemon validation. Never claim launch or resume from staging. Correct rejected proposals or ask for clarification.`;
export function rules(
  instructions?: string,
  delegation = true,
  work?: WorkProfile,
  waitAttempt?: string,
) {
  return (
    (work ? workInstructions(work) + "\n\n" : "") +
    [
      assignmentPolicy(instructions) || noAssignments,
      delegation && instructions ? batchProtocol : question,
      reporting,
    ]
      .filter(Boolean)
      .join("\n\n") +
    '\nFor a choice use {"question":"Which?","choices":["A","B"],"multiple":true,"custom":true}. Use 2-12 distinct short labels. Omit multiple for one choice or custom to forbid text.' +
    "\nLead with one decision. For known lists show [Review i/n] and source ID. Address all parts and paths. Respect constraints. Follow-ups do not grant consent." +
    "\nAt milestones report decision, revision, checks, results, evidence and open risks." +
    (delegation && instructions ? "\n" + verification : "") +
    (waitAttempt
      ? "\nBefore a known long external wait, call the Aeolus MCP tool report_wait with a matching reason and bounded duration. Call it with action end as soon as the wait ends. Prefer foreground completion notifications. Never leave background polling running after your reply, renew the wait automatically or use it for delegated jobs."
      : "")
  );
}
export function compatibilityRules(instructions?: string, delegation = true) {
  return [
    assignmentPolicy(instructions, true),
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
    const recovered = recoverReport(result);
    if (recovered) return recovered;
    const prompt = trailingQuestion(result);
    return prompt ? { result: prompt.question, ...prompt } : { result };
  }
  if (!value || typeof value !== "object") return { result };
  const answer = report(value);
  if (answer) return answer;
  if ("delegate" in value || "question" in value) {
    const prompt = parseQuestion(value);
    if (prompt) return { result, ...prompt };
    return { result, error: "Invalid architect question or delegation" };
  }
  return { result };
}
