import { fit, saysNothing, visible } from "./display-line.ts";
import { redact } from "./redact.ts";

const wrapper =
  /^(?:\/(?:usr\/)?bin\/)?(?:zsh|bash|sh) -(?:l?c|cl) (?:'((?:'\\''|[^'])*)('|$)|"((?:\\[^]|[^"\\])*)("|$))\s*$/;

// The command inside `bash -lc '…'`. Its closing quote can only be missing
// when the text was cut.
function unwrapped(command: string, cut: boolean) {
  const found = wrapper.exec(command);
  if (!found || !(found[2] || found[4] || cut)) return command;
  return found[1] !== undefined
    ? found[1].replaceAll("'\\''", "'")
    : found[3].replace(/\\(["\\$\x60])/g, "$1");
}

function firstLine(command: string, cut = false) {
  let text = command;
  for (let before; before !== text;) {
    before = text;
    // Blank lines and comments come before the command.
    text = text.replace(/^(?:[ \t]*(?:#[^\r\n]*)?[\r\n]+)+/, "");
    text = unwrapped(text.trim(), cut);
  }
  const [first, ...rest] = text.split(/[\r\n]+/);
  const more = cut || rest.some((line) => line.trim());
  // Some values count only at the end of a line, so mask before the mark.
  const line = more ? redact(first).replace(/\s*\\?$/, " …") : first;
  return fit(line.replace(/\s+/gu, " ").trim(), 120);
}

// The first line of a command without its shell, for display only. It is
// masked, on one line and bounded. A later line can belong to a script, a
// patch or a here-document and never appears. Reading a summary again
// returns it unchanged.
export function commandSummary(raw: unknown): string | undefined {
  if (typeof raw !== "string") return;
  // Avoid scanning arbitrary native payloads. The last word is cut then, and
  // a part of a credential has no known shape.
  const cut = raw.length > 2048;
  const text = visible(raw.slice(0, 2048));
  let summary = firstLine(cut ? text.replace(/\s\S*$/, "") : text, cut);
  // A mask can take a quote away, and then a shell around it gets readable.
  for (let next; (next = firstLine(summary)) !== summary;) summary = next;
  return saysNothing(summary) || summary.startsWith("#") ? undefined : summary;
}
