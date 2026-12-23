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

// Text that hides the whole line: markup, addresses, absolute, home or
// parent paths, secret patterns and options that carry a secret or a quoted
// value. Never publish the rest of such a sentence.
const withheld =
  /[<>{}\x60]|^\[|^[$>#] |-----BEGIN|\w+:\/\/|www\.|(?:^|[\s("'=])(?!\.\/)[~.]*[\\/]|[a-z]:\\|[\w+.-]+@[\w.-]+|[a-z0-9_+=-]{32,}|(?:^|\s)--?(?:\w[\w-]*[=\s]["']|(?:\w[\w-]*[-_])?(?:pass(?:word|wd|phrase)|secret|token|(?:access|api|private)[-_]?key|credentials?)(?![\w-]))/iu;

// Printable ASCII between spaces, quotes, brackets, list punctuation and
// other scripts.
const ascii = String.raw`[^\x00-\x20"'()*,;<>[\]\x60{}\x7f-\u{10ffff}]`;
// The word after a short option can always be its value. After a long option
// only a digit, a colon or an at sign tells a value from prose.
const pair = String.raw`(?:-\w[\w-]*\s+(?!-)${ascii}*\w|--\w[\w-]*\s+(?!-)${ascii}*[\d:@])`;
const optionValue = new RegExp(String.raw`(?:^|\s)${pair}`, "u");
const leadingPair = new RegExp("^" + pair, "u");

function hidden(text: string) {
  return (
    withheld.test(text) ||
    optionValue.test(text) ||
    excerpt(text, 8192) !== text
  );
}

const part = String.raw`[\p{L}\p{Nd}_.+-]`;
const shape = new RegExp(
  "^(?:" +
    [
      // An identifier, member access, call or file name.
      String.raw`\.?[\p{L}_]${part}*(?:\(\))?`,
      String.raw`\d${part}*\.[a-z]\w*`,
      // A version, a short commit or an option without a value. A longer
      // word after one dash can carry an attached value.
      String.raw`v?\d+(?:\.\d+)+(?:[-+]${part}*)?`,
      String.raw`[\da-f]{7,12}`,
      String.raw`--\w[\w-]*|-[a-z\d]{1,4}`,
      // A relative path or branch, optionally with a line and column.
      String.raw`(?![-+])(?:${part}+/)+(?:${part}+(?::\d+){0,2})?`,
    ].join("|") +
    ")$",
  "iu",
);
// Parent segments, hosts and credential files have the shape of a name.
// Outside code, a slash after another script reads as an absolute path.
const unsafeName =
  /(?:^|\/)\.\.|\d{1,3}(?:\.\d{1,3}){3}|^[^./][^/]*\.(?![cm]?[jt]sx?\/)[a-z]{2,}\/|^[^/]*\.(?:com|net|org)$|[^\x00-\x7f]\/[\w.+-]+\/[\w.-]|(?<![a-z\d])(?:\.env|credentials|secrets|id_(?:rsa|dsa|ecdsa|ed25519))|\.(?:pem|key|token)(?![\w.(-])/iu;
// Uppercase or hexadecimal runs with digits, runs that alternate between
// letters and digits, and long base64 text with slashes look like generated
// keys, not like chosen names.
const generated =
  /(?<![A-Za-z\d])(?:(?=[A-Z]*\d)[A-Z\d]{16}|(?=[a-f]*\d)[\da-f]{13}|(?=[A-Za-z\d]{16})[A-Za-z]*\d+[A-Za-z]+\d)|^(?=.*\d)(?=.*[A-Z])(?=.*[a-z])[A-Za-z\d+/]{32,}$/;

// The one allowlist for names in public text, inside and outside code.
function publicName(value: string) {
  return (
    Array.from(value).length <= 80 &&
    shape.test(value) &&
    !unsafeName.test(value) &&
    !generated.test(value) &&
    !hidden(value)
  );
}

// Emphasis around a label or a value separates them no more than a quote.
const joint = String.raw`[\s"'*~\x60“”‘’「」『』:：=,]*`;
const secretLabel = new RegExp(
  String.raw`(?:password|passwd|passphrase|passcode|secret|token|(?:api|access|private)[\s_-]*key|credentials?|密码|口令|令牌|密钥|凭据|凭证|验证码)${joint}(?:(?:is|are|was|是|为|叫)${joint})?$`,
  "iu",
);
// A name can still be the value of the label or option next to its span.
// Published text has no spans, so an option that would read as taking the
// following prose as its value cannot stay either.
function codeName(code: string, before: string, after: string) {
  const option = /(?:^|[\s\x60])(--?\w[\w-]*)\x60?\s+$/u.exec(before)?.[1];
  return publicName(code) &&
    (/\/|\(\)$/.test(code) || !secretLabel.test(before)) &&
    !leadingPair.test(code + after) &&
    !(option && leadingPair.test(option + " " + code))
    ? code
    : "…";
}

// Only a word with an inner slash or a leading option dash can expose a
// location or an argument. Leave all other prose alone: notes from an older
// worker contain no such word and must stay valid.
const word = new RegExp(
  String.raw`(?<!${ascii})(?:(?=${ascii}*[\w.-][/\\][\w.-])|(?<=^|\s)(?=--?\w))${ascii}+`,
  "gu",
);

// Clients draw emphasis and link labels without their markers. Judge that
// text too, or a marker could separate an option or a label from its secret.
function withholds(text: string) {
  const shown = text
    .replace(/!?\[([^[\]]+)\]\([^()\s]*\)/gu, "$1")
    .replace(/\\(?=[*~_[\]\\])|\*+|~~/gu, "");
  return hidden(text) || hidden(shown);
}

// Joining the lines of a message would leave the markers of its headings,
// lists and rules inside a sentence. A published line has no line break, so
// reading it again skips this step.
function joined(text: string) {
  if (!text.includes("\n")) return text;
  return text
    .replace(/^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gmu, "")
    .replace(/^[ \t]*#{2,6}[ \t]+([^\r\n]+)$/gmu, (_, heading: string) =>
      heading.includes("*") ? heading : "**" + heading.trim() + "**",
    )
    .replace(/^[ \t]*[-*+][ \t]+(?=\S)/gmu, "• ");
}

// Only explicitly public statements or dedicated presentation fields are
// candidates. Never accept prompts, raw commands, diffs, reasoning blocks,
// tool output or a terminal report as a source for this function. Reading
// a published line again returns it unchanged.
export function publicLine(value: unknown, max = 120) {
  if (typeof value !== "string" || value.length > 8192) return;
  if (value.includes("\x60\x60")) return;
  // Show a safe name from inline code. Omit any other span as a unit.
  const source = joined(value);
  const text = source
    .replace(/\x60([^\x60\r\n]+)\x60/gu, (span, code: string, at: number) =>
      codeName(code, source.slice(0, at), source.slice(at + span.length)),
    )
    .replace(/\s+/gu, " ")
    .trim();
  if (/[\p{Cc}\p{Cf}\p{Cs}]/u.test(text) || withholds(text)) return;
  let absolute = false;
  let line = text.replace(word, (found) => {
    // Sentence punctuation does not belong to a name. A dot segment does.
    const end = /(?<![.:!?/\\])[.:!?]+$/.exec(found)?.index ?? found.length;
    if (publicName(found.slice(0, end))) return found;
    absolute ||= /^(?!\.\/)(?:~|\.*[\\/])/.test(found);
    return "…" + found.slice(end);
  });
  if (absolute) return;
  const points = Array.from(line);
  if (points.length > max) {
    let cut = points.slice(0, max - 1).join("");
    // Part of a name could read as another location. Omit it instead.
    for (const { 0: found, index } of line.matchAll(word))
      if (index < cut.length && index + found.length > cut.length)
        cut = line.slice(0, index);
    line = cut.replace(/[\s…]+$/u, "") + "…";
  }
  return !line || /^…(?:\s*…)*$/u.test(line) || withholds(line)
    ? undefined
    : line;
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
