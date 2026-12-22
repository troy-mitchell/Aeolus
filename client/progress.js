import { command } from "./model.js";
import { number, tr } from "./text.js";

// Only bounded public text reaches a card. Anything else is dropped.
export function plain(value, limit) {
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

export function milestone(item) {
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
  const from = command(run).started || 0;
  const update = a?.latest?.at >= from && milestone(a.latest);
  return update || plain(a?.current?.label, 120) || plain(a?.current?.tool, 80);
}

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
