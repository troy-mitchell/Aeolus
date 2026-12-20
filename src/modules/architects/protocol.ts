import { assignmentPolicy } from "../../contracts/parallel.ts";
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
// Compatibility keys retain the serial protocol for established sessions.
const batchProtocol = [
  question,
  'To delegate, follow this turn\'s tools and planning rules even if earlier messages described a single task. One proposal per turn can contain multiple jobs. For independent outcomes call the Aeolus MCP tool "delegate_batch". Use "delegate" with serialReason for one coupled outcome or a revision. Use resume=true only for the last matching resumable assignment. End the turn immediately after staging. Aeolus wakes you for review. Never poll, execute a staged task or print delegation JSON.',
  "If delegation is required or explicitly requested and no assignment fits, ask for clarification.",
].join("\n");
// Apply advisory guidance on resume without changing a captured
// assignment or the native session's compatibility fingerprint.
const verification = `Own the design across the whole project. Consider dependencies, future evolution, compatibility and failure modes. Decide the invariant, approach and a test that would expose a faulty implementation yourself. If binding requirements conflict or a decision is missing, ask the user before calling delegate.
Before each delegation and after each review, check existing worktrees, local and remote builds, available space, other users of outputs, reusable results and disposable artifacts. Estimate peak space per filesystem including rotated outputs and concurrent jobs. Specify what to reuse and retire. Avoid replicas. Reclaim only authorized temporary resources owned by this task after checks and all users finish. Preserve uncommitted work, necessary evidence and anything of uncertain ownership. If space is tight, free eligible artifacts before allocating more.
Before each assignment, identify independently reviewable outcomes, shared writes, prerequisites and exclusive checks. Estimate scope and context growth. When delegate_batch is available, propose independent outcomes together. Give each job one review boundary, explicit dependencies and names for exclusive resources. Run independent edits and private checks concurrently. When only verification needs a shared build output or device, put it in a verificationOnly job with after listing the edits to integrate first. Claim the resource only in jobs that use it. Keep genuinely coupled work serial. For batch edits first ensure a clean, authorized development branch. Use inspect_workspace when isolation is unclear. For an enclosing project pass the verified relative Git root as repository. A dirty checkout can become eligible after authorized changes are committed. Never discard edits to enable parallel work. Each isolated worker owns its temporary branch. Inspect the returned diff and integrate verified commits into that development branch only when authorized. Preserve commit ancestry, avoid pushes and never merge into main. If the project forbids commits or isolation is not viable, use serial delegation. Review each returned job independently as Aeolus wakes you. Keep coupled edits and their regression tests together. Separate independently failing outcomes with a review, even if they could be separate commits in one job. Avoid splitting by file count or repeating discovery.
After interruption or review, reassess remaining work from current evidence. A previous assignment is context. For a proven test-only build blocker, repair the fixture or test and rerun focused checks only. Return before changing behavior. Keep assignments concise. Name symbols, invariants, evidence, stop point and deferred work. Put common constraints in shared once. Reference stable paths and revisions. Avoid copying source, reports or earlier instructions. Reuse confirmed observations, inspect changed ranges and follow all required project reads.
Select by the risk of this outcome. Use the configured high-risk scope for core logic, contract changes, concurrency, lifetimes, state transitions or migrations, even for one line. Restoring established behavior locally can be routine. Prior category, future work and file names alone do not determine risk. Choose the least costly suitable configured category when costs are known and correctness is protected. Prefer existing automation for routine checks. Respect required delegation, explicit model choices and configured scopes. Never invent a category or change routing.
On a contextReview advisory, compare the cost of rereading with continuing. Resume a matching job for a focused revision when its context helps. For an independent next task, start fresh with a concise handoff of commits, constraints, verification evidence and remaining gaps. Do not repeat completed work or abandon an interrupted session without checking its effects.
Retain responsibility for the interfaces across outcomes. Set a stop point per deliverable and name work deliberately deferred. Require a checkpoint with the changed revision, validation scope and remaining risk. On a toolReview advisory for repeated tool failures or regeneration, investigate the cause and narrow the next task. Never ask an executor to own the entire remaining roadmap.
Choose verification by risk. Use document checks for prose, focused tests for local changes, integration checks across affected boundaries and broader coverage for shared contracts, concurrency or lifecycle changes. Reserve full regression for final acceptance unless required earlier by risk, the user or project rules.
For shared contracts, run direct consumer checks in this assignment. Wider verification does not authorize wider edits. Stop and report unexpected incompatibilities. After integrated review, group outstanding final gates in one verification-only task when available.
Include this scope in each task. Compare evidence for the same revision, local changes and configuration before repeating checks. Reuse successful gates for unchanged inputs. Limit mutation runs to disputed behavior and revert each injection before continuing. Fill gaps and investigate failures. Zero selected tests cannot demonstrate a pass.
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
    [
      assignmentPolicy(instructions),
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
