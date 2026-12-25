// The keys of a browser: what each one is called, when a press counts, and
// where it leads in a conversation. The sheet that lists them, the tips beside
// a resting mouse and the guide say what stands here.
import { outcome } from "./card.js";
import { tr } from "./text.js";

/**
 * @typedef {import("./snapshot.js").State} State
 * @typedef {import("./transcript.js").Item} Item
 * @typedef {import("./transcript.js").Message} Message
 * @typedef {import("./transcript.js").Folded} Folded
 * @typedef {import("./transcript.js").Place} Place
 * @typedef {import("./card.js").Target} Target
 */

// The letters are those of the terminal. A key with "Ctrl+" also counts in a
// field and cannot be switched off.
const keys = /** @type {const} */ ({
  next: "j",
  previous: "k",
  fold: "z",
  open: "Enter",
  write: "i",
  inbox: "n",
  usage: "u",
  projects: "e",
  search: "Ctrl+K",
  keys: "?",
  leave: "Escape",
  queue: "Ctrl+E",
  interrupt: "Ctrl+X",
  answer: "Ctrl+Enter",
});
/** @typedef {keyof typeof keys} Name What a key does. */
const names = /** @type {Name[]} */ (Object.keys(keys));

/** @param {Name} name */
const alone = (name) => !keys[name].startsWith("Ctrl+");

/**
 * The key of an action. Nothing if it is one that was switched off.
 * @param {Name} name @param {boolean} single Whether keys work without Ctrl.
 */
export const shortcut = (name, single) =>
  single || !alone(name) ? keys[name] : undefined;

/**
 * All keys that work, in groups and in display order.
 * @param {boolean} single
 */
export function shortcuts(single) {
  /** @type {{ key: string, title: string, rows: [Name, string][] }[]} */
  const groups = [
    {
      key: "read",
      title: tr("In a conversation"),
      rows: [
        ["next", tr("Next message or project")],
        ["previous", tr("Previous message or project")],
        ["fold", tr("Fold or unfold the turn")],
        ["open", tr("Open the marked message or card")],
        ["write", tr("Write a message")],
      ],
    },
    {
      key: "go",
      title: tr("Everywhere"),
      rows: [
        ["inbox", tr("Inbox")],
        ["usage", tr("Usage")],
        ["projects", tr("List of projects")],
        ["search", tr("Search")],
        ["keys", tr("Keyboard shortcuts")],
      ],
    },
    {
      key: "write",
      title: tr("While you write"),
      rows: [
        ["leave", tr("Back to the messages")],
        ["queue", tr("Queue the message")],
        ["interrupt", tr("Interrupt with the message, or stop the task")],
        ["answer", tr("Send the answer to a question")],
      ],
    },
  ];
  return groups
    .map(({ rows, ...group }) => ({
      ...group,
      rows: rows.flatMap(([name, label]) => {
        const key = shortcut(name, single);
        return key ? { name, key, label } : [];
      }),
    }))
    .filter((group) => group.rows.length);
}

/**
 * What a press asks for. The letter counts that the keyboard layout produces,
 * not the place of the key. So a layout without Latin letters has none of
 * them. An input method keeps every key while it composes.
 * @param {object} press A keydown event of a browser
 * @param {string} press.key
 * @param {boolean} [press.ctrlKey]
 * @param {boolean} [press.metaKey]
 * @param {boolean} [press.altKey]
 * @param {boolean} [press.shiftKey]
 * @param {boolean} [press.isComposing]
 * @param {number} [press.keyCode]
 * @param {{ typing: boolean, single: boolean, listed?: boolean }} now Whether a
 *   field has the focus, whether keys work without Ctrl, and whether a row of
 *   the list that is asked has the focus. The arrow keys move there, too.
 * @returns {Name | undefined}
 */
export function asked(press, { typing, single, listed }) {
  const { ctrlKey, metaKey, altKey, shiftKey } = press;
  // Safari ends the composition before it reports the key that did so. That
  // one still has the code of an input method.
  if (press.isComposing || press.keyCode === 229) return;
  // Caps Lock changes the letter and is no modifier.
  const key = press.key.length === 1 ? press.key.toLowerCase() : press.key;
  if (ctrlKey || metaKey) {
    if (key === "k") return "search";
    if (!typing || shiftKey || altKey) return;
    if (key === "Enter") return "answer";
    // Command+X cuts and Command+E belongs to the browser.
    if (!ctrlKey) return;
    return key === "e" ? "queue" : key === "x" ? "interrupt" : undefined;
  }
  if (listed && !altKey && !shiftKey) {
    if (key === "ArrowDown") return "next";
    if (key === "ArrowUp") return "previous";
  }
  // No layout writes a question mark in the same way.
  if (!single || altKey || (shiftKey && key !== "?")) return;
  if (key === "Escape") return typing || listed ? "leave" : undefined;
  if (typing) return;
  return names.find((name) => keys[name] === key);
}

/**
 * Where the keys stop: at a message, at the card of a turn that goes on, and
 * once at a folded turn, which has a second line. A line that only says what
 * became of the turn above it is none, and neither is what the console is
 * doing or the line above new messages. `at` is the index of the row.
 * @typedef {{ key: string, at: number, lines: 1 | 2 }} Stop
 */
/** @param {Item[]} rows @returns {Stop[]} */
export function stops(rows) {
  /** @type {Stop[]} */
  const all = [];
  rows.forEach((row, at) => {
    if (result(rows, at - 1) === row) {
      const last = all.at(-1);
      if (last) last.lines = 2;
    } else if (
      row.kind === "message" ||
      row.kind === "folded" ||
      (row.kind === "progress" && !row.outcome)
    )
      all.push({ key: row.key, at, lines: 1 });
  });
  return all;
}
/** The second line of the folded request at an index. @param {Item[]} rows @param {number} at */
function result(rows, at) {
  const [row, next] = [rows[at], rows[at + 1]];
  if (row?.kind === "message" && row.folded && next?.kind === "folded")
    return next.turn.key === row.entry.turn ? next : undefined;
}

/** The stop that a row belongs to. @param {Stop[]} all @param {number} at */
export const around = (all, at) =>
  all.find((stop) => stop.at <= at && at < stop.at + stop.lines);

/**
 * The next stop or the previous one. It counts from the row that has the
 * focus. Without one it counts from the upper edge of the screen: from the row
 * there, whose beginning is `offset` below the edge. A reader at the `end` has
 * passed the last message, also if it does not reach the edge.
 * @param {Stop[]} all
 * @param {{ at: number, offset?: number, end?: boolean }} from
 * @param {boolean} forward
 */
export function beside(all, { at, offset, end }, forward) {
  if (offset === undefined)
    return forward
      ? all.find((stop) => stop.at > at)
      : all.findLast((stop) => stop.at + stop.lines <= at);
  // Heights are no whole points.
  const above = offset < -1;
  if (forward) return all.find((stop) => stop.at > at - (above ? 0 : 1));
  if (end) return all.at(-1);
  return all.findLast((stop) => stop.at < at + (above ? 1 : 0));
}

/** @param {Item} row */
const turn = (row) =>
  row.kind === "message"
    ? row.entry.turn
    : row.kind === "folded"
      ? row.turn.key
      : row.kind === "news"
        ? undefined
        : row.within;
/**
 * The first row of the turn that a row belongs to, which folds and unfolds it.
 * Nothing outside of a turn, as in a project.
 * @param {Item[]} rows @param {number} at
 * @returns {Message | Folded | undefined}
 */
export function head(rows, at) {
  // The line above new messages belongs to what is below it.
  const row = rows[at]?.kind === "news" ? rows[at + 1] : rows[at];
  const key = row && turn(row);
  if (!key) return;
  const first = rows.find((row) => turn(row) === key);
  if (first?.kind === "message" || first?.kind === "folded") return first;
}

/**
 * What a screen reader says of a stop. The text of a message follows once it
 * is read on, so only a folded turn has its one line here.
 * @param {State} state @param {Item | undefined} row
 */
export function named(state, row) {
  if (row?.kind === "progress") return outcome(state, row.run).head.label;
  if (row?.kind === "folded") return row.label;
  if (row?.kind !== "message") return "";
  return [row.label, row.folded && row.excerpt].filter(Boolean).join(". ");
}

/**
 * What Enter opens on a stop, as a press does: the place of a message in its
 * project, or the turn of a card. A folded turn without a project unfolds.
 * Nothing for a message that is where it belongs.
 * @param {string} here The conversation that shows the rows
 * @param {Item[]} rows
 * @param {number} at
 * @returns {{ place?: Place, turn?: Target, unfold?: Message | Folded } | undefined}
 */
export function opens(here, rows, at) {
  const row = rows[at];
  if (row?.kind === "progress")
    return { turn: { run: row.run.id, attempt: row.run.attempt } };
  if (row?.kind === "folded" || (row?.kind === "message" && row.folded)) {
    const line = row.kind === "folded" ? row : result(rows, at);
    return line?.open ? { place: line.open } : { unfold: row };
  }
  if (row?.kind !== "message") return;
  const { link, source } = row.entry;
  if (link && link !== here) return { place: { id: link, entry: source } };
  if (row.outcome) return { turn: row.outcome.open };
}

/**
 * A row of the list of projects under the ID it is drawn with. A project has
 * several rows while something of it is in the inbox.
 * @typedef {{ id: string, project?: string }} Listed
 */
/**
 * The row beside another one. Nothing beyond the ends.
 * @param {Listed[]} rows @param {string | undefined} id
 * @param {boolean} forward
 */
export function neighbor(rows, id, forward) {
  const at = rows.findIndex((row) => row.id === id);
  return at < 0 ? undefined : rows[at + (forward ? 1 : -1)]?.id;
}
/**
 * Who gets the focus of a row that is gone, the best one first: another row of
 * the same project, then the rows after it and at last those before it.
 * @param {Listed[]} before @param {Listed[]} now @param {string} id
 */
export function heirs(before, now, id) {
  const at = before.findIndex((row) => row.id === id);
  if (at < 0) return [];
  const { project } = before[at];
  const left = new Set(now.map((row) => row.id));
  const near = [...before.slice(at + 1), ...before.slice(0, at).reverse()];
  return [
    ...now.filter((row) => project && row.project === project),
    ...near.filter((row) => left.has(row.id)),
  ].map((row) => row.id);
}
