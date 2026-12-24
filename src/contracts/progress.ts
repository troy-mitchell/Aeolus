import { commandSummary } from "./command-summary.ts";
import { mask, redact, star } from "./redact.ts";
import { maxSubagents, type Subagent } from "./subagents.ts";

export type ArchitectLine = { at: number; seq: number } & (
  | { kind: "plan" | "progress" | "summary"; text: string }
  | { kind: "child"; slot: number; status: Subagent["status"] }
  | { kind: "continued" }
);
export type ChildLabels = {
  title?: string;
  action?: string;
  summary?: TimedText;
  progress?: TimedText;
};
const sources = ["plan", "progress", "summary", "title", "action"] as const;
export type NoteKind = (typeof sources)[number];
export type DisplayNote = { kind: NoteKind; text: string; slot?: number };
export type TimedText = { text: string; at: number };

// A star of inline code or of a mask, until the whole line is known.
const literalStar = star;
const hiddenValue = literalStar.repeat(mask.length);
const invisible =
  /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|(?![\t-\r])[\p{Cc}\p{Cf}\p{Cs}\ufdd0-\ufdef]/gu;

// Clients draw the emphasis of a line. Code has none, so its other markers
// get the escape that every client understands.
function literal(code: string) {
  return code
    .replace(/\\(?=[*~_[\]\\])|~(?=~)|(?<=~)~/g, "\\$&")
    .replaceAll("*", literalStar);
}

// The markers of headings, lists, rules and code fences belong to a line of
// their own. In a joined text they would stand inside a sentence. A published
// line has no line break, so reading it again skips this step.
function joined(text: string) {
  if (!text.includes("\n")) return text;
  let fence = "";
  return text
    .split(/\r?\n/)
    .flatMap((row) => {
      const marks = /^[ \t]*(\x60{3,}|~{3,})/.exec(row)?.[1] ?? "";
      if (fence) {
        if (!marks.startsWith(fence) || row.trim() !== marks)
          return literal(row.replaceAll("\x60", ""));
        fence = "";
        return [];
      }
      if (marks && !row.trim().slice(marks.length).includes("\x60")) {
        fence = marks;
        return [];
      }
      if (/^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/.test(row)) return [];
      const heading = /^[ \t]*#{2,6}[ \t]+(.*\S)/.exec(row)?.[1];
      if (heading) return heading.includes("*") ? heading : `**${heading}**`;
      return row.replace(/^[ \t]*[-*+][ \t]+(?=\S)/, "• ");
    })
    .join("\n");
}

// Cuts a line at its limit and never inside a mask. A cut line can read
// differently, so it is masked again.
function fit(text: string, max: number) {
  let line = redact(text);
  for (let room = max; ; room--) {
    const points = Array.from(line);
    if (points.length <= max) return line;
    let cut = points.slice(0, room - 1).join("");
    for (const { 0: unit, index } of line.matchAll(/(?:\\[*~_[\]\\])+|\*{3}/g))
      if (index < cut.length && index + unit.length > cut.length)
        cut = line.slice(0, index);
    line = redact(cut.replace(/[\s…]+$/u, "") + "…");
  }
}

// Only explicitly public statements or dedicated presentation fields are
// candidates. Never accept prompts, raw commands, diffs, reasoning blocks,
// tool output or a terminal report as a source for this function: it masks
// known credentials and shows everything else. Reading a published line
// again returns it unchanged.
export function publicLine(value: unknown, max = 120) {
  if (typeof value !== "string" || value.length > 8192) return;
  const text = joined(redact(value.replace(invisible, ""), hiddenValue))
    .replace(/(?<!\x60)(\x60+)(?!\x60)([^]*?[^\x60])\1(?!\x60)/g, (...found) =>
      literal(found[2]),
    )
    .replaceAll("\x60", "")
    .replace(/\s+/gu, " ")
    .trim();
  let line = redact(text, hiddenValue);
  // Two stars can read as emphasis, and so can one in a line that is cut.
  const pairs =
    line.match(/[*\ufdd0]+/g)?.[1] ||
    line.endsWith("…") ||
    Array.from(line).length > max;
  line = fit(line.replaceAll(literalStar, pairs ? "\\*" : "*"), max);
  // Punctuation and masks alone say nothing.
  return /^[\s\p{P}]*$/u.test(line) ? undefined : line;
}

const limit = (kind: NoteKind, slot?: number) =>
  slot == null ? 200 : kind === "title" ? 80 : 120;

function allowed(kind: NoteKind, slot?: number) {
  if (!sources.includes(kind)) return false;
  if (slot == null) return kind !== "title" && kind !== "action";
  return (
    kind !== "plan" &&
    Number.isSafeInteger(slot) &&
    slot >= 1 &&
    slot <= maxSubagents
  );
}

export function displayNote(
  kind: NoteKind,
  value: unknown,
  slot?: number,
): DisplayNote | undefined {
  if (slot === null || !allowed(kind, slot)) return;
  // A patch may explicitly withdraw a transient label.
  const text =
    slot !== undefined && value === ""
      ? ""
      : kind === "action"
        ? commandSummary(value)
        : publicLine(value, limit(kind, slot));
  if (text === undefined) return;
  return slot === undefined ? { kind, text } : { kind, text, slot };
}

// Reads the note of a worker, which can be older than this daemon. An older
// filter let some text through that is masked today. Mask it here and accept
// the record: a refused one is a gap, and a gap stops the automatic handoff.
export function readNote(note: unknown): DisplayNote | undefined {
  if (
    typeof note !== "object" ||
    !note ||
    Array.isArray(note) ||
    !Object.keys(note).every((k) => ["slot", "kind", "text"].includes(k))
  )
    return;
  const { kind, text, slot } = note as DisplayNote;
  if (typeof text !== "string" || slot === null || !allowed(kind, slot)) return;
  if (kind === "action")
    return displayNote(kind, text, slot)?.text === text
      ? { kind, text, slot }
      : undefined;
  if (slot !== undefined && !text) return { kind, text, slot };
  const max = limit(kind, slot);
  if (
    !text.trim() ||
    text.length > 2 * max ||
    Array.from(text).length > max ||
    /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(text)
  )
    return;
  const shown = fit(text, max);
  return slot === undefined
    ? { kind, text: shown }
    : { kind, text: shown, slot };
}
