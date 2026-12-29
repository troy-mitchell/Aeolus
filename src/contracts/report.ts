import { summaryLimit } from "./architect.ts";
import { trailingQuestion, type Form } from "./question.ts";

export function report(value: unknown) {
  if (
    !value ||
    typeof value !== "object" ||
    !("report" in value) ||
    typeof value.report !== "string" ||
    !value.report.trim() ||
    !("summary" in value) ||
    typeof value.summary !== "string" ||
    Object.keys(value).length !== 2
  )
    return;
  const summary = value.summary.trim();
  return summary && Array.from(summary).length <= summaryLimit
    ? { result: value.report, summary }
    : { result: value.report };
}

// Some clients emit a Markdown backslash before punctuation directly in
// a JSON string. Preserve it as text. Never repair questions or actions.
export function recoverReport(text: string) {
  if (!/^\s*\{\s*"(?:report|summary)"\s*:/u.test(text)) return;
  // Consume existing escape pairs together. Four strings (two keys, two
  // values) exclude duplicate fields even though JSON.parse collapses them.
  let quotes = 0;
  const json = text.replace(/\\(.)|"/gsu, (token, char: string | undefined) => {
    if (!char) quotes++;
    else if (
      !['"', "\\", "/"].includes(char) &&
      /[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/u.test(char)
    )
      return "\\" + token;
    return token;
  });
  if (quotes !== 8 || json === text) return;
  try {
    return report(JSON.parse(json));
  } catch {
    return;
  }
}

// The snapshot may improve the presentation of a completed reply. Return
// text only, never a form or an answer address for the old decision.
export function historicalReport(text: string) {
  const report = recoverReport(text);
  if (report) return report.result;
  const prompt = trailingQuestion(text);
  if (prompt) return questionText(prompt);
}

// A question as the conversation shows it: its review, the question and its
// numbered choices. A live copy and the settled entry must use the same text.
export function questionText(prompt: {
  questionContext?: string;
  question?: string;
  form?: Form;
}) {
  const labels = prompt.form?.choices.map(
    (label, i) => `${i + 1}. ${label.replace(/[\\`*_\[\]<>|~]/gu, "\\$&")}`,
  );
  return [prompt.questionContext, prompt.question, labels?.join("\n")]
    .filter(Boolean)
    .join("\n\n");
}
