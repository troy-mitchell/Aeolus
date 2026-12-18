import { homedir } from "node:os";
import { resolve } from "node:path";

const marker = /(?:^|[^\w.:/~])(?:~|\.{1,2})?\//u;

// Check web links as a whole before looking for local paths. Stop at
// prose delimiters so a second directory after a link stays visible.
const webLink =
  /(?<![\w./~+-])https?:\/\/(?![/?#])[\p{L}\p{M}\p{N}._~:/?#\[\]@!$&*+=%-]+/giu;

function localPaths(text: string, links?: Set<string>) {
  if (!text.includes("://")) return text;
  return text.replace(webLink, (url) => {
    if (!URL.parse(url)?.hostname) return url;
    links?.add(url);
    // A copied URL may omit the sentence's final punctuation.
    links?.add(url.replace(/[.!?]$/u, ""));
    // A NUL keeps the two sides from joining into a valid filesystem path.
    return "\0";
  });
}

function bounded(text: string, at: number, path: string, reference = false) {
  const before = text[at - 1];
  const end = at + path.length;
  if (before && ['"', "'", "`", "“"].includes(before)) {
    const close = before === "“" ? "”" : before;
    return text[end] === close && !path.includes(close);
  }
  if (reference && /\s/u.test(path)) return false;
  return (
    !/[\w.:/~+-]/.test(before ?? "") &&
    !/^[\w/~+-]|^\.[\w.]/.test(text.slice(end, end + 2))
  );
}

function* occurrences(text: string, path: string, reference = false) {
  if (!path) return;
  for (
    let at = text.indexOf(path);
    at >= 0;
    at = text.indexOf(path, at + path.length)
  ) {
    if (bounded(text, at, path, reference)) yield at;
  }
}

// Verify a proposed span without deriving a project name from prose.
// A model may omit adjacent prose, but cannot substitute a parent, a
// sibling, a URL fragment or one of several conflicting workspaces.
export function pathEvidence(text: string, cwd?: string) {
  text = localPaths(text);
  if (!cwd) return !marker.test(text);
  if (!(cwd.startsWith("/") || cwd.startsWith("~/"))) return false;
  const offset = text.indexOf(cwd);
  if (offset < 0 || !bounded(text, offset, cwd)) return false;
  const before = text.slice(0, offset),
    after = text.slice(offset + cwd.length);
  return !marker.test(before) && !marker.test(after);
}

// A known directory can narrow retrieval next to a diagnostic path.
// Only the stricter single-workspace check can authorize a destination.
export function workspaceHint(text: string, cwd: string) {
  const home = homedir();
  const paths = [cwd];
  if (cwd.startsWith(home + "/")) paths.push("~" + cwd.slice(home.length));
  if (!paths.some((path) => text.includes(path))) return;
  text = localPaths(text);
  return paths.find((path) => !occurrences(text, path).next().done);
}

export function workspaceMention(text: string, cwd: string) {
  const path = workspaceHint(text, cwd);
  if (path && pathEvidence(text, path)) return path;
}

// A path somewhere in a new question is not permission to run an old task.
export function directoryReply(text: string, cwd?: string) {
  return (
    !!cwd &&
    [
      cwd,
      '"' + cwd + '"',
      "'" + cwd + "'",
      "`" + cwd + "`",
      "“" + cwd + "”",
    ].includes(text)
  );
}

// Mask complete, literal reference spans only for the workspace check.
// Never open the paths, rewrite the request or let a reference hide a
// registered project. A repeated path can occur in many stack frames.
export function withoutReferences(
  text: string,
  refs: string[] | undefined,
  subjects: readonly { cwd: string }[],
  workspace?: string,
) {
  if (!refs?.length) return text;
  const links = new Set<string>();
  text = localPaths(text, links);
  const projects = new Set(subjects.map((s) => s.cwd));
  const spans: [number, number][] = [];
  for (const ref of new Set(refs)) {
    if (links.has(ref)) continue;
    if (
      directoryReply(text.trim(), ref) ||
      !/^(?:~|\.{1,2})?\/[^/\s]/u.test(ref) ||
      /\p{Cc}/u.test(ref) ||
      marker.test(ref.slice(ref.indexOf("/") + 1))
    )
      return;
    // A model can label every path in a mixed request. Leave the
    // proposed workspace visible for independent validation below.
    if (ref === workspace && !occurrences(text, ref, true).next().done)
      continue;
    const absolute = ref.startsWith("~/")
      ? resolve(homedir(), ref.slice(2))
      : ref.startsWith("/")
        ? resolve(ref)
        : undefined;
    // Treat a project followed by punctuation as a project even if
    // the proposed reference includes the punctuation or a parent step.
    if (absolute) {
      for (const cwd of projects) {
        if (absolute.startsWith(cwd) && bounded(absolute, 0, cwd)) return;
      }
    }
    const count = spans.length;
    for (const at of occurrences(text, ref, true)) {
      spans.push([at, at + ref.length]);
    }
    if (spans.length === count) return;
  }
  let cursor = 0;
  let remaining = "";
  for (const [start, end] of spans.sort(([a], [b]) => a - b)) {
    if (start < cursor) return;
    remaining += text.slice(cursor, start) + " ";
    cursor = end;
  }
  remaining += text.slice(cursor);
  if (remaining.trim()) return remaining;
}

// A rendered excerpt can lose Markdown delimiters and column padding.
// Match adjacent lines as a unit. Seeing a path again in isolation says
// nothing about whether the user wants to work in that directory now.
export function withoutQuotedPaths(
  text: string,
  checked: string,
  report: string,
) {
  const lines = (value: string) =>
    value.split("\n").map((line) =>
      line
        .replace(/^\s*[-*+•]\s+/u, "• ")
        .replace(/\*\*([^*]+)\*\*/gu, "$1")
        .replace(/`([^`]+)`/gu, "$1")
        .replace(/(?<!\S)[|│](?!\S)/gu, " ")
        .replace(/\s+/gu, " ")
        .trim(),
    );
  const earlier = lines(report);
  const rows = lines(text);
  const rest = checked.split("\n");
  const pairs = new Set<string>();
  for (let i = 1; i < earlier.length; i++) {
    if (earlier[i - 1] && earlier[i])
      pairs.add(earlier[i - 1] + "\n" + earlier[i]);
  }
  for (let i = 1; i < rows.length; i++) {
    if (!rows[i - 1] || !rows[i]) continue;
    if (pairs.has(rows[i - 1] + "\n" + rows[i])) {
      rest[i - 1] = rest[i] = "";
      continue;
    }
    // A pasted last bullet may share a line with the new instruction.
    // Match a complete sentence and leave the suffix for path validation.
    if (i !== rows.length - 1) continue;
    for (let j = 1; j < earlier.length; j++) {
      const end = earlier[j];
      if (earlier[j - 1] !== rows[i - 1] || !end || !rows[i].startsWith(end))
        continue;
      const tail = rows[i].slice(end.length);
      if (!/^\s/u.test(tail) && !/[.!?。！？]$/u.test(end)) continue;
      if (!pathEvidence(tail) || !/^[\s\p{P}]*[\p{L}\p{N}]/u.test(tail))
        continue;
      rest[i - 1] = "";
      rest[i] = tail;
      break;
    }
  }
  const remaining = rest.join("\n");
  return /[\p{L}\p{N}]/u.test(remaining) ? remaining : checked;
}
