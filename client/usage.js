import { agentName, remaining } from "./model.js";
import { add, period } from "./progress.js";
import { date, number, tr } from "./text.js";

/** @typedef {import("./progress.js").Line} Line */
/**
 * The answer to a quota request. Times ending in `resetsAt` or `expiresAt`
 * are in seconds.
 * @typedef {{
 *   checkedAt?: number, state?: string, pendingConfirmation?: boolean,
 *   name?: string, windows?: Window[], groups?: Architect[],
 *   usageCredits?: { state: string },
 *   creditLimits?: { model: string, resetsAt?: number }[],
 * }} Architect
 * @typedef {{
 *   minutes?: number, usedPercent?: number, limited?: boolean,
 *   cached?: boolean, observedAt?: number, resetsAt?: number,
 * }} Window
 * @typedef {{
 *   id?: string, name?: string, type?: string, unit?: string, reason?: string,
 *   unlimited?: boolean, remaining?: number, total?: number,
 *   allowance?: number, used?: number | null, spent?: number | null,
 *   reserved?: number, emergencyRemaining?: number, resetsAt?: number,
 *   expiresAt?: number,
 * }} Item
 * @typedef {{
 *   id: string, billing?: string, failed?: boolean, checkedAt?: number,
 *   items?: Item[], budgets?: Item[],
 * }} Account
 * @typedef {{ id: string, phase?: string, blocked?: string }} Health
 * @typedef {Record<string, unknown> & {
 *   executorAccounts?: Account[],
 *   executorPlatforms?: (Health & { models?: Health[] })[],
 * }} Quota
 */
/**
 * A button that reads usage again. The path of its request is
 * `quotaPath(target)`.
 * @typedef {{ target: string, label: string, busy: boolean, disabled: boolean }} Refresh
 */
/**
 * An amount that is left. There is no bar without a `ratio`.
 * @typedef {object} Meter
 * @property {string} key
 * @property {string} label
 * @property {string} text
 * @property {number | null} ratio From 0 to 1
 * @property {boolean} low
 * @property {string} [note]
 * @property {Line[]} details
 */
/**
 * @typedef {object} UsageCard
 * @property {string} key
 * @property {string} title
 * @property {string} [agent]
 * @property {Refresh} refresh
 * @property {string[]} notes
 * @property {Meter[]} meters
 * @property {(Line & { detail?: string })[]} lines
 */
/**
 * @typedef {object} UsageSection
 * @property {string} key
 * @property {string} [label]
 * @property {Refresh} [refresh]
 * @property {UsageCard[]} cards
 */

/**
 * @param {string} target From a refresh button, or "poll=1" for the check a
 *   client makes on its own. That one may answer from a recent observation.
 */
export function quotaPath(target) {
  return "quota" + (target === "all" ? "" : "?" + target);
}

/**
 * Usage as one connection reads it, one request at a time. An open usage page
 * checks on its own when it opens and again whenever a check is `due`, but
 * only while the client is connected and visible. Send the path from `begin`
 * and settle it with the answer, or with nothing if the request failed.
 */
export function quotaReader() {
  /** @type {{ quota: Quota, pending: string }} */
  let view = { quota: {}, pending: "" };
  let asked = 0;
  return {
    /** What `usage()` needs. It is another object after each change. */
    view: () => view,
    /**
     * @param {string} target See `quotaPath()`
     * @returns {string | undefined} Nothing while another request runs
     */
    begin(target, now = Date.now()) {
      if (view.pending) return;
      view = { ...view, pending: target };
      asked = now;
      return quotaPath(target);
    },
    /** @param {Quota} [quota] A failed request keeps the last answer. */
    settle(quota) {
      view = { quota: quota ?? view.quota, pending: "" };
    },
    due: (now = Date.now()) => !view.pending && now - asked > 30000,
  };
}

// Neither a small balance nor light use rounds to an endpoint.
/** @param {number} ratio */
function percent(ratio) {
  const value = ratio * 100;
  if (value > 0 && value < 0.01) return "<" + number(0.01);
  if (value > 99.99 && value < 100) return ">" + number(99.99);
  return number(Math.round(value * 100) / 100);
}

/**
 * @param {number | null | undefined} left
 * @param {number | undefined} total
 */
function measure(left, total) {
  const known =
    typeof left === "number" && Number.isFinite(left) && total && total > 0;
  const ratio = known ? Math.max(0, Math.min(1, left / total)) : null;
  return {
    ratio,
    low: ratio !== null && ratio <= 0.2,
    text:
      ratio === null ? tr("unavailable") : percent(ratio) + "% " + tr("left"),
  };
}

/**
 * @param {Architect} q
 * @param {number} now
 */
function periods(q, now) {
  const all = q.windows ?? [];
  /** @param {Window} w */
  const expired = (w) => !!w.resetsAt && w.resetsAt * 1000 <= now;
  const stale = !q.checkedAt || now - q.checkedAt > 60000;
  /** @type {Meter[]} */
  const meters = all.flatMap((w, i) => {
    if (expired(w)) return [];
    const cached =
      w.cached || (w.observedAt && !stale && now - w.observedAt >= 60000);
    const left =
      typeof w.usedPercent === "number"
        ? 100 - w.usedPercent
        : w.limited === true
          ? 0
          : null;
    return [
      {
        key: String(i),
        label: (period(w.minutes) || "—") + (cached ? tr(" (cached)") : ""),
        ...measure(left, 100),
        note: w.resetsAt
          ? tr("Reset") + " " + date(w.resetsAt * 1000, true)
          : undefined,
        details: [],
      },
    ];
  });
  // A cached period that has ended says nothing about the current one.
  const note = all.some((w) => expired(w) && !w.cached)
    ? tr("reset · refresh")
    : q.pendingConfirmation
      ? tr("confirming")
      : stale && meters.length
        ? tr("cached")
        : q.state === "available" || q.state === "exhausted"
          ? tr(q.state)
          : tr("no current data");
  return { meters, notes: [note] };
}

/**
 * @param {Item} item
 * @param {string} key
 * @returns {Meter}
 */
function budget(item, key) {
  /** @type {number | undefined} */
  const left = remaining(item);
  const total = item.total ?? item.allowance;
  const unit = item.unit || "";
  /** @type {Line[]} */
  const details = [];
  const used = item.used ?? item.spent;
  if (used != null) add(details, "used", number(used), tr("used"));
  if (item.emergencyRemaining && item.emergencyRemaining > 0)
    add(
      details,
      "emergency",
      number(item.emergencyRemaining),
      tr("Emergency up to"),
    );
  if (item.reserved) add(details, "held", number(item.reserved), tr("held"));
  if (item.resetsAt)
    add(details, "reset", date(item.resetsAt * 1000, true), tr("Reset"));
  if (item.expiresAt)
    add(details, "expires", date(item.expiresAt * 1000, true), tr("Expires"));
  const label = item.name || item.id || tr("Budget");
  if (item.unlimited || item.reason === "unlimited")
    return {
      key,
      label,
      text: tr("Unlimited"),
      ratio: null,
      low: false,
      details,
    };
  const amount = measure(left, total);
  let note;
  if (left !== undefined && Number.isFinite(left)) {
    if (amount.ratio === null) amount.text = (number(left) + " " + unit).trim();
    else note = (number(left) + " / " + number(total ?? 0) + " " + unit).trim();
  }
  return { key, label, ...amount, note, details };
}

/**
 * The usage page.
 * @param {import("./snapshot.js").State} state
 * @param {Quota} quota Empty until the first answer
 * @param {string} [pending] The target being read
 * @returns {UsageSection[]}
 */
export function usage(state, quota, pending = "", now = Date.now()) {
  /** @type {(target: string, checkedAt?: number) => Refresh} */
  const refresh = (target, checkedAt) => {
    const busy =
      pending === target ||
      (pending === "all" && target !== "all") ||
      (pending === "poll=1" && target.startsWith("architect="));
    return {
      target,
      label: busy
        ? tr("Refreshing")
        : target === "all"
          ? tr("Refresh all")
          : checkedAt
            ? tr("Updated") + " " + date(checkedAt)
            : tr("Refresh"),
      busy,
      disabled: !!pending,
    };
  };
  const architects = state.profiles.flatMap(({ adapter }) => {
    const value = /** @type {Architect} */ (quota[adapter] ?? {});
    // Some clients count model families separately in one account.
    const groups = value.groups?.length ? value.groups : [value];
    return groups.map((q, i) => {
      const target = "architect=" + adapter;
      /** @type {Line[]} */
      const lines = [];
      if (q.usageCredits)
        add(lines, "credits", tr(q.usageCredits.state), tr("Usage credits"));
      for (const c of q.creditLimits ?? [])
        add(
          lines,
          "credits:" + c.model,
          (
            tr("usage credits required") +
            " " +
            date((c.resetsAt ?? 0) * 1000, true)
          ).trim(),
          c.model,
        );
      return {
        key: target + ":" + i,
        title: agentName(adapter) + (q.name ? " · " + q.name : ""),
        agent: adapter,
        refresh: refresh(target, q.checkedAt),
        ...periods(q, now),
        lines,
      };
    });
  });
  /** @type {UsageSection[]} */
  const sections = [
    {
      key: "architects",
      label: tr("Architects"),
      refresh: refresh("all"),
      cards: architects,
    },
  ];
  if (quota.executorAccounts?.length)
    sections.push({
      key: "accounts",
      label: tr("Executor accounts"),
      cards: quota.executorAccounts.map((q) => ({
        key: "account=" + q.id,
        title: q.id,
        refresh: refresh("account=" + q.id, q.checkedAt),
        notes: [q.billing, q.failed && tr("Refresh failed")].flatMap(
          (text) => text || [],
        ),
        meters: [
          ...(q.budgets ?? []).map((b, i) => budget(b, "budget:" + i)),
          ...(q.items ?? []).map((b, i) => budget(b, "item:" + i)),
        ],
        lines: [],
      })),
    });
  if (quota.executorPlatforms?.length)
    sections.push({
      key: "platforms",
      cards: [
        {
          key: "platforms",
          title: tr("Executor platforms"),
          refresh: refresh("platforms=1"),
          notes: [],
          meters: [],
          lines: quota.executorPlatforms.flatMap((p) => {
            const running = (state.runs ?? []).filter(
              (r) =>
                r.parent &&
                r.status === "running" &&
                r.executorTarget?.platform === p.id,
            ).length;
            /** @param {Health} h */
            const health = (h) => tr(h.blocked || h.phase || "unknown");
            return [
              {
                key: p.id,
                label: p.id,
                text: health(p),
                detail: running
                  ? tr("Running") + " " + number(running)
                  : undefined,
              },
              ...(p.models ?? [])
                .filter((m) => m.blocked || m.phase !== "healthy")
                .map((m) => ({
                  key: p.id + ":" + m.id,
                  label: m.id,
                  text: health(m),
                })),
            ];
          }),
        },
      ],
    });
  return sections;
}
