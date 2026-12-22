import { title } from "./model.js";

/**
 * Projects by name or directory, then messages, the latest first.
 * @param {import("./snapshot.js").State} state
 * @param {string} query
 * @returns {{ key: string, kind: "project" | "message", title: string, text: string, open: import("./transcript.js").Place }[]}
 */
export function search(state, query) {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return [];
  const projects = [...state.subjects]
    .reverse()
    .filter((s) => (s.title + " " + s.cwd).toLowerCase().includes(wanted))
    .slice(0, 30);
  const messages = [...state.entries]
    .reverse()
    .filter((e) => e.text.toLowerCase().includes(wanted))
    .slice(0, 60);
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
      text: e.text.slice(0, 140),
      open: { id: e.subject, entry: e.id },
    })),
  ];
}
