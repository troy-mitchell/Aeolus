import { commandSummary } from "./command-summary.ts";
import { maxSubagents, type Subagent } from "./subagents.ts";
import { excerpt } from "./work.ts";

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

// Only explicitly public statements or dedicated presentation fields are
// candidates. Never accept prompts, raw commands, diffs, reasoning blocks,
// tool output or a terminal report as a source for this function.
export function publicLine(value: unknown, max = 120) {
  if (typeof value !== "string" || value.length > 8192) return;
  // Omit inline code as a unit. Preserve useful public prose around a
  // quoted command or filename, never the argument itself.
  if (value.includes("\x60\x60")) return;
  const line = value
    .replace(/\x60[^\x60\r\n]+\x60/gu, "…")
    .replace(/\s+/gu, " ")
    .trim();
  if (
    !line ||
    /^…(?:\s*…)*$/u.test(line) ||
    /[\p{Cc}\p{Cf}\p{Cs}]/u.test(line) ||
    /[<>{}\x60]|^\[|^[$>#] |-----BEGIN|(?:\w+:\/\/|www\.)|(?:^|[\s("'=])[~.]*[\\/]|[a-z]:\\|[\w.-][/\\][\w.-]|(?:^|\s)--?\w|[\w+.-]+@[\w.-]+|[a-zA-Z0-9_+=-]{32,}/iu.test(
      line,
    ) ||
    excerpt(line, 8192) !== line
  )
    return;
  const points = Array.from(line);
  return points.length <= max
    ? line
    : points
        .slice(0, max - 1)
        .join("")
        .trimEnd() + "…";
}

export function displayNote(
  kind: NoteKind,
  value: unknown,
  slot?: number,
): DisplayNote | undefined {
  if (!sources.includes(kind)) return;
  if (
    slot !== undefined &&
    (!Number.isSafeInteger(slot) || slot < 1 || slot > maxSubagents)
  )
    return;
  if (slot == null && (kind === "title" || kind === "action")) return;
  if (slot != null && kind === "plan") return;
  // A patch may explicitly withdraw a transient label.
  if (
    slot != null &&
    value === "" &&
    ["title", "progress", "summary", "action"].includes(kind)
  )
    return { kind, text: "", slot };
  const text =
    kind === "action"
      ? commandSummary(value)
      : publicLine(value, slot == null ? 200 : kind === "title" ? 80 : 120);
  if (text === undefined) return;
  return slot === undefined ? { kind, text } : { kind, text, slot };
}

export function validNote(note: unknown): note is DisplayNote {
  if (
    typeof note !== "object" ||
    !note ||
    Array.isArray(note) ||
    !Object.keys(note).every((k) => ["slot", "kind", "text"].includes(k))
  )
    return false;
  const { kind, text, slot } = note as DisplayNote;
  return (
    typeof text === "string" && displayNote(kind, text, slot)?.text === text
  );
}
