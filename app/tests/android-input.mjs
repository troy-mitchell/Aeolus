import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);

// Even eight keys in a single injection can lose a directory separator.
// Finish each command before the next key. Keep the fixture and the proxy
// responsive while typing, and leave verification to the focused field.
export async function typeText(text, run = execute) {
  for (const key of text) {
    try {
      await run("adb", ["shell", "input", "text", key === " " ? "%s" : key]);
    } catch {
      // A rejected command includes its arguments. Never log or replay it.
      throw Error("Cannot enter text in the emulator");
    }
  }
}

// Read every tap from the same keyboard. Its position may change with
// focus, and a key label can also occur in the page behind it.
export function keyboardKeys(screen, field, word) {
  if (!screen.some((n) => n["resource-id"] === field && n.focused === "true"))
    return;
  const keys = [...word].map((letter) =>
    screen.find(
      (n) =>
        n["content-desc"]?.toLowerCase() === letter &&
        n.clickable === "true" &&
        n.height > 0,
    ),
  );
  if (keys.length && keys.every(Boolean)) return keys;
}

// UI Automator can put single quotes around an attribute that contains
// double quotes, including long selectable text. Unescape only once.
export function screenNodes(xml) {
  const entities = {
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": '"',
    "&apos;": "'",
    "&#10;": "\n",
  };
  const decode = (value) =>
    value.replace(/&(?:amp|lt|gt|quot|apos|#10);/g, (key) => entities[key]);
  return [...xml.matchAll(/<node ([^>]*)>/g)].map(([, source]) =>
    Object.fromEntries(
      [...source.matchAll(/([\w-]+)=(?:"([^"]*)"|'([^']*)')/g)].map(
        ([, key, double, single]) => [key, decode(double ?? single)],
      ),
    ),
  );
}
