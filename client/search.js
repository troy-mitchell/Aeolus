import { archived } from "./archive.js";
import { summary } from "./markdown.js";
import { identity } from "./appearance.js";
import { title } from "./model.js";
import { tr } from "./text.js";

/**
 * A text in one line. `match` is the part that was looked for, or empty.
 * @typedef {{ before: string, match: string, after: string }} Excerpt
 *
 * @typedef {object} Result
 * @property {string} key
 * @property {"project" | "message" | "archived"} kind An archived one opens its facts.
 * @property {import("./appearance.js").Identity} [mark]
 * @property {number} [at]
 * @property {Excerpt} title
 * @property {Excerpt} text
 * @property {import("./transcript.js").Place} open
 *
 * @typedef {{ key: string, label: string, rows: Result[] }} Group
 */

/**
 * The projects by their latest entry or run, the latest first.
 * @param {import("./snapshot.js").State} state
 */
export function recent(state) {
  /** @type {Map<string, number>} */
  const used = new Map();
  /** @param {string} id @param {number | null} [at] */
  const use = (id, at) => used.set(id, Math.max(used.get(id) ?? 0, at ?? 0));
  for (const { subject, at } of state.entries) use(subject, at);
  for (const { subject, started, ended } of state.runs) {
    use(subject, started);
    use(subject, ended);
  }
  /** @param {import("./snapshot.js").Subject} s */
  const at = (s) => used.get(s.id) ?? 0;
  return [...state.subjects].reverse().sort((a, b) => at(b) - at(a));
}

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
 * Cut a text so that a short row shows its first match, with up to `lead`
 * characters before it.
 * @param {string} [text]
 * @param {string} [wanted]
 * @param {number} [lead]
 * @returns {Excerpt}
 */
function excerpt(text = "", wanted = "", lead = 0) {
  const line = text.replace(/\s+/g, " ").trim();
  // Lower case can have another length, so look for the place in the text.
  const pattern = wanted
    .replace(/\s+/g, " ")
    .replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  const found = wanted ? new RegExp(pattern, "iu").exec(line) : null;
  if (!found) return { before: line.slice(0, 160), match: "", after: "" };
  const [match] = found;
  let before = line.slice(0, found.index);
  if (before.length > lead * 2) {
    // Whole characters, and whole words where the text has spaces.
    const near = [...before.slice(-lead * 2)].slice(-lead).join("");
    before = "…" + near.replace(/^\S*\s/, "");
  }
  const end = found.index + match.length;
  return { before, match, after: line.slice(end, end + 160) };
}

/**
 * What a message says around the match, without the marks of its Markdown.
 * A reply can be very long, so only that part is read.
 * @param {string} text
 * @param {string} wanted
 */
function words(text, wanted) {
  const at = text.toLowerCase().indexOf(wanted);
  return summary(text.slice(Math.max(0, at - 200), at + wanted.length + 400));
}

/** The end of a long path, which is what tells directories apart. */
const tail = (path = "", limit = 38) =>
  path.length > limit
    ? "…" + (/\/.*$/s.exec(path.slice(1 - limit))?.[0] ?? path.slice(1 - limit))
    : path;

/**
 * Projects by name, then by directory, and messages, the latest first. Below
 * them are archived projects. Their messages are not in the snapshot.
 * Without a query it offers the projects that were used last. `empty` says
 * why there is nothing to show.
 * @param {import("./snapshot.js").State} state
 * @param {string} query
 * @param {"all"|"projects"|"messages"} [scope] An empty query always returns recent projects.
 * @returns {{ groups: Group[], empty?: { title: string, hint: string } }}
 */
export function search(state, query, scope = "all") {
  const text = query.trim();
  const wanted = text.toLowerCase();
  /** @param {string} [value] */
  const matches = (value) => !!value?.toLowerCase().includes(wanted);
  /** @param {{ id: string, title: string, cwd?: string }} s @param {Result["kind"]} [kind] @returns {Result} */
  const project = (s, kind = "project") => ({
    key: (kind === "project" ? "subject-" : "archived-") + s.id,
    kind,
    ...(kind === "project" && { mark: identity(s) }),
    title: excerpt(s.title, text, 12),
    text: excerpt(matches(s.cwd) && wanted ? s.cwd : tail(s.cwd), text, 20),
    open: { id: s.id },
  });
  /** @param {string} key @param {string} label @param {Result[]} rows */
  const group = (key, label, rows) =>
    rows.length ? [{ key, label, rows }] : [];
  if (!wanted) {
    const rows = recent(state)
      .slice(0, 8)
      .map((s) => project(s));
    const groups = group("recent", tr("Recent projects"), rows);
    if (groups.length) return { groups };
    const hint = tr("Start a new project to see it here.");
    return { groups, empty: { title: tr("No projects yet"), hint } };
  }

  const named =
    scope === "messages"
      ? []
      : latest(state.subjects, 30, (s) => matches(s.title));
  const located =
    scope === "messages"
      ? []
      : latest(
          state.subjects,
          30 - named.length,
          (s) => !matches(s.title) && matches(s.cwd),
        );
  const messages =
    scope === "projects"
      ? []
      : latest(state.entries, 60, (e) => matches(e.text));
  const subjects = new Map(state.subjects.map((s) => [s.id, s]));
  const old = scope === "messages" ? [] : latest(
    archived(state),
    30,
    (s) => matches(s.title) || matches(s.cwd),
  );
  const groups = [
    ...group(
      "projects",
      tr("Projects"),
      [...named, ...located].map((s) => project(s)),
    ),
    ...group(
      "messages",
      tr("Messages"),
      messages.map((e, i) => {
        const subject = subjects.get(e.subject);
        return {
          key: e.subject + "-" + (e.id ?? i),
          kind: "message",
          mark: subject ? identity(subject) : undefined,
          at: e.at ?? undefined,
          title: excerpt(title(state, e.subject)),
          text: excerpt(words(e.text, wanted), text, 20),
          open: { id: e.subject, entry: e.id },
        };
      }),
    ),
    ...group(
      "archived",
      tr("Archived"),
      old.map((s) => project(s, "archived")),
    ),
  ];
  if (groups.length) return { groups };
  return {
    groups,
    empty: {
      title: tr("No matches for") + " “" + text + "”",
      hint: tr("Try part of a title, a directory or a message."),
    },
  };
}
