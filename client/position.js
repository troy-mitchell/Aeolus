// Where a reader left each conversation, what is new since then and where the
// conversation opens again.
import { messages } from "./model.js";

/**
 * @typedef {import("./snapshot.js").State} State
 * @typedef {import("./model.js").Row} Row
 *
 * A place in a conversation. `offset` is how far the beginning of the message
 * is below the upper edge of the list, in the client's length unit. It is
 * negative for a message that begins above the edge, and `part` is then the
 * fraction of the message above it, from 0 to 1. A fraction still names the
 * same line after the text got another width or font.
 * @typedef {{ id: string, offset: number, part: number }} Spot
 *
 * `last` is the newest message that the reader has seen, and `end` whether the
 * list was at its end. `at` is the client's time.
 * @typedef {Spot & { last: string, end: boolean, at: number }} Position
 *
 * What a reader has seen during a visit: everything up to the message `last`
 * by time, and `seen` of what is newer. `line` is the first new message when
 * the conversation was opened.
 * @typedef {{ last?: string, seen: { has(id: string): boolean }, line?: string }} Reader
 *
 * @typedef {object} Opening
 * @property {Spot} [at] The end without one. Its `id` can be LINE.
 * @property {string} [last] What the reader has seen before. See Reader.
 * @property {string} [line] The message below the line for what is new.
 * @property {string} [first] The first new message that the user did not write.
 */

/** The key of the line above what is new since the last visit. */
export const LINE = "news";

/** One value holds the positions of all conversations of a daemon. */
export const placesKey = "aeolus.places";
const PLACES = 100;
// Several times what so many positions need. No client wrote a longer text.
const LONGEST = 200_000;
const NAME = 400;

/**
 * Whether a message stays, so that a position can name it. The preview of a
 * reply, the note that a request was passed on, what the console is doing with
 * one and a message that is on its way make room for something else.
 * @param {Row} e
 */
export const lasting = (e) =>
  !!e.id &&
  !e.progress &&
  !e.work &&
  !e.previous &&
  !e.preview &&
  !e.passed &&
  !e.sending &&
  !e.id.startsWith("answer:");

/** Whether the user wrote a message to this conversation. @param {Row} e */
export const own = (e) => e.role === "You" && !e.architect && !e.mirror;

/** @typedef {{ e: Row, i: number }} Placed */

/** @param {Row[]} rows @returns {Placed[]} */
const placed = (rows) => rows.flatMap((e, i) => (lasting(e) ? { e, i } : []));

// The console adds a reply to the turn it belongs to, above newer turns. So
// compare the daemon's times first and the order only without a difference.
/** @param {Placed} a @param {Placed} b */
const later = (a, b) =>
  a.e.at && b.e.at && a.e.at !== b.e.at ? a.e.at > b.e.at : a.i > b.i;

/**
 * The messages after `last` in display order. All of them if there was no
 * message before, and none if `last` is gone.
 * @param {Placed[]} all
 * @param {string} [last]
 */
function after(all, last) {
  if (last === undefined) return all;
  const seen = all.find(({ e }) => e.id === last);
  return seen ? all.filter((one) => later(one, seen)) : [];
}

/** @param {Placed[]} all @returns {Placed | undefined} */
const newest = (all) =>
  all.reduce((last, one) => (later(last, one) ? last : one), all[0]);
/** @param {Placed[]} all @returns {Placed | undefined} */
const oldest = (all) =>
  all.reduce((first, one) => (later(first, one) ? one : first), all[0]);

/**
 * What the reader has not seen yet, in display order, and the message that a
 * position names as the last one.
 * @param {Row[]} rows From messages() in model.js
 * @param {Reader} reader
 * @returns {{ news: Set<string>, last?: string }}
 */
export function unseen(rows, { last, seen }) {
  const all = placed(rows);
  const news = after(all, last).filter(
    ({ e }) => !own(e) && !seen.has(/** @type {string} */ (e.id)),
  );
  // Whatever is newer than something unseen is news again at the next visit.
  const first = oldest(news);
  const before = first ? all.filter((one) => later(first, one)) : all;
  return {
    news: new Set(news.map(({ e }) => /** @type {string} */ (e.id))),
    last: newest(before)?.e.id ?? (first ? last : undefined),
  };
}

/**
 * Where a conversation opens that nobody asked for a message of.
 * @param {State} state
 * @param {string} subject "main" for the console
 * @param {Position} [left] Where the reader left it
 * @returns {Opening}
 */
export function opening(state, subject, left) {
  const all = placed(messages(state, subject));
  const has = (/** @type {string} */ id) => all.some(({ e }) => e.id === id);
  const spot = left &&
    has(left.id) && { id: left.id, offset: left.offset, part: left.part };
  if (left && has(left.last)) {
    const { last } = left;
    const fresh = after(all, last);
    const first = fresh.find(({ e }) => !own(e))?.e.id;
    // What the user wrote elsewhere is no news, but belongs to its reply.
    const line = first && fresh[0].e.id;
    const at = left.end ? line && top(LINE) : spot || top(last);
    return { at: at || undefined, last, line, first };
  }
  const last = newest(all)?.e.id;
  // Nobody can tell any more what is new.
  if (spot && !left.end) return { at: spot, last };
  const unread = new Set(
    state.inbox
      .filter(
        (i) =>
          i.kind === "unread" &&
          !i.needs &&
          !i.muted &&
          (subject === "main" || i.subject === subject),
      )
      .map((i) => i.id),
  );
  const first = all.find(({ e }) => unread.has(e.id ?? ""))?.e.id;
  return { at: first ? top(first) : undefined, last };
}

/** With its beginning at the upper edge. @param {string} id @returns {Spot} */
const top = (id) => ({ id, offset: 0, part: 0 });

/** @param {unknown} value */
const name = (value) =>
  typeof value === "string" && value.length > 0 && value.length <= NAME;
/** @param {unknown} value @param {number} low @param {number} high */
const between = (value, low, high) =>
  typeof value === "number" && value >= low && value <= high;

/** @param {any} value @returns {value is Position} */
const valid = (value) =>
  !!value &&
  name(value.id) &&
  name(value.last) &&
  between(value.offset, -1e7, 1e7) &&
  between(value.part, 0, 1) &&
  typeof value.end === "boolean" &&
  between(value.at, 0, Number.MAX_SAFE_INTEGER);

/** @param {string | null | undefined} text @returns {Map<string, Position>} */
function decode(text) {
  if (!text || text.length > LONGEST) return new Map();
  let value;
  try {
    value = JSON.parse(text);
  } catch {}
  if (!value || typeof value !== "object" || Array.isArray(value))
    return new Map();
  return new Map(
    Object.entries(value).filter(
      ([subject, one]) => name(subject) && valid(one),
    ),
  );
}
/** @param {[string, Position][]} all */
const encode = (all) => JSON.stringify(Object.fromEntries(all));

/**
 * The stored positions without those of some conversations.
 * @param {string} text
 * @param {{ has(id: string): boolean }} gone
 */
export function without(text, gone) {
  const all = [...decode(text)];
  const kept = all.filter(([id]) => !gone.has(id));
  return kept.length < all.length ? encode(kept) : text;
}

/**
 * The positions of one daemon. A client can do without them, so a store that
 * fails is no error, and neither is a value that someone else wrote. The store
 * itself drops those of deleted conversations, see stored.js.
 * @param {{ get(key: string): string | null, set(key: string, value: string): void }} store
 * @param {() => number} now
 */
export function positions(store, now) {
  function read() {
    try {
      return decode(store.get(placesKey));
    } catch {
      return new Map();
    }
  }
  return {
    /** @param {string} subject @returns {Position | undefined} */
    get: (subject) => read().get(subject),
    /**
     * Keep the newest positions. A detached conversation has no row in the
     * snapshot but can return.
     * @param {string} subject
     * @param {Omit<Position, "at">} position
     */
    set(subject, position) {
      const all = read().set(subject, { ...position, at: now() });
      const kept = [...all]
        .sort(([, a], [, b]) => b.at - a.at)
        .slice(0, PLACES);
      try {
        store.set(placesKey, encode(kept));
      } catch {}
    },
  };
}
