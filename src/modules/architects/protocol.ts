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
// Optional answer formats do not invalidate older native sessions.
export function rules(
  instructions?: string,
  delegation = true,
  work?: WorkProfile,
) {
  return (
    (work ? workInstructions(work) + "\n\n" : "") +
    compatibilityRules(instructions, delegation) +
    '\nFor a choice, use {"question":"Which targets?","choices":["First","Second"],"multiple":true,"custom":true}. Use 2–12 distinct short choices. Omit multiple for single selection and custom to restrict answers to the listed choices.' +
    "\nAsk one independent decision at a time. Lead with the concrete question and keep background brief. For a known checklist show [Review i/n] with the original item ID. Never invent totals or renumber source items. Allow custom replies when discussion is possible. Address every part of a reply, including referenced paths. Preserve earlier constraints and explicit choices unless superseded. A follow-up or extra context is not approval."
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
