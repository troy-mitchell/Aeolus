import { z } from "zod";

export const questionFields = {
  question: z.string().min(1).max(4096),
  choices: z.array(z.string().min(1).max(160)).min(2).max(12).optional(),
  multiple: z.boolean().optional(),
  custom: z.boolean().optional(),
};
const schema = z.strictObject(questionFields);
export type Question = z.infer<typeof schema>;
export type Form = { choices: string[]; multiple?: boolean; custom?: boolean };

export function parseQuestion(value: unknown) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) return;
  const { question, choices, multiple, custom } = parsed.data;
  if (!question.trim()) return;
  if (!choices) {
    if (multiple === undefined && custom === undefined) return { question };
    return;
  }
  if (
    choices.some((text) => text !== text.trim() || /[\p{Cc}]/u.test(text)) ||
    new Set(choices).size !== choices.length
  )
    return;
  return { question, form: { choices, multiple, custom } };
}

// A final question can follow a review. Only a single, standalone object
// outside Markdown examples is eligible. Never repair JSON for a control.
export function trailingQuestion(text: string) {
  if (!text.trimEnd().endsWith("}") || !text.includes('"question"')) return;
  let start = -1;
  let fence = "";
  const blocks = /^ {0,3}(`{3,}|~{3,}|\{|\[(?=[ \t]*(?:\{|$)))/gmu;
  for (const line of text.matchAll(blocks)) {
    const marker = line[1];
    if (fence) {
      const tail = text.slice(line.index + line[0].length);
      if (marker.startsWith(fence) && /^[ \t]*(?:\r?\n|$)/u.test(tail))
        fence = "";
    } else if (marker === "{" || marker === "[") {
      if (start >= 0 || marker === "[") return;
      start = line.index;
    } else {
      fence = marker;
    }
  }
  if (start < 1) return;
  const questionContext = text.slice(0, start).trimEnd();
  if (!questionContext) return;
  const json = text.slice(start);
  let value;
  try {
    value = JSON.parse(json);
  } catch {
    return;
  }
  const prompt = parseQuestion(value);
  if (!prompt) return;
  // JSON.parse collapses duplicate keys. Count the original keys, including
  // escaped spellings, without mistaking quoted text for a field name.
  let keys = 0;
  for (const token of json.matchAll(/"(?:\\.|[^"\\])*"(\s*:)?/gu))
    if (token[1]) keys++;
  if (keys !== Object.keys(value).length) return;
  return { questionContext, ...prompt };
}

// Only stored choices and user-supplied text can reach the recipient.
// Numeric indices are local to the question whose identity was checked.
export function answerText(
  form: Form | undefined,
  body: Record<string, unknown>,
) {
  const { choices, text } = body;
  if (choices !== undefined) {
    if (
      !form ||
      !Array.isArray(choices) ||
      !choices.length ||
      text !== undefined ||
      (!form.multiple && choices.length !== 1) ||
      new Set(choices).size !== choices.length ||
      choices.some(
        (i) => !Number.isSafeInteger(i) || i < 0 || i >= form.choices.length,
      )
    )
      throw Error("Invalid answer selection");
    return choices.map((i) => form.choices[i]).join("\n");
  }
  if (typeof text !== "string" || !text.trim()) throw Error("Enter an answer");
  if (form && !form.custom) {
    const selected = text.split("\n");
    if (
      (!form.multiple && selected.length > 1) ||
      new Set(selected).size !== selected.length ||
      !selected.every((value) => form.choices.includes(value))
    )
      throw Error("Select a listed answer");
  }
  return text;
}
