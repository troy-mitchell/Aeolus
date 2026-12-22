import { el, row, small, tr, btn } from "./render.js";
import { live, subagents as children } from "../client/progress.js";
import { activityHistory, sameAttempt } from "../client/activity.js";
import { head, status } from "../client/run.js";

// The run each mounted node was drawn for.
const shown = new WeakMap();
function current(node, runs) {
  const latest = runs.get(shown.get(node).id);
  return sameAttempt(latest, shown.get(node)) ? latest : undefined;
}
const byId = (state) => new Map(state.runs.map((r) => [r.id, r]));

// The page repeats `elapsed()` for these clocks once a second.
export function clock({ text, ms, since }) {
  const node = small(text);
  if (since) {
    node.dataset.since = String(since);
    if (ms) node.dataset.elapsed = String(ms);
  }
  return node;
}
export const line = (l) =>
  l.label === undefined ? small(l.text) : row(l.label, clock(l));

export function subagents(run, view) {
  if (run.parent || (!run.activity?.subagents && run.status !== "running"))
    return;
  const list = el("section", "subagents");
  list.dataset.nativeRun = run.id;
  shown.set(list, run);
  renderChildren(list, view);
  return list;
}

function renderChildren(list, view) {
  delete list.dataset.captionUntil;
  list.replaceChildren();
  list.hidden = !view;
  if (!view) return;
  if (view.until) list.dataset.captionUntil = String(view.until);
  if (view.total)
    list.append(
      row(el("b", "", view.total), view.running && small(view.running)),
    );
  for (const child of view.rows) {
    const node = el(
      "div",
      "native-child",
      el("b", "", child.label),
      el("span", child.tone, child.text),
      small(child.detail),
      small(child.tokens),
    );
    node.title = child.accessible;
    node.setAttribute("aria-label", child.accessible);
    list.append(node);
  }
  if (view.previous) {
    const { label, rows } = view.previous;
    const history = el("section", "native-previous", el("b", "", label));
    for (const { text } of rows) {
      const node = el("div", "", text);
      node.title = text;
      history.append(node);
    }
    list.append(history);
  }
  if (view.more) list.append(small(view.more));
}

export function activityHead(view, details) {
  const node = btn("", details, "pulse", "activity");
  node.dataset.task = view.agent;
  paintHead(node, view);
  return node;
}

function paintHead(node, view) {
  node.title = view.label;
  node.setAttribute("aria-label", view.label);
  node.replaceChildren(node.firstElementChild, view.label);
  if (view.clock) node.append(clock(view.clock));
}

function renderLive(box, lines) {
  box.replaceChildren(
    ...lines.map((l) => {
      if (l.key === "update") return el("div", "public-update", l.text);
      const node = line(l);
      if (l.key === "retry") node.classList.add("native-retry");
      return node;
    }),
  );
  box.hidden = !lines.length;
}

export function liveInfo(run, lines, brief = false) {
  const box = el("div", "attempt-live");
  box.dataset.liveRun = run.id;
  box.dataset.brief = brief ? "yes" : "no";
  shown.set(box, run);
  renderLive(box, lines);
  return box;
}

// Expiration is local and must not request a refresh or move focus.
export function expireCaptions(state, now = Date.now()) {
  for (const list of document.querySelectorAll("[data-caption-until]"))
    if (Number(list.dataset.captionUntil) <= now)
      renderChildren(list, children(current(list, byId(state)), now));
}

const dialogs = new WeakMap();
export function refreshLive(state) {
  const opened = document.querySelectorAll("dialog[open]");
  if (!opened.length) return;
  const runs = byId(state);
  for (const d of opened) {
    for (const box of d.querySelectorAll("[data-live-run]")) {
      const run = current(box, runs);
      renderLive(box, live(run, box.dataset.brief === "yes"));
      const find = (selector) =>
        box.parentElement.querySelector(":scope > " + selector);
      const list = find("[data-native-run]");
      if (list) renderChildren(list, children(run));
      const heading = find("h2 .attempt-status");
      if (heading) heading.textContent = status(run);
      const node = find("button.activity");
      if (node) paintHead(node, head(run, node.dataset.task));
    }
    dialogs.get(d)?.(runs);
  }
}

function event({ time, date, text, state }) {
  const at = small(time);
  if (date) at.title = date;
  const node = row(at, el("span", "", text));
  if (state === undefined) node.classList.add("public-event");
  else node.append(small(state));
  return node;
}

export function followActivity(d, run, { api, current }) {
  const history = activityHistory(run);
  const counts = el("small", "tool-counts"),
    countRow = row(tr("Tool calls"), counts),
    events = el("div", "attempt-history");
  let painted;
  d.append(countRow, events);
  function paint() {
    const view = history.view();
    if (view.notice) {
      dialogs.delete(d);
      d.replaceChildren(d.firstElementChild, small(view.notice));
      return;
    }
    countRow.hidden = !view.tools;
    if (view.tools) counts.textContent = view.tools.text;
    // Keep a selection in the history while only the counters change.
    if (painted === view.events) return;
    painted = view.events;
    events.replaceChildren(
      ...(view.note ? [small(view.note)] : []),
      ...painted.map(event),
    );
  }
  const latest = () => current()?.runs.find((r) => r.id === run.id);
  async function read() {
    const path = d.open && history.begin();
    if (!path) return;
    let data;
    try {
      data = await api(path);
    } catch {}
    history.settle(data, latest());
    if (d.open) paint();
    void read();
  }
  function refresh(next) {
    history.observe(next);
    paint();
    void read();
  }
  dialogs.set(d, (runs) => refresh(runs.get(run.id)));
  refresh(latest());
}
