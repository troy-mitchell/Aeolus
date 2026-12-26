// Conversations that left the list: what a client shows of them, how it moves
// one there and back, and the daemon's fixed texts about them. The terminal
// follows the same rules in tui/src/view/archive.rs and tui/src/archive.rs.
import { identity } from "./appearance.js";
import { refusal } from "./commands.js";
import { age, folder } from "./model.js";
import { date, number, tr } from "./text.js";

/**
 * @typedef {import("./snapshot.js").State} State
 * @typedef {import("./snapshot.js").Archived} Archived
 *
 * What the snapshot knows about one. Its messages are not among it.
 * @typedef {object} Details
 * @property {import("./appearance.js").Identity} mark
 * @property {string} title
 * @property {string} directory
 * @property {{ key: string, text: string }[]} facts
 * @property {string} note
 */

const DAY = 24 * 60 * 60 * 1000;

/** Whether this daemon can archive and restore. @param {State} state */
export const archives = ({ features }) =>
  ["archive", "restore"].every((name) => features?.subjects?.includes(name));

/** Whether a conversation can be archived. @param {State} state @param {string} id */
export const archivable = (state, id) =>
  id !== "main" && archives(state) && state.subjects.some((s) => s.id === id);

/** The archive, oldest first as the daemon lists it. @param {State} state @returns {Archived[]} */
export const archived = (state) =>
  archives(state) ? (state.archived ?? []) : [];

/** @param {State} state @param {string} id */
export const resting = (state, id) => archived(state).find((s) => s.id === id);

/** A number of days in a sentence with `{days}`. @param {number} n @param {string} one @param {string} many */
const days = (n, one, many) =>
  tr(n === 1 ? one : many).replace("{days}", number(n));

/** The second line of its row. @param {Archived} s @param {number} now */
export const brief = ({ cwd, lastActivity, unread }, now) =>
  [
    folder(cwd),
    !!lastActivity && age(now - lastActivity),
    !!unread && number(unread) + " " + tr("unread"),
  ]
    .filter(Boolean)
    .join(" · ");

/** Why and when, or nothing for one that was hidden before the archive. @param {Archived} s */
function reason({ at, reason, lastActivity }) {
  if (reason === "user") return tr("Archived by you") + " · " + date(at, true);
  if (reason === "age" && lastActivity)
    return days(
      Math.floor(Math.max(0, at - lastActivity) / DAY),
      "Archived after {days} day without activity",
      "Archived after {days} days without activity",
    );
}

/**
 * @param {State} state
 * @param {string} id
 * @returns {Details | undefined}
 */
export function details(state, id, now = Date.now()) {
  const s = resting(state, id);
  if (!s) return;
  const why = reason(s);
  return {
    title: s.title,
    mark: identity(s),
    directory: s.cwd ?? "",
    facts: [
      ...(s.lastActivity
        ? [
            {
              key: "activity",
              text: [
                tr("Last activity"),
                date(s.lastActivity, true),
                age(now - s.lastActivity),
              ].join(" · "),
            },
          ]
        : []),
      ...(why ? [{ key: "reason", text: why }] : []),
      ...(s.unread
        ? [
            {
              key: "unread",
              text: tr("Unread results") + " · " + number(s.unread),
            },
          ]
        : []),
    ],
    note: tr("Its messages are kept. Restore the conversation to read them."),
  };
}

/** What to say when a snapshot no longer has it. @param {State} state @param {string} id */
export function ended(state, id) {
  const s = state.subjects.find((s) => s.id === id);
  return s
    ? tr("Restored") + " · " + s.title
    : tr("This conversation is deleted.");
}

/** When the daemon archives by itself, and where to change it. @param {State} state */
export function rule(state) {
  const { archiveAfterDays: limit } = state;
  if (limit === undefined || !archives(state)) return;
  return limit
    ? days(
        limit,
        "A conversation is archived after {days} day without activity. Set archive.afterDays in config.json to change this.",
        "A conversation is archived after {days} days without activity. Set archive.afterDays in config.json to change this.",
      )
    : tr(
        "No conversation is archived by itself. Set archive.afterDays in config.json to change this.",
      );
}

/**
 * Archive or restore. The daemon accepts a change that is already made, so
 * each press is a request of its own. `commands()` would keep a lost one, and
 * its old answer would meet a later press that wants the same again. `note`
 * explains a failure. Without either result the client is gone.
 * @param {object} client
 * @param {(path: string, body: object) => Promise<any>} client.api
 * @param {() => Promise<unknown>} client.update Read a snapshot that includes the change.
 * @param {() => string} client.newId
 * @param {string} id
 * @param {"archive" | "restore"} action
 * @returns {Promise<{ done?: boolean, note?: string }>}
 */
export async function move({ api, update, newId }, id, action) {
  try {
    await api("subjects/" + id + "/" + action, { requestId: newId() });
  } catch (error) {
    const refused = refusal(error);
    return {
      note: tr(refused?.replace(/^Error: /, "") ?? "Response not confirmed"),
    };
  }
  await update();
  return { done: true };
}

const CHANGED = "The conversation changed. ";
const WHICH =
  "Several archived conversations match. Which one do you mean? Nothing was sent.";
const MEANT = "Do you mean this archived conversation? Nothing was sent.";
const DELETE =
  "Delete this archived conversation and send your request to a new one? This cannot be undone.";
const REQUEST = "Your request";
const LAST = " · last activity ";

/** The question in the first line of a text, if it is about the archive. @param {string} text */
function question(text) {
  const [line] = text.split("\n", 1);
  const first = line.startsWith(CHANGED) ? line.slice(CHANGED.length) : line;
  return [WHICH, MEANT, DELETE].find((q) => q === first);
}

/** Whether an approval of this text deletes a conversation. @param {string} text */
export const deletes = (text) => question(text) === DELETE;

/** "3 conversations archived after 30 days without activity" @param {string} text */
function announced(text) {
  const [, count, limit] =
    /^(\d+) conversations? archived after (\d+) days? without activity$/.exec(
      text,
    ) ?? [];
  if (!count) return;
  return tr(
    count === "1"
      ? "1 conversation archived after {limit} without activity"
      : "{count} conversations archived after {limit} without activity",
  )
    .replace("{count}", count)
    .replace("{limit}", days(Number(limit), "{days} day", "{days} days"));
}

/** A date, or that there is none. @param {string} text */
const seen = (text) => (text === "unknown" ? tr(text) : text);

/** `- Label · value` or `Label · value`. Only the label is the daemon's. @param {string} line */
function labelled(line) {
  const mark = line.startsWith("- ") ? "- " : "";
  const rest = line.slice(mark.length);
  const at = rest.indexOf(" · ");
  return at < 0
    ? mark + tr(rest)
    : mark + tr(rest.slice(0, at)) + " · " + seen(rest.slice(at + 3));
}

/**
 * A console message in the user's language. Titles, paths and the user's own
 * words stay as they are, and so does any other text. The cases are in
 * tests/fixtures/archive.json, for the terminal too.
 * @param {string} text
 */
export function spoken(text) {
  const line = announced(text);
  if (line) return line;
  const asked = question(text);
  if (!asked) return text;
  const lines = text.split("\n");
  // The title, and before a deletion the directory below it.
  const names = asked === DELETE ? 3 : 2;
  const request = lines.indexOf(REQUEST, names);
  return lines
    .map((line, i) => {
      if (!i) return (line.startsWith(CHANGED) ? tr(CHANGED) : "") + tr(asked);
      const verbatim = i < names || (request >= 0 && i > request);
      return verbatim ? line : labelled(line);
    })
    .join("\n");
}

/** The daemon writes these as the user's message when a press answers a question. */
const ANSWERS = [
  "Continue the old conversation",
  "Start a new one and delete the old one",
  "Start a new one and keep the old one archived",
  "Select a conversation",
  "Confirm deletion",
];
/**
 * What a message on the console says in the user's language. Whatever else the
 * user or an architect wrote stays as it is.
 * @param {{ role?: string, subject?: string, text?: string }} e
 */
export function told({ role, subject = "main", text = "" }) {
  if (role === "Console") return spoken(text);
  const pressed =
    role === "You" && subject === "main" && ANSWERS.includes(text);
  return pressed ? tr(text) : text;
}

/** One answer to the question `text`. @param {string} text @param {string} choice */
export function choice(text, choice) {
  const asked = question(text);
  if (asked === MEANT) return tr(choice);
  // The title comes first and can say anything.
  const at = asked === WHICH ? choice.lastIndexOf(LAST) : -1;
  const [, day, id] =
    /^(\S+)( · .*)$/s.exec(choice.slice(at + LAST.length)) ?? [];
  return at < 0 || !day
    ? choice
    : choice.slice(0, at) + " · " + tr("last activity") + " " + seen(day) + id;
}
