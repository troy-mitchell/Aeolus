// Decide when a reply counts as read. A client measures which part of each
// pending message is on screen and supplies its own monotonic clock.
import { postedReply, replyPreview } from "./model.js";

export const PAUSE = 300;
// A write that got no answer goes again after 1, 2 and 4 seconds on screen.
export const RETRIES = 3;
const BACKOFF = 1000;
// Fractional layout can leave part of a pixel uncovered at an edge.
const SLACK = 1;

/**
 * @typedef {import("./snapshot.js").State} State
 * @typedef {import("./snapshot.js").Entry} Entry
 * @typedef {import("./snapshot.js").Notice} Notice
 *
 * One row of an open conversation as messages() in model.js returns it. A
 * row without a message, such as a progress card, has no text.
 * @typedef {Partial<Entry> & { folded?: boolean, mirror?: boolean, link?: string, preview?: boolean }} Message
 *
 * The part of a message on screen, in the client's length unit from the top
 * of its heading.
 * @typedef {{ id: string, first: number, end: number, total: number }} Exposure
 *
 * @typedef {{ first: number, end: number, at: number }} View
 * @typedef {{ total: number, seen: number, views: View[] }} Progress
 */

/**
 * Match the exact reply address and text. A failure report needs an
 * explicit visit and a decision always needs its own response. A console
 * reply counts for every kind of exchange that leaves a plain unread notice.
 * @param {Pick<State, "exchanges">} state
 * @param {Message | null | undefined} e
 * @param {Notice | null | undefined} notice
 * @param {boolean} [visited]
 * @returns {boolean | undefined}
 */
export function readable(state, e, notice, visited = false) {
  if (
    !e ||
    e.preview ||
    e.folded ||
    e.pendingAnswer ||
    typeof e.text !== "string" ||
    !notice ||
    notice.needs ||
    notice.requiresResolution ||
    notice.muted ||
    !(notice.kind === "unread" || (visited && notice.kind === "review")) ||
    !notice.id ||
    notice.id !== e.id
  )
    return false;
  // A console report that belongs to no turn, such as a failed cleanup, has
  // only its own address.
  if (!e.run)
    return (
      visited &&
      notice.kind === "review" &&
      notice.subject === "main" &&
      e.subject === "main"
    );
  if (notice.kind === "unread" && notice.subject === "main")
    return (
      e.subject === "main" &&
      notice.source === e.run &&
      state.exchanges.some(
        (x) =>
          x.id === e.run &&
          (x.kind === "direct" ||
            x.kind === "managed" ||
            x.kind === "clarify") &&
          x.status === "done" &&
          x.answer === e.text,
      )
    );
  return (
    (notice.source === e.run || notice.source === e.id) &&
    (e.subject === notice.subject || (e.mirror && e.link === notice.subject))
  );
}

/**
 * Whether nothing is left to read at an address, for example because another
 * client was faster.
 * @param {Pick<State, "inbox" | "runs">} state
 * @param {string} id
 */
export function settled(state, id) {
  if (state.inbox.some((i) => i.id === id)) return false;
  // Neither a reminder nor a reply of a running turn is in the inbox.
  return !state.runs.some((run) => {
    const preview = replyPreview(run);
    const posted = postedReply(run);
    return (
      run.quietReview?.id === id ||
      (preview?.readId === id && !preview.read) ||
      (posted?.id === id && !posted.read)
    );
  });
}

// Track one open conversation. A row counts once it stays on screen for the
// pause, so an animated jump covers nothing on its way. Coverage grows from
// the heading without gaps and the view of the end must then hold still.
export function receipts() {
  /** @type {Map<string, Progress>} */
  const progress = new Map();
  /** @type {Set<string>} */
  const sent = new Set();
  /** @type {Set<string>} */
  const lost = new Set();
  // Failed writes of rows still on screen, and when each may go again.
  /** @type {Map<string, { tries: number, waiting: boolean, at?: number }>} */
  const retries = new Map();
  /** @type {Set<string>} */
  let shown = new Set();
  /** @type {string | undefined} */
  let visited;
  /**
   * Return the IDs to acknowledge once and, while the view has yet to
   * settle, the milliseconds until it needs another check.
   * @param {Exposure[]} exposures
   * @param {boolean} visible
   * @param {number} [now] Milliseconds. Required while visible
   * @returns {{ read: string[], wait?: number }}
   */
  function observe(exposures, visible, now) {
    shown = new Set(visible ? exposures.map((e) => e.id) : []);
    // Never repeat a failed write under a reader who has not moved.
    for (const id of lost)
      if (!shown.has(id)) {
        lost.delete(id);
        sent.delete(id);
      }
    for (const id of retries.keys())
      if (!shown.has(id)) {
        retries.delete(id);
        sent.delete(id);
      }
    // An interruption restarts the pause. Rows seen before it stay seen.
    if (!visible) {
      for (const p of progress.values()) p.views = [];
      return { read: [] };
    }
    for (const id of progress.keys()) if (!shown.has(id)) progress.delete(id);
    /** @type {string[]} */
    const read = [];
    const at = /** @type {number} */ (now),
      due = at - PAUSE;
    /** @type {number | undefined} */
    let wait;
    for (const [id, r] of retries) {
      if (!r.waiting) continue;
      r.at ??= at + BACKOFF * 2 ** (r.tries - 1);
      if (r.at > at) wait = Math.min(wait ?? r.at - at, r.at - at);
      else {
        r.waiting = false;
        sent.delete(id);
      }
    }
    for (const { id, first, end, total } of exposures) {
      if (sent.has(id)) continue;
      let p = progress.get(id);
      if (!p || Math.abs(p.total - total) >= SLACK) {
        p = { total, seen: 0, views: [] };
        progress.set(id, p);
      }
      const { views } = p,
        last = views.at(-1);
      if (
        !last ||
        Math.abs(last.first - first) >= SLACK ||
        Math.abs(last.end - end) >= SLACK
      )
        views.push({ first, end, at });
      // Keep the views since the pause began and the one it began with.
      while (views[1]?.at <= due) views.shift();
      const left = /** @type {View} */ (views.at(-1)).at - due;
      if (left > 0) wait = Math.min(wait ?? left, left);
      if (views[0].at > due) continue;
      if (Math.max(...views.map((v) => v.first)) <= p.seen + SLACK)
        p.seen = Math.max(p.seen, Math.min(...views.map((v) => v.end)));
      if (
        id === visited ||
        (left <= 0 && Math.min(p.seen, end) >= total - SLACK)
      ) {
        sent.add(id);
        read.push(id);
      }
    }
    return { read, wait };
  }
  return {
    observe,
    /**
     * @param {Pick<State, "inbox" | "exchanges"> & Partial<Pick<State, "runs">>} state
     * @param {(id: string) => Message | undefined} entry
     */
    targets(state, entry) {
      const ids = state.inbox
        .filter((i) => readable(state, entry(i.id), i, i.id === visited))
        .map((i) => i.id);
      // A snapshot can overtake the painted rows. A stale preview must
      // never count as a new reply, a folded excerpt or a decision.
      for (const run of state.runs ?? []) {
        // A background return has an entry but no notice. It can still turn
        // out to be the final report, which then counts as read.
        const posted = postedReply(run);
        const own = posted && !posted.read ? entry(posted.id) : undefined;
        if (
          posted &&
          own &&
          !own.folded &&
          !own.pendingAnswer &&
          own.id === posted.id &&
          own.run === run.id &&
          own.subject === run.subject &&
          typeof own.text === "string" &&
          !state.inbox.some((i) => i.id === posted.id)
        )
          ids.push(posted.id);
        const p = replyPreview(run);
        if (!p?.readId || p.read || p.truncated !== false) continue;
        const e = entry(p.readId);
        if (
          e?.preview &&
          !e.folded &&
          !e.pendingAnswer &&
          e.id === p.readId &&
          e.run === run.id &&
          e.subject === run.subject &&
          e.text === p.text &&
          !state.inbox.some((i) => i.id === p.readId)
        )
          ids.push(p.readId);
      }
      return ids;
    },
    /**
     * Opening an inbox item acknowledges it after one pause on screen.
     * @param {string} [id] Without one, no item is open
     */
    visit(id) {
      visited = id;
      if (id !== undefined && lost.delete(id)) {
        retries.delete(id);
        sent.delete(id);
      }
    },
    /**
     * A write without an answer goes again after a while on screen, a few
     * times at most. After a refusal or the last try it waits for another
     * display or visit.
     * @param {string} id
     * @param {boolean} [refused]
     */
    failed(id, refused = false) {
      if (!shown.has(id)) return void sent.delete(id);
      const r = retries.get(id) ?? { tries: 0, waiting: false };
      r.tries++;
      r.at = undefined;
      r.waiting = !refused && r.tries <= RETRIES;
      retries.set(id, r);
      if (!r.waiting) lost.add(id);
    },
    leave() {
      observe([], false);
      progress.clear();
      retries.clear();
      visited = undefined;
    },
  };
}
