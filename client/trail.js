// The places a user goes through, and the way back.
import { known } from "./model.js";

/**
 * A page, or a conversation on the page "chat". `subject` is "main" for the
 * console and stays the last conversation on any other page. `usage` asks for
 * the usage above it, which only an old address does.
 * @typedef {{ page: "chat" | "inbox" | "settings", subject: string, usage?: boolean }} Place
 */

/** Where everyone starts. */
export const home = Object.freeze({
  page: /** @type {const} */ ("chat"),
  subject: "main",
});

/** @param {Place} a @param {Place} b */
export const same = (a, b) =>
  a.page === b.page && (a.page !== "chat" || a.subject === b.subject);

/**
 * Whether a conversation opens above the present place instead of taking it.
 * From the console and the pages reached from it every project floats, so
 * that nobody leaves it to look at one. Inside a project a press changes the
 * project, and the console itself never floats.
 * @param {Pick<Place, "subject">} now @param {string} subject
 */
export const floats = (now, subject) =>
  now.subject === home.subject && subject !== home.subject;

/** Whether a place exists. @param {import("./snapshot.js").State} state @param {Place} place */
export const exists = (state, { page, subject }) =>
  page !== "chat" || known(state, subject);

/** The end of an address, which is empty for the console. @param {Place} place */
export function address({ page, subject }) {
  if (page !== "chat") return "#" + page;
  return subject === "main" ? "" : "#project/" + encodeURIComponent(subject);
}

/**
 * The place that the end of an address names. Anything else is the console.
 * The usage was a page with an address of its own before it became a sheet.
 * @param {string} hash
 * @returns {Place}
 */
export function place(hash) {
  if (hash === "#usage") return { ...home, usage: true };
  const [, page, id] = /^#(\w+)(?:\/([\w%.~-]+))?$/.exec(hash) ?? [];
  if (!id && (page === "inbox" || page === "settings"))
    return { page, subject: home.subject };
  if (page === "project" && id)
    try {
      return { page: "chat", subject: decodeURIComponent(id) };
    } catch {}
  return home;
}

/**
 * The places to return to after leaving `now` for `next`, the latest last.
 * Each one appears once, so the way back is short and always ends. The
 * console is its root: choosing it leaves nothing to return to. Only a `link`
 * to one of its messages leads back.
 * @param {Place[]} past
 * @param {Place} now
 * @param {Place} next
 * @param {boolean} [link]
 * @returns {Place[]}
 */
export const passed = (past, now, next, link) =>
  !link && same(next, home)
    ? []
    : [...past.filter((p) => !same(p, now) && !same(p, next)), now];

/**
 * How the session goes back.
 * @typedef {object} Trail
 * @property {() => Place | undefined} start The first place after signing in. Undefined for the console.
 * @property {(now: Place, next: Place, link: boolean) => void} enter `next` takes the place of `now`. A `link` led there, not a choice.
 * @property {() => boolean} back Show the place before the present one. False without one.
 * @property {(now: Place) => boolean} returns Whether the system back action has to call back() instead of leaving.
 * @property {() => void} clear Forget the way. The console is shown now.
 * @property {(exists: (place: Place) => boolean) => void} prune Forget the places that are gone.
 */

/**
 * The way of a client that keeps it itself, without a browser's history.
 * @param {(place: Place) => boolean} show Draw an earlier place. False if it is gone.
 * @returns {Trail}
 */
export function trail(show) {
  /** @type {Place[]} */
  let past = [];
  function clear() {
    past = [];
  }
  return {
    start() {
      clear();
      return undefined;
    },
    enter(now, next, link) {
      const { page, subject } = now;
      past = passed(past, { page, subject }, next, link);
    },
    back() {
      for (let last; (last = past.pop());) if (show(last)) return true;
      return false;
    },
    // From anywhere else the console comes before the end of the app.
    returns: (now) => !!past.length || !same(now, home),
    clear,
    prune(exists) {
      past = past.filter(exists);
    },
  };
}
