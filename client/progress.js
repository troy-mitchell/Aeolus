import { emphasis, plainText } from "./markdown.js";
import {
  backgroundCommands,
  command,
  duration,
  inputClosed,
  quietReview,
} from "./model.js";
import { date, number, tr } from "./text.js";

/**
 * @typedef {import("./snapshot.js").Run} Run
 * @typedef {import("./snapshot.js").Subagent} Subagent
 */
/**
 * What a run, a job or a subagent is up to, for a sign with a shape and a
 * color of its own. The state in words always stands beside it.
 * @typedef {"running" | "waiting" | "alert" | "failed" | "done" | "stopped" | "unknown"} Mark
 */
/**
 * One line of text, or a caption and its value if there is a label. A clock
 * runs while `since` is set. Repeat `elapsed()` to advance its text.
 * @typedef {object} Line
 * @property {string} key
 * @property {string} [label]
 * @property {string} text
 * @property {import("./markdown.js").Node[]} [nodes] The text with its emphasis
 * @property {number} [ms] Time counted before `since`
 * @property {number} [since]
 * @property {number} [after] Hide the line until this time
 */
/**
 * @typedef {object} Child A subagent of the current attempt
 * @property {string} key
 * @property {string} label
 * @property {string} text
 * @property {Mark} mark
 * @property {string} detail
 * @property {string} tokens
 * @property {string} accessible
 */
/**
 * @typedef {object} Children
 * @property {string} [total]
 * @property {string} [running]
 * @property {Child[]} rows
 * @property {{ label: string, rows: Line[] }} [previous] Not resumed yet
 * @property {string} [more]
 * @property {number} [until] A caption expires then. Read the list again.
 */

/**
 * Append a line that has text.
 * @param {Line[]} lines
 * @param {string} key
 * @param {string | false | undefined} text
 * @param {string} [label]
 */
export function add(lines, key, text, label) {
  if (text) lines.push({ key, label, text });
}

/** @param {{ ms?: number, since?: number }} clock */
export function elapsed({ ms = 0, since }, now = Date.now()) {
  return duration(ms + (since ? Math.max(0, now - since) : 0));
}

/**
 * Only bounded public text reaches a card. Anything else is dropped.
 * @param {unknown} value
 * @param {number} limit
 */
export function plain(value, limit) {
  if (
    typeof value !== "string" ||
    value.length > 2 * limit ||
    Array.from(value).length > limit ||
    !value.trim() ||
    /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(value)
  )
    return;
  return value;
}

/**
 * A public update as plain text, and as nodes if it has emphasis.
 * @typedef {{ text: string, nodes?: import("./markdown.js").Node[] }} Update
 */
/** @param {string} source @param {string} [label] @returns {Update} */
function styled(source, label) {
  const nodes = emphasis(source);
  if (label) nodes.unshift(label + " · ");
  const text = plainText(nodes);
  return nodes.some((node) => typeof node !== "string")
    ? { text, nodes }
    : { text };
}
/** @param {unknown} value @param {number} limit */
function words(value, limit) {
  const text = plain(value, limit);
  return text && styled(text).text;
}

/**
 * @param {import("./snapshot.js").PublicLine | null} [item]
 * @returns {Update | undefined}
 */
export function milestone(item) {
  if (item?.kind === "child") {
    const { slot } = item;
    if (!slot || !Number.isInteger(slot) || slot < 1 || slot > 64) return;
    const state = new Map([
      ["running", "Started"],
      ["completed", "Completed"],
      ["failed", "Failed"],
      ["stopped", "Stopped"],
      ["unknown", "Unconfirmed"],
    ]).get(item.status ?? "");
    if (state)
      return { text: tr("Subagent") + " #" + slot + " · " + tr(state) };
    return;
  }
  if (item?.kind === "continued")
    return { text: tr("Architect started another tool") };
  const label = new Map([
    ["plan", "Plan"],
    ["progress", "Progress"],
    ["summary", "Reasoning summary"],
  ]).get(item?.kind ?? "");
  const text = plain(item?.text, 200);
  if (label && text) return styled(text, tr(label));
}

/**
 * @param {Subagent} child
 * @param {boolean} active
 * @param {string} step
 * @param {number} now
 * @returns {{ text: string, until?: number }}
 */
function caption(child, active, step, now) {
  const title = words(child.title, 80);
  if (!active) return { text: [step, title].filter(Boolean).join(" · ") };
  for (const label of [child.summary, child.progress]) {
    const text = words(label?.text, 120),
      at = label?.at;
    if (
      text &&
      at &&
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

/**
 * When the native client itself retries after a quota refusal.
 * @param {Run} [run]
 */
export function clientRetry(run, now = Date.now()) {
  const at = run?.nativeQuotaRetryAt;
  if (
    at &&
    Number.isSafeInteger(at) &&
    at > now &&
    at <= 8640000000000000 &&
    run.status === "running" &&
    run.attempt &&
    !run.parent &&
    !run.cancel &&
    run.ended == null
  )
    return at;
}

/** @param {number} [minutes] */
export function period(minutes) {
  if (!minutes || !Number.isSafeInteger(minutes) || minutes <= 0) return "";
  return minutes % 1440 === 0
    ? minutes / 1440 + "d"
    : minutes % 60 === 0
      ? minutes / 60 + "h"
      : minutes + "m";
}

/** @param {Run} [run] */
export function childGroups(run) {
  const group = run?.activity?.subagents;
  const items = !run?.parent && Array.isArray(group?.items) ? group.items : [];
  /** @type {Subagent[]} */
  const children = [];
  /** @type {Subagent[]} */
  const previous = [];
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
/**
 * @param {Subagent} child
 * @param {boolean} active
 */
export function childCaption(child, active, now = Date.now()) {
  const step = active
    ? tr(steps.get(child.step ?? "") ?? "Running")
    : tr(childStates.get(child.status) ?? "Unconfirmed");
  return {
    ...caption(child, active, step, now),
    title: words(child.title, 80),
    step,
  };
}

/** @param {Run} run @returns {Update | undefined} */
export function currentAction(run) {
  const { current } = run.activity ?? {};
  const text = plain(current?.label, 120) || plain(current?.tool, 80);
  return published(run) ?? (text ? { text } : undefined);
}

/**
 * The newest public update, unless it belongs to an earlier command.
 * @param {Run} run
 */
export function published(run) {
  const latest = run.activity?.latest;
  return latest?.at && latest.at >= (command(run).started || 0)
    ? milestone(latest)
    : undefined;
}

/** @param {{ completed?: number, failed?: number }} a */
export function toolCounts(a) {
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

/** How far turning delegation off is. @param {Run} run */
export function takeover(run) {
  const step = {
    finishing:
      tr("Finishing executor jobs") + " " + number(run.parallel?.running ?? 0),
    review: tr("Executor review"),
    pending: tr("Takeover pending"),
    resumed: tr("Architect resumed"),
  }[run.takeover ?? ""];
  return step && tr("Delegation off") + " · " + step;
}

/**
 * What the current attempt is doing, for its details. It belongs above the
 * list from `subagents()`.
 * @param {Run | undefined} run Undefined once the attempt was replaced
 * @returns {Line[]}
 */
export function live(run, now = Date.now()) {
  if (!run) return [];
  const a = run.activity ?? {};
  /** @type {Line[]} */
  const lines = [];
  add(lines, "delegation", takeover(run));
  if (run.status === "running" && run.ended == null) {
    const retry = clientRetry(run, now);
    if (retry)
      add(
        lines,
        "retry",
        [date(retry, true), period(run.nativeQuotaWindowMinutes)]
          .filter(Boolean)
          .join(" · "),
        tr("Client retry at"),
      );
    const quiet = quietReview(run);
    add(lines, "quiet", quiet && tr("Quiet") + " · " + quiet.text);
    add(lines, "input", inputClosed(run) && tr("Input closed"));
    const count = backgroundCommands(run);
    add(
      lines,
      "background",
      !!count && tr("Background commands") + " " + number(count),
    );
    const update = run.parent ? undefined : published(run);
    if (update) lines.push({ key: "update", ...update });
    if (a.current) {
      if (a.current.tool !== "subagent" || !childGroups(run).children.length)
        lines.push({
          key: "tool",
          label: a.current.tool,
          text: a.current.label,
        });
    } else if (a.requestStartedAt && !retry) {
      const clock = { ms: 0, since: a.requestStartedAt };
      lines.push({
        key: "model",
        label: tr("Waiting for model"),
        text: elapsed(clock, now),
        ...clock,
      });
    }
  }
  if (a.lastProgressAt && a.lastProgressAt >= (command(run).started || 0))
    add(lines, "progress", date(a.lastProgressAt, true), tr("Last progress"));
  return lines;
}

/** @param {unknown} n */
const count = (n) =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && number(n);

/**
 * The native subagents of an architect attempt. They have no executor
 * identity, usage charge or job actions of their own.
 * @param {Run} [run]
 * @returns {Children | undefined}
 */
export function subagents(run, now = Date.now()) {
  const { children, previous, total, running, earlier, more } =
    childGroups(run);
  if (!run || (!children.length && !previous.length)) return;
  const roles = new Map([
    ["explore", tr("Explore")],
    ["plan", tr("Plan")],
    ["review", tr("Review")],
    ["worker", tr("Worker")],
    ["general", tr("General")],
  ]);
  const working = run.status === "running" && run.ended == null;
  /** @type {number | undefined} */
  let until;
  const rows = children.map((child) => {
    const active = working && child.status === "running";
    const caption = childCaption(child, active, now);
    if (caption.until) until = Math.min(until ?? caption.until, caption.until);
    const resumed = child.resumed === true;
    const tools = count(child.tools);
    const label = "#" + child.slot;
    const tokens = (count(child.tokens) || "—") + " " + tr("tokens");
    const detail = [
      resumed && tr("Resumed"),
      roles.get(child.role ?? ""),
      tools && tr("Tools") + " " + tools,
    ]
      .filter(Boolean)
      .join(" · ");
    /** @type {Mark} */
    const mark = active
      ? "running"
      : child.status === "completed"
        ? "done"
        : child.status === "failed" || child.status === "stopped"
          ? child.status
          : "unknown";
    return {
      key: String(child.slot),
      label,
      text: resumed ? "↻ " + caption.text : caption.text,
      mark,
      detail,
      tokens,
      accessible: [label, caption.text, detail, tokens]
        .filter(Boolean)
        .join(" · "),
    };
  });
  return {
    total: total || undefined,
    running: (working && running) || undefined,
    rows,
    previous: earlier
      ? {
          label: earlier,
          rows: previous.map(({ slot, title }) => ({
            key: String(slot),
            text: ["#" + slot + " ○ " + tr("Not resumed"), words(title, 80)]
              .filter(Boolean)
              .join(" · "),
          })),
        }
      : undefined,
    more: more ? tr("More subagents not shown") : undefined,
    until,
  };
}
