import { executorWork } from "../delegation/guidance.ts";
import { assignmentPolicy } from "../../contracts/parallel.ts";
import type { WorkProfile } from "../../contracts/profile.ts";
import { workInstructions } from "../profiles/index.ts";
import { parseQuestion, trailingQuestion } from "../../contracts/question.ts";
import { recoverReport, report } from "../../contracts/report.ts";
import { summaryLimit, workspaceNotice, type Outcome } from "../../contracts/architect.ts";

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
export function rules(
  instructions?: string,
  delegation = true,
  work?: WorkProfile,
  waitAttempt?: string,
  others?: number,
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
    (delegation && instructions ? "\n" + executorWork : "") +
    (waitAttempt
      ? "\nUse report_wait before a long external wait, including a background command. Declare reason, duration and any known check interval before starting it. End it promptly. Prefer foreground notifications. Never renew, poll after replying or use for delegation."
      : "") +
    workspaceNotice(others)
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
