import { visible } from "../../contracts/display-line.ts";
import { redact } from "../../contracts/redact.ts";

// The end of a thinking stream that can be shown while the stream goes on.
//
// `redact` judges a complete text. A stream can stop inside a credential, or
// before the word, quote or line that turns earlier text into one. Only the
// settled part of a window is therefore masked and shown. The window starts
// far before the shown end, so that a credential never loses its label.

export const shownLength = 400;
const windowLength = 8192;
const keptLength = 4096;

// Terminal sequences and characters that nobody can see. `redact` looks through
// them, so a label or a token can hold them.
const unseen = String.raw`(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|\u001b(?:[ -/]+[0-~]|[NO][^\u0000-\u001f\u007f]|[78=>M])|(?![\t\n\r])[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\u2028-\u202f]`;
// The end of the stream can cut a sequence off.
const unfinished = String.raw`(?:\u001b\[|\u009b)[0-?]*[ -/]*$|\u001b(?:[ -/]*|[NO])$`;
const hidden = new RegExp(unseen, "gu");
// A window title or the target of a link is not a part of the text.
const payload =
  /(?:\u001b[\]PX^_]|[\u0090\u0098\u009d-\u009f])[^\u0007\u001b\u009c\n]*(?:\u0007|\u001b\\|\u009c)?/g;

// Models mark a heading or a word this way. The shown text is plain.
const bold = /(?<![*\w])\*\*(?=\S)([^*\n]+)(?<=\S)\*\*(?![*\w])/g;

// The characters that the rules of `redact` see, with their places in the
// source. Markdown emphasis does not count either.
const marks = new RegExp(
  String.raw`${unfinished}|${unseen}|\\\*|\\(?=[~_[\]\\])|\*+|~~`,
  "gu",
);
function bare(source: string) {
  const at: number[] = [];
  let text = "",
    from = 0;
  const keep = (start: number, end: number) => {
    for (let i = start; i < end; i++) at.push(i);
    text += source.slice(start, end);
  };
  for (const { 0: found, index } of source.matchAll(marks)) {
    keep(from, index);
    from = index + found.length;
    if (found === "\\*") keep(from - 1, from);
    else if (found.startsWith("***")) keep(index, index + 3);
  }
  keep(from, source.length);
  at.push(source.length);
  return { text, at };
}

const ascii = (text: string, at: number) => text.charCodeAt(at) < 0x80;

// Where the last word before a place starts. No token holds a character
// outside ASCII, so one ends a word as a space does. Only an address or a
// form can go on after it.
function lastWord(text: string, end: number) {
  let from = end;
  while (from && /\S/.test(text[from - 1])) from--;
  const open = text.slice(from, end).search(/[=&?#@]|\/\//);
  let start = open < 0 ? end : from + open;
  while (start > from && ascii(text, start - 1)) start--;
  return start;
}

const option =
  "(?<![\\w-])--?(?:pass|token|api|client|access|account|auth|session|secret|bearer|cred)";
// A label, or the beginning of a key. What it stands for can depend on the
// rest of the line: another field can follow, or the end of a quote.
const label = new RegExp(
  "(?:key|token|secret|pass|pw|cred|auth|cookie|bearer|signature|private-lines)[\\w.-]{0,128}(?: key)?(?: data)?[\"'`\\\\]*[ \\t]*[=:：]" +
    "|(?:user|login|basic|proxy)[\\w.-]{0,128}[\"'`\\\\]*[ \\t]*=" +
    `|${option}|(?:docker|podman|nerdctl)\\W{1,8}login|-----[BE]`,
  "i",
);
function labelled(text: string) {
  let at = text.search(label);
  while (at > 0 && /\S/.test(text[at - 1]) && ascii(text, at - 1)) at--;
  return at;
}

const armor = /-----(BEGIN|END)[A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/g;
function openKey(text: string) {
  let open: RegExpExecArray | undefined;
  for (const found of text.matchAll(armor))
    open = found[1] === "END" ? undefined : (open ?? found);
  return open;
}

// Lines of a key can come before the only mark that names them.
function keyLines(text: string, end: number) {
  let from = end;
  for (let at = end, last = true; ; last = false) {
    while (at && /[\s\\]/.test(text[at - 1])) at--;
    const stop = at;
    while (at && /[^\s\\]/.test(text[at - 1])) at--;
    let row = text.slice(at, stop);
    if (text[at - 1] === "\\") row = row.replace(/^[rn]/, "");
    if (/^(?![0-9A-Fa-f]+$)[A-Za-z0-9+/=]{16,}$/.test(row)) from = at;
    else if (!last || !/^[A-Za-z0-9+/]{0,15}={0,2}$/.test(row)) return from;
  }
}

// A quoted argument can go on in the next line.
const argument = new RegExp(
  `((?:${option}[\\w-]*(?:[ \\t]*=|(?:[ \\t]|\\\\\\r?\\n)+)|login\\b[^\\n]{0,512}?[ \\t]-p[ \\t]*)["'])` +
    `(?:(?<=")(?:\\\\[^]|[^"\\\\]){0,512}|(?<=')(?:'\\\\''|[^']){0,512})$`,
  "i",
);
function openArgument(text: string, end: number) {
  const from = Math.max(0, end - 1200);
  const found = argument.exec(text.slice(from, end));
  return found ? { at: from + found.index, label: found[1] } : undefined;
}

// The label of a credential that goes on after a place, over several lines.
function openBlock(text: string, end: number) {
  const key = openKey(text.slice(0, end));
  if (key) return { at: key.index, label: key[0] };
  const lines = keyLines(text, end);
  const from = Math.max(0, lines - 64);
  const putty = /Private-Lines:[ \t]*\d+\s*$/.exec(text.slice(from, lines));
  if (putty) return { at: from + putty.index, label: putty[0].trimEnd() };
  return openArgument(text, end);
}

// The part of a text that no continuation can turn into a credential.
function settled(text: string) {
  const line = text.lastIndexOf("\n") + 1;
  const named = labelled(text.slice(line));
  let end = Math.min(
    lastWord(text, text.length),
    named < 0 ? text.length : line + named,
  );
  for (let next = text.length; ;) {
    const before = end;
    // The end of a key can be held back while its lines are not.
    end = openKey(text.slice(0, end))?.index ?? end;
    end = keyLines(text, end);
    end = openArgument(text, end)?.at ?? end;
    // One line break or tab can split a token.
    let gap = end;
    while (gap && /[\t\n\r]/.test(text[gap - 1])) gap--;
    if (gap < end) {
      const word = lastWord(text, gap);
      const whole = text.slice(word, next);
      // The next word is complete if it is held back for another reason.
      if (next === text.length || redact(whole) !== whole) {
        next = end;
        end = word;
        const start = text.lastIndexOf("\n", word - 1) + 1;
        const named = word ? labelled(text.slice(start, word)) : -1;
        if (named >= 0) end = start + named;
      }
    }
    if (end === before) return end;
  }
}

// A line can end with a name whose value follows in the next one.
const openName = (text: string, end: number) =>
  /(?:["'`:=\\]|bearer)\s*$/i.test(text.slice(Math.max(0, end - 40), end));

export class ThinkingText {
  private window = "";
  // Whether earlier text is gone, and what is known of the first line that is
  // left: it is whole, its lost beginning had no label, or it has no judgment.
  private cut = false;
  private first: "whole" | "part" | "unknown" = "whole";

  add(text: string) {
    for (let at = 0; at < text.length; at += keptLength) {
      this.window += text.slice(at, at + keptLength);
      if (this.window.length > windowLength) this.shorten();
    }
  }

  private shorten() {
    const { text, at } = bare(this.window);
    const far = (place: number, limit: number) =>
      this.window.length - at[place] > limit;
    const recent = at.findIndex((_, place) => !far(place, keptLength));
    const line = text.lastIndexOf("\n") + 1;
    const next = text.indexOf("\n", recent) + 1;
    this.cut = true;
    if (next) {
      // Keep whole lines, and a credential over several lines from its label.
      const block = openBlock(text, next);
      const start = block?.at ?? next;
      this.first = "whole";
      if (block && far(start, windowLength - keptLength / 4))
        this.window = block.label + "\n" + this.window.slice(at[next]);
      else {
        if (block ? text[start - 1] !== "\n" : openName(text, next))
          this.first = "unknown";
        this.window = this.window.slice(at[start]);
      }
    } else if (openKey(text)) {
      this.first = "whole";
      this.window = openKey(text)![0] + "\n" + this.window.slice(-128);
    } else {
      // A long line loses its beginning. A label in the lost part, or a word
      // that never ends, leaves the rest of the line without a judgment.
      let start = lastWord(text, recent);
      if (start <= line || far(start, keptLength + 1024)) {
        start = recent;
        this.first = "unknown";
      } else {
        // The label can begin in the lost part and end after it.
        const found = labelled(text.slice(line, start + 200));
        const named = found >= 0 && found < start - line;
        if (named || openName(text, line) || openBlock(text, line))
          this.first = "unknown";
        else if (line || this.first !== "unknown") this.first = "part";
      }
      this.window = this.window.slice(at[start]);
    }
  }

  /**
   * The last lines that can be shown, or an empty text. A complete stream has
   * nothing left to wait for.
   */
  read(complete = false): string {
    const { text, at } = bare(this.window);
    const end = complete
      ? (openKey(text)?.index ?? text.length)
      : settled(text);
    // Emphasis before a held character waits with it.
    const until = (place: number) =>
      complete && place === text.length
        ? this.window.length
        : place && at[place - 1] + 1;
    let source = this.window.slice(0, until(end));
    if (this.first !== "whole") {
      let line = text.indexOf("\n");
      while (line >= 0 && openName(text, line))
        line = text.indexOf("\n", line + 1);
      if (line < 0) line = text.length;
      const found = labelled(text.slice(0, line));
      const limit = this.first === "unknown" ? 0 : found < 0 ? line : found;
      if (limit < Math.min(line, end)) {
        // Leave out the rest of this line, but not a label that still counts.
        source = this.window.slice(0, until(limit));
        const on = Math.max(limit, openBlock(text, line + 1)?.at ?? line);
        if (end > on) source += this.window.slice(at[on], until(end));
      }
    }
    const masked = redact(source);
    let plain = visible(masked.replace(payload, "").replace(hidden, ""));
    plain = plain.replace(bold, "$1");
    // Without these parts, a text can read differently.
    if (plain !== masked) plain = redact(plain);
    plain = plain
      .replace(/\r\n?/g, "\n")
      .replace(/[^\S\n]+/g, " ")
      .replace(/ ?\n\s*/g, "\n")
      .trim();
    // The first word can be the rest of a token.
    if (this.cut) plain = plain.replace(/^[!-~]*\s*/, "");
    if (plain.length > shownLength)
      return plain
        .slice(-shownLength)
        .replace(/^[\udc00-\udfff]/, "")
        .replace(/^\S{1,40}\s+/, "");
    return plain;
  }
}
