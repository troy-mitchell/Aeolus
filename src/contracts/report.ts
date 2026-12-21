import { summaryLimit } from "./architect.ts";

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
