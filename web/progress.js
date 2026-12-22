import { el, row, small, tr, date, number, btn } from "./render.js";
import {
  backgroundCommands,
  duration,
  inputClosed,
  quietReview,
} from "./model.js";

function plain(value, limit) {
  if (
    typeof value !== "string" ||
    value.length > 2 * limit ||
    Array.from(value).length > limit ||
    !value.trim() ||
    /[\p{Cc}\p{Cf}\p{Cs}<>{}\u2028\u2029]/u.test(value)
  )
    return;
  return value;
}

function milestone(item) {
  if (item?.kind === "child") {
    if (!Number.isInteger(item.slot) || item.slot < 1 || item.slot > 64) return;
    const state = new Map([
      ["running", "Started"],
      ["completed", "Completed"],
      ["failed", "Failed"],
      ["stopped", "Stopped"],
      ["unknown", "Unconfirmed"],
    ]).get(item.status);
    if (state) return tr("Subagent") + " #" + item.slot + " · " + tr(state);
    return;
  }
  if (item?.kind === "continued") return tr("Architect started another tool");
  const label = new Map([
    ["plan", "Plan"],
    ["progress", "Progress"],
    ["summary", "Reasoning summary"],
  ]).get(item?.kind);
  const text = plain(item?.text, 200);
  if (label && text) return tr(label) + " · " + text;
}

function caption(child, active, step, now) {
  const title = plain(child.title, 80);
  if (!active) return { text: [step, title].filter(Boolean).join(" · ") };
  for (const label of [child.summary, child.progress]) {
    const text = plain(label?.text, 120),
      at = label?.at;
    if (
      text &&
      Number.isSafeInteger(at) &&
      at > 0 &&
      at <= now + 5000 &&
      now - at < 120000
    )
      return { text, until: at + 120000 };
  }
  const action = child.step === "command" && plain(child.action, 120);
  const label = action || step;
  return {
    text: title
      ? child.step && label !== title
        ? title + " · " + label
        : title
      : label,
  };
}

export function clientRetry(run) {
  const at = run?.nativeQuotaRetryAt;
  if (
    Number.isSafeInteger(at) &&
    at > Date.now() &&
    at <= 8640000000000000 &&
    run.status === "running" &&
    run.attempt &&
    !run.parent &&
    !run.cancel &&
    run.ended == null
  )
    return at;
}

export function period(minutes) {
  if (!Number.isSafeInteger(minutes) || minutes <= 0) return "";
  return minutes % 1440 === 0
    ? minutes / 1440 + "d"
    : minutes % 60 === 0
      ? minutes / 60 + "h"
      : minutes + "m";
}

function retryLine(run) {
  const at = clientRetry(run);
  if (at)
    return el(
      "div",
      "row native-retry",
      tr("Client retry at"),
      small(
        [date(at, true), period(run.nativeQuotaWindowMinutes)]
          .filter(Boolean)
          .join(" · "),
      ),
    );
}

// A native helper belongs to the current architect attempt. It has no
// executor identity, independent usage charge or job controls.
export function subagents(run) {
  if (run.parent || (!run.activity?.subagents && run.status !== "running"))
    return;
  const list = el("section", "subagents");
  list.dataset.nativeRun = run.id;
  list.dataset.attempt = run.attempt ?? "";
  renderChildren(list, run);
  return list;
}

export function childGroups(run) {
  const group = run?.activity?.subagents;
  const items = !run?.parent && Array.isArray(group?.items) ? group.items : [];
  const children = [],
    previous = [];
  for (const item of items.slice(0, 64)) {
    if (!Number.isInteger(item?.slot) || item.slot < 1 || item.slot > 64)
      continue;
    if (
      item.previousSession === true &&
      item.status === "unknown" &&
      item.resumed !== true
    )
      previous.push(item);
    else children.push(item);
  }
  const truncated = group?.truncated || items.length > 64;
  return {
    children,
    previous,
    total:
      children.length > 0 &&
      tr("Subagents") +
        " " +
        number(children.length) +
        (truncated && !previous.length ? "+" : ""),
    running:
      children.length > 0 &&
      tr("Running") +
        " " +
        number(children.filter((r) => r.status === "running").length),
    earlier:
      previous.length > 0 &&
      tr("Previous session") +
        " · " +
        number(previous.length) +
        " " +
        tr("unfinished"),
    more: truncated && previous.length > 0,
  };
}

const steps = new Map([
  ["read", "Reading"],
  ["write", "Writing"],
  ["edit", "Editing"],
  ["search", "Searching"],
  ["command", "Running command"],
  ["tool", "Running tool"],
  ["reply", "Replying"],
  ["wait", "Waiting"],
]);
const childStates = new Map([
  ["completed", "Completed"],
  ["failed", "Failed"],
  ["stopped", "Stopped"],
]);
export function childCaption(child, active, now = Date.now()) {
  const step = active
    ? tr(steps.get(child.step) ?? "Running")
    : tr(childStates.get(child.status) ?? "Unconfirmed");
  return {
    ...caption(child, active, step, now),
    title: plain(child.title, 80),
    step,
  };
}

export function currentAction(run) {
  const a = run.activity;
  const from =
    (run.interruptTimeline?.attempt === run.attempt &&
      run.interruptTimeline?.segments?.at(-1)?.started) ||
    run.started ||
    0;
  const update = a?.latest?.at >= from && milestone(a.latest);
  return update || plain(a?.current?.label, 120) || plain(a?.current?.tool, 80);
}

function renderChildren(list, run, now = Date.now()) {
  const { children, previous, total, running, earlier, more } =
    childGroups(run);
  delete list.dataset.captionUntil;
  list.replaceChildren();
  list.hidden = !children.length && !previous.length;
  if (list.hidden) return;
  const live = run.status === "running" && run.ended == null;
  if (children.length)
    list.append(row(el("b", "", total), live && small(running)));
  const roles = new Map([
    ["explore", tr("Explore")],
    ["plan", tr("Plan")],
    ["review", tr("Review")],
    ["worker", tr("Worker")],
    ["general", tr("General")],
  ]);
  const count = (n) =>
    Number.isSafeInteger(n) && n >= 0 ? number(n) : undefined;
  for (const child of children) {
    const active = live && child.status === "running";
    const { text: phase, until } = childCaption(child, active, now);
    if (
      until &&
      (!list.dataset.captionUntil || until < Number(list.dataset.captionUntil))
    )
      list.dataset.captionUntil = String(until);
    const tokens = (count(child.tokens) ?? "—") + " " + tr("tokens");
    const tools = count(child.tools);
    const role = roles.get(child.role);
    const resumed = child.resumed === true;
    const meta = [
      resumed && tr("Resumed"),
      role,
      tools && tr("Tools") + " " + tools,
    ]
      .filter(Boolean)
      .join(" · ");
    const label = "#" + child.slot;
    const line = el(
      "div",
      "native-child",
      el("b", "", label),
      el(
        "span",
        active ? "current" : child.status === "failed" ? "error" : "",
        resumed ? "↻ " + phase : phase,
      ),
      small(meta),
      small(tokens),
    );
    line.title = [label, phase, meta, tokens].filter(Boolean).join(" · ");
    line.setAttribute("aria-label", line.title);
    list.append(line);
  }
  if (previous.length) {
    const history = el("section", "native-previous", el("b", "", earlier));
    for (const child of previous) {
      const title = plain(child.title, 80);
      const text =
        "#" +
        child.slot +
        " ○ " +
        tr("Not resumed") +
        (title ? " · " + title : "");
      const line = el("div", "", text);
      line.title = text;
      history.append(line);
    }
    list.append(history);
  }
  if (more) list.append(small(tr("More subagents not shown")));
}

function toolCounts(a) {
  return (
    tr("Completed") +
    " " +
    number(a.completed ?? 0) +
    " · " +
    tr("Failed") +
    " " +
    number(a.failed ?? 0)
  );
}

export function activityHead(run, task, status, details) {
  const head = btn("", details, "pulse", "activity");
  head.dataset.task = task;
  paintHead(head, run, status);
  return head;
}

function paintHead(head, run, status) {
  const label = head.dataset.task + " · " + status;
  head.title = label;
  head.setAttribute("aria-label", label);
  head.replaceChildren(head.firstElementChild, label);
  if (run?.started) {
    const clock = small(duration((run.ended || Date.now()) - run.started));
    if (!run.ended) clock.dataset.since = String(run.started);
    head.append(clock);
  }
}

function switchState(run) {
  const takeover = {
    finishing:
      tr("Finishing executor jobs") + " " + number(run.parallel?.running ?? 0),
    review: tr("Executor review"),
    pending: tr("Takeover pending"),
    resumed: tr("Architect resumed"),
  }[run.takeover];
  return takeover && small(tr("Delegation off") + " · " + takeover);
}

function renderLive(box, run) {
  box.replaceChildren();
  box.hidden = true;
  if (!run) return;
  const a = run.activity ?? {};
  const extra = switchState(run);
  const line = run.interruptTimeline;
  const start =
    (line?.attempt === run.attempt && line?.segments?.at(-1)?.started) ||
    run.started ||
    0;
  if (extra) box.append(extra);
  if (run.status === "running" && run.ended == null) {
    const retry = retryLine(run);
    if (retry) box.append(retry);
    const warning = quietReview(run);
    if (warning) box.append(small(tr("Quiet") + " · " + warning.text));
    if (inputClosed(run)) box.append(small(tr("Input closed")));
    const count = backgroundCommands(run);
    if (count)
      box.append(small(tr("Background commands") + " " + number(count)));
    const latest = !run.parent && a.latest?.at >= start && milestone(a.latest);
    if (latest) box.append(el("div", "public-update", latest));
    const { children, previous, total, running, earlier, more } =
      childGroups(run);
    if (box.dataset.brief === "yes") {
      if (children.length) box.append(small(total + " · " + running));
      if (previous.length) box.append(small(earlier));
      if (more) box.append(small(tr("More subagents not shown")));
    } else {
      if (a.current && (a.current.tool !== "subagent" || !children.length)) {
        box.append(row(a.current.tool, small(a.current.label)));
      } else if (!a.current && a.requestStartedAt && !retry) {
        const elapsed = small(
          duration(Math.max(0, Date.now() - a.requestStartedAt)),
        );
        elapsed.dataset.since = String(a.requestStartedAt);
        box.append(row(tr("Waiting for model"), elapsed));
      }
    }
  }
  if (
    box.dataset.brief !== "yes" &&
    a.lastProgressAt >= start &&
    a.lastProgressAt
  )
    box.append(row(tr("Last progress"), small(date(a.lastProgressAt, true))));
  box.hidden = !box.childElementCount;
}

export function liveInfo(run, brief = false) {
  const box = el("div", "attempt-live");
  box.dataset.liveRun = run.id;
  box.dataset.attempt = run.attempt ?? "";
  box.dataset.subject = run.subject ?? "";
  box.dataset.parent = run.parent ?? "";
  box.dataset.brief = brief ? "yes" : "no";
  renderLive(box, run);
  return box;
}

// Expiration is local and must not request a refresh or move focus.
export function expireCaptions(state, now = Date.now()) {
  for (const list of document.querySelectorAll("[data-caption-until]")) {
    if (Number(list.dataset.captionUntil) > now) continue;
    const run = state.runs.find((r) => r.id === list.dataset.nativeRun);
    renderChildren(
      list,
      (run?.attempt ?? "") === list.dataset.attempt ? run : undefined,
      now,
    );
  }
}

const dialogs = new WeakMap();
export function refreshLive(state, status) {
  const opened = document.querySelectorAll("dialog[open]");
  if (!opened.length) return;
  const runs = new Map(state.runs.map((r) => [r.id, r]));
  for (const d of opened) {
    for (const box of d.querySelectorAll("[data-live-run]")) {
      const latest = runs.get(box.dataset.liveRun);
      const run =
        latest &&
        (latest.attempt ?? "") === box.dataset.attempt &&
        (latest.subject ?? "") === box.dataset.subject &&
        (latest.parent ?? "") === box.dataset.parent
          ? latest
          : undefined;
      renderLive(box, run);
      const list = box.parentElement.querySelector(
        ":scope > [data-native-run]",
      );
      if (list) renderChildren(list, run);
      const heading = box.parentElement.querySelector(
        ":scope > h2 .attempt-status",
      );
      const label = run ? status(run) : tr("Unconfirmed");
      if (heading) heading.textContent = label;
      const head = box.parentElement.querySelector(":scope > button.activity");
      if (head) paintHead(head, run, label);
    }
    dialogs.get(d)?.(runs);
  }
}

// Local seconds distinguish events in one minute. The daemon sequence
// still defines ordering, even when wall clocks move backwards.
const eventTime = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
function timeOf(entry) {
  const ms = entry.at;
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms > 8640000000000000)
    return small("");
  const text = small(eventTime.format(ms));
  text.title = date(ms, true);
  return text;
}

function history(data, run) {
  const tail = data.tail.slice(-40);
  const closed = new Set(
    tail.flatMap((e) => (e?.startedSeq == null ? [] : [e.startedSeq])),
  );
  const entries = [];
  for (const e of tail) {
    if (
      !e ||
      (e.kind === "tool.started" &&
        (closed.has(e.seq) || run.status !== "running"))
    )
      continue;
    if (e.kind === "gap") continue;
    const name =
      e.tool === "subagent" ? tr("Subagent call") : e.label || e.tool || e.kind;
    const state =
      e.kind === "tool.started"
        ? tr("Started")
        : e.outcome === "failed"
          ? tr("Failed")
          : e.outcome === "succeeded"
            ? tr("Completed")
            : e.error || e.outcome;
    entries.push([e, row(timeOf(e), el("span", "", name), small(state))]);
  }
  if (!run.parent && Array.isArray(data.notes)) {
    for (const e of data.notes.slice(-40)) {
      const text = milestone(e);
      if (text && Number.isSafeInteger(e.seq))
        entries.push([
          e,
          el("div", "row public-event", timeOf(e), el("span", "", text)),
        ]);
    }
  }
  const lines = entries
    .sort(([a], [b]) => (a.seq ?? 0) - (b.seq ?? 0))
    .map(([, line]) => line);
  if (
    data.notesTruncated ||
    data.summary?.gap ||
    tail.some((e) => e?.kind === "gap")
  )
    lines.unshift(small(tr("Activity history truncated or incomplete")));
  if (!lines.length && !run.activity?.subagents?.items?.length)
    lines.push(small(tr("No activity")));
  return lines;
}

// At most one request in flight per open detail. A newer observation
// supersedes its response. A change of attempt retires the entire view.
export function followActivity(d, run, { api, current }) {
  const counts = el("small", "tool-counts"),
    countRow = row(tr("Tool calls"), counts);
  countRow.hidden = true;
  const events = el("div", "attempt-history");
  d.append(countRow, events);
  let pending = false,
    signature,
    retired = false;
  function valid(r) {
    return (
      r?.id === run.id &&
      r.subject === run.subject &&
      r.parent === run.parent &&
      r.attempt === run.attempt
    );
  }
  function retire() {
    retired = true;
    dialogs.delete(d);
    d.replaceChildren(
      d.firstElementChild,
      small(tr("Activity no longer matches this attempt")),
    );
  }
  function total(a) {
    if (!a) return;
    counts.textContent = toolCounts(a);
    countRow.hidden = false;
  }
  async function read() {
    if (pending || retired || !d.open) return;
    pending = true;
    const key = signature;
    try {
      const data = await api("runs/" + run.id + "/activity");
      if (retired || !d.open || key !== signature) return;
      const latest = current()?.runs.find((r) => r.id === run.id);
      if (!valid(latest)) return retire();
      if (
        data.run !== run.id ||
        data.attempt !== run.attempt ||
        !Array.isArray(data.tail)
      )
        throw Error();
      total(latest.activity ?? data.summary);
      events.replaceChildren(...history(data, latest));
    } catch {
      if (!retired && d.open && key === signature)
        events.replaceChildren(small(tr("Activity details unavailable")));
    } finally {
      pending = false;
      if (key !== signature) void read();
    }
  }
  const refresh = (latest) => {
    if (!valid(latest)) return retire();
    const a = latest.activity || {};
    total(latest.activity);
    const key = JSON.stringify([
      latest.status,
      a.latest?.seq,
      a.completed,
      a.failed,
      a.current,
      a.operations,
      a.retry,
      a.gap,
    ]);
    if (signature !== key) {
      signature = key;
      void read();
    }
  };
  dialogs.set(d, (runs) => refresh(runs.get(run.id)));
  refresh(current()?.runs.find((r) => r.id === run.id));
}
