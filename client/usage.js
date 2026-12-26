import { agentName, duration, remaining } from "./model.js";
import { add, period } from "./progress.js";
import { date, number, tr } from "./text.js";

/** @typedef {import("./progress.js").Line} Line */
/**
 * The answer to a quota request. Times ending in `resetsAt` or `expiresAt`
 * are in seconds.
 * @typedef {{
 *   checkedAt?: number, state?: string, pendingConfirmation?: boolean,
 *   setupRequired?: boolean,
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
 *   unlimited?: boolean, displayOnly?: boolean, eligible?: boolean,
 *   remaining?: number, total?: number,
 *   allowance?: number, used?: number | null, spent?: number | null,
 *   reserved?: number, emergencyRemaining?: number, resetsAt?: number,
 *   expiresAt?: number,
 * }} Item
 * @typedef {{
 *   id: string, billing?: string, failed?: boolean, stale?: boolean,
 *   checkedAt?: number,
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
 * @property {number} [minutes] For a named time window.
 * @property {boolean} [budget] A budget rather than a subscription item.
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
 * What is left of one architect or executor account.
 * @typedef {object} Source
 * @property {string} id
 * @property {string} target Its refresh target, which its cards share
 * @property {string} name
 * @property {string} [agent]
 * @property {string} [group] The model family that the numbers are about
 * @property {number} [left] From 0 to 1, in its tightest limit. Missing while
 *   that is unknown or its check fails.
 * @property {"ok" | "low" | "empty" | "unknown" | "failed" | "stale"} state
 * @property {string} [window] The limit that `left` is about
 * @property {number} [resetAt] When that limit resets
 * @property {number} [checkedAt]
 */
/**
 * An account without a limit has a text and no share.
 * @typedef {{ id: string, target: string, name: string, text: string, failed: boolean }} Free
 */
/**
 * All architects or all executor accounts.
 * @typedef {object} Role
 * @property {"architects" | "executors"} key
 * @property {string} label
 * @property {boolean} bar Whether it has a bar in the header
 * @property {Source[]} sources One segment for each, in this order
 * @property {Free[]} free
 * @property {number} [left] The average of every known share
 * @property {number} [resetAt] The first reset of a source that is low
 * @property {number} ready How many have something left
 * @property {number} unknown How many could have something left
 * @property {number} total
 */

/**
 * @param {string} target From a refresh button, or "poll=1" for the check a
 *   client makes on its own. That one may answer from a recent observation.
 */
export function quotaPath(target) {
  return "quota" + (target === "all" ? "" : "?" + target);
}

/** The pause between two checks while only the header shows usage. */
const strip = 120_000;
/** The same while the sheet is open. */
const sheet = 30_000;
/** An open view counts the time to a reset down by itself. */
const minute = 60_000;

/**
 * What the views of one connection show and when it is asked for again.
 * @typedef {object} Reading
 * @property {Quota} [quota] Missing until the first answer
 * @property {string} pending The target being read
 * @property {number} now When this was last looked at
 * @property {number} [answered] When the last answer came
 */
/**
 * Usage as one connection reads it, one request at a time and with one timer
 * for the header and the sheet. It asks by itself only while one of them is
 * open, the client is visible and connected. The pause counts from the last
 * request, whoever asked for it.
 * @param {object} device
 * @param {(path: string) => Promise<Quota>} device.read
 * @param {() => void} device.changed The view is another object now
 * @param {(ms: number, run: () => void) => () => void} device.after Run later.
 *   Returns how to prevent it.
 * @param {() => number} [device.now]
 */
export function quotaReader({ read, changed, after, now = Date.now }) {
  /** @type {Reading} */
  let view = { pending: "", now: now() };
  let place = { strip: false, sheet: false, online: false, visible: false };
  let asked = -Infinity;
  let cancel = () => {};
  const open = () => place.visible && (place.strip || place.sheet);

  /** @param {Partial<Reading>} change */
  function show(change) {
    view = { ...view, ...change, now: now() };
    changed();
  }
  function plan() {
    cancel();
    cancel = () => {};
    if (!open()) return;
    const due =
      place.online && !view.pending
        ? asked + (place.sheet ? sheet : strip) - now()
        : Infinity;
    if (due <= 0) return void ask("poll=1");
    cancel = after(Math.min(due, minute), () => {
      show({});
      plan();
    });
  }
  /**
   * @param {string} target See `quotaPath()`
   * @returns {Promise<boolean> | undefined} Whether an answer came. Nothing
   *   while another request runs. A failure keeps the last answer.
   */
  function ask(target) {
    if (view.pending) return;
    asked = now();
    show({ pending: target });
    plan();
    return read(quotaPath(target)).then(
      (quota) => {
        show({ quota, pending: "", answered: now() });
        plan();
        return true;
      },
      () => {
        show({ pending: "" });
        plan();
        return false;
      },
    );
  }
  return {
    view: () => view,
    ask,
    /**
     * Say what changed: whether the strip or the sheet is open, and whether
     * the client is connected and in the foreground.
     * @param {Partial<typeof place>} change
     */
    watch(change) {
      const rested = !open() || !place.online;
      const before = place;
      place = { ...place, ...change };
      const keys = /** @type {(keyof typeof place)[]} */ (Object.keys(place));
      if (keys.every((key) => before[key] === place[key])) return;
      if (open() && now() - view.now >= minute) show({});
      // Whoever comes back sees no numbers from before the pause for long,
      // also if the last request failed.
      const missed = now() - (view.answered ?? -Infinity) > strip;
      if (rested && open() && place.online && missed)
        void (ask("poll=1") ?? plan());
      else plan();
    },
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
 * The ring names one window, never an average of providers or a sum of
 * different allowances. Use the first reported share in display order.
 * Keep a second window of that same group and one separately named budget.
 * @param {UsageCard[]} cards
 */
export function focusUsage(cards) {
  const measured = cards.flatMap((card) =>
    card.meters.flatMap((meter) => {
      const { ratio, label } = meter;
      if (
        ratio === null ||
        !Number.isFinite(ratio) ||
        !label ||
        (card.agent && !period(meter.minutes))
      )
        return [];
      return [
        {
          key: card.key + "/" + meter.key,
          source: card.key,
          title: card.title,
          agent: card.agent,
          label,
          budget: !!meter.budget,
          ratio,
          share: percent(ratio) + "%",
          low: meter.low,
          note: meter.note,
          status: card.notes.join(" · "),
        },
      ];
    }),
  );
  const first = measured[0];
  if (!first) return;
  const next = measured.find((m) => m !== first && m.source === first.source);
  const other = measured.find((m) => m.budget && m.source !== first.source);
  return {
    first,
    others: [next, other].flatMap((item) => (item ? [item] : [])),
  };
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
        minutes: w.minutes,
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
 * Why a platform or one of its models gets no work, in words. A later daemon
 * can have reasons that are not known here.
 * @param {Health} health
 */
function trouble({ blocked, phase }) {
  switch (blocked || phase) {
    case "quota":
      return tr("Out of quota");
    case "throttled":
      return tr("Rate limited");
    case "authentication":
      return tr("Sign-in failed");
    case "unhealthy":
      return tr("Paused after failures");
    case "recovering":
      return tr("Recovering");
    default:
      return tr("Not available");
  }
}

/**
 * Every number of a source in one card or several, and what keeps an executor
 * platform from working. `refresh` reads everything.
 * @param {import("./snapshot.js").State} state
 * @param {Quota} [quota] Missing until the first answer
 * @param {string} [pending] The target being read
 * @returns {{ refresh: Refresh, cards: UsageCard[], platforms: (Line & { detail?: string })[] }}
 */
export function usage(state, quota = {}, pending = "", now = Date.now()) {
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
  const accounts = (quota.executorAccounts ?? []).map((q) => ({
    key: "account=" + q.id,
    title: q.id,
    refresh: refresh("account=" + q.id, q.checkedAt),
    notes: [q.billing, q.failed && tr("Refresh failed")].flatMap(
      (text) => text || [],
    ),
    meters: [
      ...(q.budgets ?? []).map((b, i) => ({ ...budget(b, "budget:" + i), budget: true })),
      ...(q.items ?? []).map((b, i) => budget(b, "item:" + i)),
    ],
    lines: [],
  }));
  /** @param {Health} h */
  const troubled = (h) => !!h.blocked || h.phase !== "healthy";
  const platforms = (quota.executorPlatforms ?? []).flatMap((p) => {
    const running = (state.runs ?? []).filter(
      (r) =>
        r.parent &&
        r.status === "running" &&
        r.executorTarget?.platform === p.id,
    ).length;
    return [
      ...(troubled(p)
        ? [
            {
              key: p.id,
              label: p.id,
              text: trouble(p),
              detail: running
                ? tr("Running") + " " + number(running)
                : undefined,
            },
          ]
        : []),
      ...(p.models ?? []).filter(troubled).map((m) => ({
        key: p.id + ":" + m.id,
        label: p.id + " · " + m.id,
        text: trouble(m),
      })),
    ];
  });
  return {
    refresh: refresh("all"),
    cards: [...architects, ...accounts],
    platforms,
  };
}

/** An answer that is older than this may no longer be true. */
const old = 5 * minute;

/**
 * How much a share says about the work: nothing left, a fifth at most, or
 * enough. `undefined` is not known.
 * @param {number | undefined} left
 */
export const level = (left) =>
  left === undefined
    ? "unknown"
    : left <= 0
      ? "empty"
      : left <= 0.2
        ? "low"
        : "ok";

/**
 * One limit of a source. It has a share, or a text if it has no end, or
 * neither while it is unknown. The daemon can send a number that it could not
 * confirm, which is a `doubt`.
 * @typedef {{ left?: number, text?: string, window?: string, group?: string, resetAt?: number, checkedAt?: number, doubt?: boolean }} Limit
 */
/** A source before its state is known. @typedef {Omit<Source, "state"> & { doubt?: boolean }} Found */

/**
 * The limit that ends first. Of two that are used up both have to reset.
 * @param {Limit[]} limits
 */
function tightest(limits) {
  /** @type {Limit | undefined} */
  let found;
  for (const limit of limits) {
    const { left, resetAt = 0 } = limit;
    if (left === undefined) continue;
    const least = found?.left ?? Infinity;
    if (left < least || (left === least && resetAt > (found?.resetAt ?? 0)))
      found = limit;
  }
  return found;
}

/**
 * @param {string} adapter
 * @param {Architect | undefined} q
 * @param {number} now
 * @param {number} answered When the daemon said this
 * @returns {Found}
 */
function architect(adapter, q, now, answered) {
  const source = {
    id: adapter,
    target: "architect=" + adapter,
    name: agentName(adapter) ?? adapter,
    agent: adapter,
    checkedAt: q?.checkedAt,
  };
  // The windows of the pinned model stand beside the groups. Without a pin
  // the next model can belong to any of them.
  const groups =
    q?.windows?.length || !q?.groups?.length ? [q ?? {}] : q.groups;
  const limit = tightest(
    groups.flatMap((group) =>
      (group.windows ?? []).flatMap((w) => {
        const used = w.limited ? 100 : w.usedPercent;
        if (typeof used !== "number") return [];
        const left = Math.max(0, Math.min(1, (100 - used) / 100));
        const resetAt = w.resetsAt ? w.resetsAt * 1000 : undefined;
        const checkedAt = w.observedAt ?? group.checkedAt ?? q?.checkedAt ?? 0;
        // Every check of ours makes the daemon read an architect again. If it
        // is old and "unknown" all the same, that failed. One that is used up
        // is not read before its reset, and its number stays true until then.
        const unread = group.state === "unknown" && answered - checkedAt > old;
        return {
          left,
          window: period(w.minutes),
          group: group === q ? undefined : group.name,
          resetAt,
          checkedAt,
          doubt:
            !(left === 0 && resetAt) &&
            (!!w.cached || !!group.pendingConfirmation || unread),
        };
      }),
    ),
  );
  // It has reset since then. The next answer says what is left now.
  if (limit?.resetAt && limit.resetAt <= now) return source;
  // A refusal does not always name its window.
  if (q?.state === "exhausted" && limit?.left !== 0)
    return { ...source, left: 0 };
  return { ...source, ...limit };
}

/**
 * @param {Item} item
 * @returns {Limit}
 */
function allowance(item) {
  const limit = {
    window: item.name || item.id,
    resetAt: item.resetsAt ? item.resetsAt * 1000 : undefined,
  };
  if (item.unlimited || item.reason === "unlimited")
    return { ...limit, text: tr("Unlimited") };
  // The account was not read, so nothing is known about this budget.
  if (item.reason === "unavailable") return limit;
  if (item.eligible === false) return { ...limit, left: 0 };
  const { ratio, text } = budget(item, "");
  return ratio !== null
    ? { ...limit, left: ratio }
    : typeof item.remaining === "number"
      ? { ...limit, text }
      : limit;
}

/**
 * @param {Account} q
 * @param {number} now
 * @returns {Found | Free}
 */
function account(q, now) {
  const source = { id: q.id, target: "account=" + q.id, name: q.id };
  /** @param {Item} item */
  const current = ({ resetsAt, expiresAt }) =>
    (!resetsAt || resetsAt * 1000 > now) &&
    (!expiresAt || expiresAt * 1000 > now);
  const items = (q.items ?? []).filter(current);
  const usable = items.filter((item) => !item.displayOnly);
  // Budgets are alternatives. Without one the limits of the account count.
  const budgets = (q.budgets ?? []).map(allowance);
  const limits = budgets.length
    ? budgets
    : (usable.length ? usable : items).map(allowance);
  /** @type {Limit | undefined} */
  let limit = tightest(limits);
  for (const b of budgets)
    if (b.left !== undefined && b.left > (limit?.left ?? 0)) limit = b;
  const texts = limits.flatMap(({ text }) => text ?? []);
  const endless = budgets.length ? !limit?.left : !limit;
  if (texts.length && endless)
    return {
      ...source,
      text: q.failed ? tr("Refresh failed") : [...new Set(texts)].join(" · "),
      failed: !!q.failed,
    };
  // The daemon knows how often it reads each account. Its flag allows for that.
  return { ...source, ...limit, checkedAt: q.checkedAt, doubt: !!q.stale };
}

/**
 * What is left at a glance: the architects, then the executors. An empty list
 * needs no strip, and neither does a role without a `bar`.
 * @param {Quota | undefined} quota Missing until the first answer
 * @param {object} options
 * @param {import("./snapshot.js").State} options.state
 * @param {boolean} [options.online]
 * @param {number} [options.now]
 * @param {number} [options.answered] When this answer came
 * @returns {Role[]}
 */
export function overview(
  quota,
  { state, online = true, now = Date.now(), answered = now },
) {
  if (!state.quotaEnabled) return [];
  // Rare checks of the daemon are no reason for doubt, only a lost daemon is.
  const past = !online || now - answered > old;
  /** @type {(found: Found, failed?: boolean) => Source} */
  const judge = ({ doubt, ...source }, failed) => {
    const { left } = source;
    if (failed)
      return {
        ...source,
        left: undefined,
        resetAt: undefined,
        state: "failed",
      };
    return {
      ...source,
      state: left !== undefined && (past || doubt) ? "stale" : level(left),
    };
  };
  /** @type {(role: Pick<Role, "key" | "label" | "bar" | "sources"> & { free?: Free[] }) => Role} */
  const role = ({ free = [], ...rest }) => {
    const shares = rest.sources.flatMap(({ left }) => left ?? []);
    const resets = rest.sources.flatMap(({ left, resetAt }) =>
      left !== undefined && level(left) !== "ok" ? (resetAt ?? []) : [],
    );
    return {
      ...rest,
      free,
      left: shares.length
        ? shares.reduce((sum, left) => sum + left, 0) / shares.length
        : undefined,
      resetAt: resets.length ? Math.min(...resets) : undefined,
      ready:
        shares.filter((left) => left > 0).length +
        free.filter((source) => !source.failed).length,
      unknown: rest.sources.filter(({ state }) => state === "unknown").length,
      total: rest.sources.length + free.length,
    };
  };
  const adapters = state.profiles.map(({ adapter }) => adapter);
  const accounts = quota?.executorAccounts ?? [];
  const available = state.delegationAvailable !== false;
  /** @type {Role[]} */
  const roles = [];
  // Without the quota module the answer names no architect at all.
  if (adapters.length && (!quota || adapters.some((id) => quota[id])))
    roles.push(
      role({
        key: "architects",
        label: tr("Architects"),
        bar: true,
        sources: adapters.map((id) => {
          const q = /** @type {Architect | undefined} */ (quota?.[id]);
          return judge(architect(id, q, now, answered), q?.setupRequired);
        }),
      }),
    );
  if (quota ? accounts.length : available) {
    /** @type {Source[]} */
    const sources = [];
    /** @type {Free[]} */
    const free = [];
    for (const q of accounts) {
      const entry = account(q, now);
      if ("text" in entry) free.push(entry);
      else sources.push(judge(entry, q.failed));
    }
    roles.push(
      role({
        key: "executors",
        label: tr("Executors"),
        // An account can be there only to be looked at.
        bar: available && (!quota || sources.length > 0),
        sources,
        free,
      }),
    );
  }
  return roles;
}

/**
 * A share as a whole number, which only reaches 0 and 100 when that is true.
 * @param {number | undefined} left
 */
export const share = (left) =>
  left === undefined
    ? "–"
    : (left <= 0
        ? 0
        : left >= 1
          ? 100
          : Math.max(1, Math.min(99, Math.round(left * 100)))) + "%";

/**
 * The time to a reset. `brief` rounds it to one unit.
 * @param {number} at
 * @param {number} now
 */
export function until(at, now, brief = false) {
  const minutes = Math.max(1, Math.ceil((at - now) / minute));
  const day = 1440;
  const step = brief
    ? minutes >= 23.5 * 60
      ? day
      : minutes >= 60
        ? 60
        : 1
    : 1;
  return duration(Math.round(minutes / step) * step * minute)
    .split(" ")
    .filter((part) => part !== "0s")
    .slice(0, 2)
    .join(" ");
}

/** @param {(string | false | undefined)[]} parts */
const join = (...parts) => parts.filter(Boolean).join(" · ");

/**
 * What stands below the name of a source, and the same in full for a screen
 * reader and a resting mouse.
 * @param {Source} source
 * @param {number} now
 */
export function described(source, now) {
  const { left, resetAt, state, window, checkedAt } = source;
  const name = join(source.name, source.group);
  const setup = state === "failed" && !!source.agent;
  const problem = setup
    ? tr("Needs setup")
    : state === "failed"
      ? tr("Refresh failed")
      : left === undefined && tr("no current data");
  return {
    name,
    text:
      problem ||
      join(window, !!resetAt && tr("resets in") + " " + until(resetAt, now)),
    label: join(
      name,
      setup
        ? tr("Check architect sign-in and configuration")
        : problem || tr("{share} left").replace("{share}", share(left)),
      !problem && window,
      !!resetAt && tr("Reset") + " " + date(resetAt, true),
      state === "stale" &&
        !!checkedAt &&
        tr("Updated") + " " + date(checkedAt, true),
    ),
  };
}

/**
 * How many of a role can start work. Nothing while none of them is known.
 * @param {Role} role
 */
export const starts = ({ ready, unknown, total }) =>
  unknown < total
    ? join(
        tr("{ready} of {total} can start")
          .replace("{ready}", number(ready))
          .replace("{total}", number(total)),
        !!unknown && tr("{count} unknown").replace("{count}", number(unknown)),
      )
    : "";

/**
 * The strip in words, for a screen reader and a resting mouse.
 * @param {Role[]} roles Those with a bar
 * @param {number} now
 */
export function summary(roles, now) {
  const sentences = roles.map(({ label, left, sources, free }) => {
    const parts = [
      ...sources.map((source) => {
        const { state, window, resetAt } = source;
        const known = source.left !== undefined;
        return join(
          join(source.name, source.group) +
            " " +
            (known
              ? share(source.left)
              : state !== "failed"
                ? tr("unknown")
                : source.agent
                  ? tr("Needs setup")
                  : tr("Refresh failed")),
          known && window,
          !!resetAt &&
            level(source.left) !== "ok" &&
            tr("resets in") + " " + until(resetAt, now),
        );
      }),
      ...free.map(({ name, text }) => name + " " + text),
    ].join(tr("; "));
    const head =
      left === undefined
        ? join(label, tr("no current data"))
        : tr("{role} {share} left")
            .replace("{role}", label)
            .replace("{share}", share(left));
    return parts ? head + tr(": ") + parts : head;
  });
  return [tr("Usage"), ...sentences].join(tr(". ")) + tr(".");
}
