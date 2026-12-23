import { title } from "./model.js";

/**
 * The last `limit` rows that match, the latest first. A common text ends the
 * walk early, however long the history is.
 * @template T
 * @param {T[]} rows
 * @param {number} limit
 * @param {(row: T) => boolean} matches
 */
function latest(rows, limit, matches) {
  const found = [];
  for (let i = rows.length - 1; i >= 0 && found.length < limit; i--)
    if (matches(rows[i])) found.push(rows[i]);
  return found;
}

/**
 * Projects by name or directory, then messages, the latest first.
 * @param {import("./snapshot.js").State} state
 * @param {string} query
 * @returns {{ key: string, kind: "project" | "message", title: string, text: string, open: import("./transcript.js").Place }[]}
 */
export function search(state, query) {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return [];
  const projects = latest(state.subjects, 30, (s) =>
    (s.title + " " + s.cwd).toLowerCase().includes(wanted),
  );
  const messages = latest(state.entries, 60, (e) =>
    e.text.toLowerCase().includes(wanted),
  );
  return [
    ...projects.map((s) => ({
      key: "subject-" + s.id,
      kind: /** @type {const} */ ("project"),
      title: s.title,
      text: s.cwd ?? "",
      open: { id: s.id },
    })),
    ...messages.map((e, i) => ({
      key: e.subject + "-" + (e.id ?? i),
      kind: /** @type {const} */ ("message"),
      title: title(state, e.subject),
      text: e.text.slice(0, 140).replace(/\s+/g, " ").trim(),
      open: { id: e.subject, entry: e.id },
    })),
  ];
}
