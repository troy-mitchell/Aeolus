import { redact } from "./redact.ts";

const invisible =
  /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|(?![\t-\r])[\p{Cc}\p{Cf}\p{Cs}\ufdd0-\ufdef]/gu;

// The text without terminal sequences and characters that nobody can see.
export const visible = (text: string) => text.replace(invisible, "");

// One bounded line as a worker wrote it, whatever its version.
export const boundedLine = (text: string, max: number) =>
  text.length <= 2 * max &&
  Array.from(text).length <= max &&
  !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(text) &&
  /\S/.test(text);

// Punctuation and masks alone say nothing.
export const saysNothing = (line: string) => /^[\s\p{P}]*$/u.test(line);

// Masks a line and cuts it at its limit, never inside a mask or an escaped
// character. A cut line can read differently, so it is masked again.
export function fit(text: string, max: number) {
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
