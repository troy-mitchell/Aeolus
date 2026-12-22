// Decide when a reply counts as read. A client measures which part of each
// pending message is on screen and supplies its own monotonic clock.
export const PAUSE = 300;
// Fractional layout can leave part of a pixel uncovered at an edge.
const SLACK = 1;

// Match the exact reply address and text. A failure report needs an
// explicit visit and a decision always needs its own response.
export function readable(state, e, notice, visited = false) {
  if (
    !e?.run ||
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
  if (notice.kind === "unread" && notice.subject === "main")
    return (
      e.subject === "main" &&
      notice.source === e.run &&
      state.exchanges.some(
        (x) =>
          x.id === e.run &&
          x.kind === "direct" &&
          x.status === "done" &&
          x.answer === e.text,
      )
    );
  return (
    (notice.source === e.run || notice.source === e.id) &&
    (e.subject === notice.subject || (e.mirror && e.link === notice.subject))
  );
}

// Track one open conversation. A row counts once it stays on screen for the
// pause, so an animated jump covers nothing on its way. Coverage grows from
// the heading without gaps and the view of the end must then hold still.
export function receipts() {
  const progress = new Map(),
    sent = new Set(),
    lost = new Set();
  let shown = new Set(),
    visited;
  function observe(exposures, visible, now) {
    shown = new Set(visible ? exposures.map((e) => e.id) : []);
    // Never repeat a failed write under a reader who has not moved.
    for (const id of lost)
      if (!shown.has(id)) {
        lost.delete(id);
        sent.delete(id);
      }
    // An interruption restarts the pause. Rows seen before it stay seen.
    if (!visible) {
      for (const p of progress.values()) p.views = [];
      return { read: [] };
    }
    for (const id of progress.keys()) if (!shown.has(id)) progress.delete(id);
    const read = [],
      due = now - PAUSE;
    let wait;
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
        views.push({ first, end, at: now });
      // Keep the views since the pause began and the one it began with.
      while (views[1]?.at <= due) views.shift();
      const left = views.at(-1).at - due;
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
    // Return the IDs to acknowledge once and, while the view has yet to
    // settle, the milliseconds until it needs another check.
    observe,
    targets: (state, entry) =>
      state.inbox
        .filter((i) => readable(state, entry(i.id), i, i.id === visited))
        .map((i) => i.id),
    // Opening an inbox item acknowledges it after one pause on screen.
    visit(id) {
      visited = id;
      if (lost.delete(id)) sent.delete(id);
    },
    failed(id) {
      if (shown.has(id)) lost.add(id);
      else sent.delete(id);
    },
    leave() {
      observe([], false);
      progress.clear();
      visited = undefined;
    },
  };
}
