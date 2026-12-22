import { tr } from "./text.js";

// Read a snapshot without a page. Every function takes the state it needs.

/**
 * The snapshot fields that clients read. An older daemon omits newer ones.
 *
 * @typedef {object} Subject
 * @property {string} id
 * @property {string} title
 * @property {string} [cwd]
 * @property {string} adapter
 * @property {string | null} [model]
 * @property {{ adapter: string, level: string }} [effortPreference]
 * @property {string} [delegation]
 * @property {number} [workspacePeers]
 *
 * @typedef {object} Notice An inbox item. Its ID is the entry it refers to.
 * @property {string} id
 * @property {string} source
 * @property {string} subject
 * @property {string} kind
 * @property {string} text
 * @property {number} at
 * @property {boolean} [needs]
 * @property {boolean} [muted]
 * @property {string} [questionId]
 * @property {{ choices?: string[], multiple?: boolean, custom?: boolean }} [form]
 * @property {boolean} [requiresResolution]
 * @property {boolean} [replyOptions]
 *
 * @typedef {object} Entry
 * @property {string} [id]
 * @property {string} subject
 * @property {string} role
 * @property {string} text
 * @property {number} at
 * @property {string} [run]
 * @property {string} [inputId]
 * @property {string} [architect]
 * @property {boolean} [pendingAnswer]
 *
 * @typedef {object} Run
 * @property {string} id
 * @property {string} subject
 * @property {string} status
 * @property {string} text
 * @property {string} [attempt]
 * @property {string} [parent]
 * @property {string} [child]
 * @property {string} [architect]
 * @property {string} [executor]
 * @property {string} [category]
 * @property {number} [started]
 * @property {number} [ended]
 * @property {boolean} [cancel]
 * @property {{ jobs: string[], reviewing?: string }} [group]
 * @property {{ name?: string, revision?: number, review?: string, blocked?: string }} [member]
 * @property {string} [slotWait]
 * @property {string[]} [blockedBy]
 * @property {any} [activity]
 * @property {{ attempt: string, segments: { id: string, started: number, superseded?: boolean }[], answeredAt?: number, preview?: { id: string, at: number, text: string } }} [interruptTimeline]
 * @property {{ id: string, subject: string, attempt: string, text: string }} [quietReview]
 * @property {{ attempt?: string, reason: string, deadline: number }} [externalWait]
 * @property {number} [nativeQuotaWindowMinutes]
 * @property {number} [quotaWaitMs]
 * @property {{ since?: number, selector?: string }} [quotaWait]
 * @property {{ attempt?: string, quietThreshold?: number, excessMs?: number }} [supervision]
 * @property {{ job: string, attempt?: string } | null} [directionTarget]
 * @property {boolean} [queueAfterReview]
 * @property {boolean} [inputClosed]
 * @property {boolean} [canInterrupt]
 * @property {boolean} [canStopAndSend]
 * @property {boolean} [canEndAndSend]
 * @property {boolean} [stoppingForInput]
 * @property {boolean} [endingForInput]
 * @property {boolean} [canAmend]
 * @property {boolean} [canDirectJob]
 *
 * @typedef {object} State
 * @property {Subject[]} subjects
 * @property {Run[]} runs
 * @property {Notice[]} inbox
 * @property {Entry[]} entries
 * @property {{ id: string, status: string, reason?: string }[]} inputs
 * @property {{ id: string, text: string, status: string, kind?: string, subject?: string, inputId?: string, answer?: string }[]} exchanges
 * @property {{ exchange?: number, target?: number, entries: number[], run?: number, previous?: { run: number, segment: number } }[]} [timeline]
 * @property {{ adapter: string, effort?: string }[]} profiles
 * @property {{ send?: string[], jobs?: string[], inbox?: string[], subjects?: string[], environment?: string[] }} [features]
 * @property {boolean} [mainstage]
 * @property {boolean} [quotaEnabled]
 *
 * @typedef {object} Row
 * An entry with its place in the conversation, an earlier command of the
 * same attempt or the progress of a run.
 * @property {string} [id]
 * @property {string} [subject]
 * @property {string} [role]
 * @property {string} [text]
 * @property {number} [at]
 * @property {string} [run]
 * @property {string} [inputId]
 * @property {string} [architect]
 * @property {boolean} [pendingAnswer]
 * @property {string | null} [turn] The key that folds the turn.
 * @property {boolean} [folded]
 * @property {boolean} [first] The row that carries the turn's controls.
 * @property {string} [stage] Of a console request without a native input.
 * @property {string} [link] The conversation this row came from.
 * @property {string} [source] The entry there.
 * @property {boolean} [mirror]
 * @property {{ actor?: string, id: string, superseded: boolean, elapsed: number }} [previous]
 * @property {Run} [progress]
 */

const names = new Map([
  ["claude", "Claude"],
  ["codex", "Codex"],
  ["agy", "AGY"],
]);
/** @param {string} [name] */
export function agentName(name) {
  return names.get(name ?? "") ?? name;
}
/** The last part of a directory. @param {string} [cwd] */
export function folder(cwd) {
  return cwd?.split("/").filter(Boolean).at(-1);
}
/** @param {State} state @param {string} id */
export function title(state, id) {
  return id === "main"
    ? tr("Console")
    : (state.subjects.find((s) => s.id === id)?.title ?? tr("Subject"));
}
/** @param {State} state @param {string} id */
export function known(state, id) {
  return id === "main" || state.subjects.some((s) => s.id === id);
}
/** @param {State} state @param {string} id */
export function active(state, id) {
  return state.runs.find(
    (r) =>
      r.subject === id &&
      !r.parent &&
      [
        "queued",
        "running",
        "delegated",
        "waiting_quota",
        "waiting",
        "uncertain",
      ].includes(r.status),
  );
}
/** @param {State} state @param {Run} [parent] @returns {Run[]} */
export function jobs(state, parent) {
  if (!parent || parent.parent) return [];
  const selected = parent.group?.jobs;
  const byId = new Map(
    state.runs
      .filter((r) => r.subject === parent.subject && r.parent === parent.id)
      .map((r) => [r.id, r]),
  );
  if (selected) return selected.flatMap((id) => byId.get(id) ?? []);
  const job = byId.get(parent.child ?? "");
  return job && (parent.status === "delegated" || job.status === "uncertain")
    ? [job]
    : [];
}
/**
 * @param {State} state
 * @param {Run} run
 * @param {string} action
 * @param {string} [text]
 * @returns {[path: string, body: object] | undefined}
 */
export function jobAction(state, run, action, text) {
  const parent = active(state, run.subject);
  if (
    !run.member ||
    run.cancel ||
    !parent ||
    parent.cancel ||
    parent.id !== run.parent ||
    !parent.group?.jobs.includes(run.id) ||
    !state.features?.jobs?.includes(action) ||
    run.member.review
  )
    return;
  if (
    action === "redirect" &&
    (parent.status === "delegated" ||
      (parent.status === "running" &&
        parent.group.reviewing &&
        parent.group.reviewing === parent.child &&
        parent.group.reviewing !== run.id)) &&
    parent.attempt &&
    run.status === "running" &&
    run.attempt &&
    run.canDirectJob
  )
    return [
      "subjects/" + run.subject + "/send",
      redirectBody(text, parent, run.id, run.attempt),
    ];
  const guard = {
    expectedParent: run.parent,
    expectedStatus: run.status,
    expectedAttempt: run.attempt ?? null,
    expectedRevision: run.member.revision ?? 0,
  };
  if (action === "amend" && run.canAmend && run.status === "queued")
    return ["runs/" + run.id + "/amend", { ...guard, text }];
  if (
    action === "cancel" &&
    ["queued", "running", "waiting_quota"].includes(run.status)
  )
    return ["runs/" + run.id + "/cancel", guard];
}
/** @param {State} state */
export function working(state) {
  const blocked = new Set(
    state.runs
      .filter(
        (r) =>
          ["waiting", "uncertain", "waiting_quota"].includes(r.status) ||
          (r.status === "queued" &&
            (r.slotWait || r.member?.blocked || r.blockedBy?.length)),
      )
      .map((r) => r.subject),
  );
  return state.runs.filter(
    (r) =>
      !r.parent &&
      (r.group
        ? r.status === "running" ||
          jobs(state, r).some((j) => j.status === "running") ||
          (r.status === "delegated" && !blocked.has(r.subject))
        : ["running", "delegated"].includes(r.status) &&
          !blocked.has(r.subject)),
  );
}
/**
 * @param {State} state
 * @returns {[needs: Notice[], unread: Notice[], running: Run[]]}
 */
export function attention(state) {
  const items = state.inbox.filter((i) => !i.muted);
  return [
    items.filter((i) => i.needs),
    items.filter((i) => !i.needs),
    working(state),
  ];
}
/** @param {Run} [run] @returns {run is Run & { attempt: string }} */
function activeArchitect(run) {
  return (
    run?.status === "running" &&
    !run.parent &&
    !run.cancel &&
    run.ended == null &&
    typeof run.attempt === "string" &&
    !!run.attempt
  );
}
/** @param {Run} [run] @returns {run is Run & { attempt: string }} */
export function inputClosed(run) {
  return activeArchitect(run) && run.inputClosed === true;
}
/** @param {Run} [run] */
export function waitingForClientExit(run) {
  return (
    inputClosed(run) &&
    (run.canStopAndSend === true ||
      run.stoppingForInput === true ||
      run.endingForInput === true)
  );
}
/** @param {Run} [run] */
export function backgroundCommands(run) {
  const count = run?.activity?.backgroundCommands;
  if (
    activeArchitect(run) &&
    !run.activity?.gap &&
    Number.isSafeInteger(count) &&
    count > 0 &&
    count <= 16
  )
    return count;
}
/** @param {Run} [run] */
export function quietReview(run) {
  const notice = run?.quietReview;
  if (
    activeArchitect(run) &&
    notice?.attempt === run.attempt &&
    notice.subject === run.subject &&
    typeof notice.id === "string" &&
    typeof notice.text === "string"
  )
    return notice;
}
/** @param {State} state @param {Run} [run] @returns {string[]} */
export function modes(state, run) {
  if (
    !run?.attempt ||
    run.cancel ||
    !(run.status === "running" || run.queueAfterReview)
  )
    return [];
  const allowed = (state.features?.send ?? []).filter(
    (m) =>
      m === "queue" ||
      (m === "interrupt" &&
        ((!run.inputClosed && run.canInterrupt) ||
          (run.status === "delegated" && run.directionTarget?.attempt))),
  );
  if (
    run.status === "running" &&
    run.inputClosed &&
    !run.stoppingForInput &&
    !run.endingForInput &&
    allowed.includes("queue")
  ) {
    // Prefer a proven stop. Ending the turn can also stop unfinished work.
    if (run.canStopAndSend) allowed.unshift("stopAndSend");
    else if (run.canEndAndSend) allowed.unshift("endAndSend");
  }
  return allowed;
}
// Held turns keep their delivery order in the snapshot. Only the first can
// run next when the user ends the current turn without a new message.
/** @param {State} state @param {Run} [run] */
export function releasable(state, run) {
  if (
    !inputClosed(run) ||
    run.canEndAndSend !== true ||
    run.stoppingForInput ||
    run.endingForInput ||
    !state.features?.send?.includes("queue")
  )
    return;
  const held = new Set(
    state.inputs.filter((i) => i.status === "held").map((i) => i.id),
  );
  return state.entries.find(
    (e) =>
      e.subject === run.subject &&
      e.run === run.id &&
      held.has(e.inputId ?? ""),
  )?.inputId;
}
/**
 * @param {string | undefined} text
 * @param {Run} parent
 * @param {string} expectedJob
 * @param {string} [expectedJobAttempt]
 */
function redirectBody(text, parent, expectedJob, expectedJobAttempt) {
  return {
    text,
    mode: "redirect",
    expectedRun: parent.id,
    expectedAttempt: parent.attempt,
    expectedJob,
    expectedJobAttempt,
  };
}
/**
 * @param {string | undefined} text
 * @param {string | undefined} mode Without one the message needs no run.
 * @param {Run} run
 * @returns {{ text?: string, mode?: string, expectedRun?: string, expectedAttempt?: string, expectedJob?: string, expectedJobAttempt?: string }}
 */
export function sendBody(text, mode, run) {
  if (!mode) return { text };
  const bound = {
    text,
    mode,
    expectedRun: run.id,
    expectedAttempt: run.attempt,
  };
  const target = run.directionTarget;
  if (mode === "interrupt" && run.status === "delegated" && target)
    return redirectBody(text, run, target.job, target.attempt);
  return bound;
}
/** @param {Run} [run] */
function segments(run) {
  const line = run?.interruptTimeline;
  return !run?.parent &&
    run?.attempt &&
    line?.attempt === run.attempt &&
    Array.isArray(line.segments)
    ? line.segments
    : [];
}
/** @param {Run} run @returns {{ id: string, started?: number, ended?: number }} */
export function command(run) {
  const current = segments(run).at(-1);
  if (!current || !Number.isSafeInteger(current.started)) return run;
  const { answeredAt, preview } = run.interruptTimeline ?? {};
  const answered =
    preview && preview.id === current.id ? preview.at : answeredAt;
  return {
    id: current.id || run.id,
    started: current.started,
    ended: answered ?? run.ended,
  };
}
/** @param {Run} run @param {number} index */
function previous(run, index) {
  const parts = segments(run);
  const before = index === 0 ? run : parts[index - 1],
    after = parts[index];
  if (
    !before?.id ||
    !after ||
    before.started === undefined ||
    !Number.isSafeInteger(before.started) ||
    !Number.isSafeInteger(after.started)
  )
    return;
  return {
    id: "previous:" + run.id + ":" + before.id,
    previous: {
      actor: run.architect,
      id: before.id,
      superseded: after.superseded === true,
      elapsed: Math.max(0, after.started - before.started),
    },
  };
}
/** @param {Run} run */
function progressRow(run) {
  const current = command(run);
  return {
    id: "progress:" + run.id + (current === run ? "" : ":" + current.id),
    progress: run,
  };
}
// A turn refers to the same snapshot's entries. Keep IDs on the original
// rows so opening a reply and acknowledging it never depend on its title.
/** @param {State} state @param {Set<string | null>} toggles */
function consoleMessages(state, toggles) {
  const prompts = new Map(),
    originals = new Map();
  for (const e of state.entries) {
    if (e.subject !== "main") {
      if (e.id) originals.set(e.id, e);
    } else if (e.role === "You" && e.run && !prompts.has(e.run))
      prompts.set(e.run, e);
  }
  /** @type {Row[]} */
  const rows = [];
  for (const turn of state.timeline ?? []) {
    const x = state.exchanges[turn.exchange ?? -1],
      target = state.entries[turn.target ?? -1],
      run = state.runs[turn.run ?? -1];
    const key = x
      ? "exchange:" + x.id
      : target?.id
        ? "entry:" + target.id
        : null;
    const folded = !!key && (!x && !!target) !== toggles.has(key);
    const group = { turn: key, folded };
    const project = target?.subject ?? x?.subject;
    if (x) {
      const prompt = prompts.get(x.id);
      rows.push({
        ...prompt,
        ...group,
        first: true,
        id: prompt?.id ?? x.id,
        role: "You",
        text: x.text,
        inputId: x.inputId,
        stage:
          x.kind && ["failed", "interrupted"].includes(x.kind)
            ? x.kind
            : x.status,
        link: project,
        source: target?.id,
      });
      if (!turn.entries.length && x.answer && !x.inputId)
        rows.push({
          ...group,
          id: "answer:" + x.id,
          role: "Console",
          text: x.answer,
          link: project,
          source: target?.id,
        });
    }
    for (const i of turn.entries) {
      const e = state.entries[i];
      if (!e) continue;
      const original = originals.get(e.id);
      const match =
        original &&
        original.run === e.run &&
        original.text === e.text &&
        (!project || project === original.subject);
      const source = match ? original : target;
      rows.push({
        ...e,
        ...group,
        first: !x && i === turn.target,
        link: source?.subject ?? project,
        source: source?.id,
        mirror: e.subject === "main" && !!match,
      });
    }
    if (turn.previous) {
      const old = previous(
        state.runs[turn.previous.run],
        turn.previous.segment,
      );
      if (old) rows.push({ ...group, ...old });
    }
    if (run && !run.parent) rows.push({ ...group, ...progressRow(run) });
  }
  return rows;
}
/** @param {State} state @param {string} id @param {Entry[]} entries */
function projectMessages(state, id, entries) {
  if (!state.runs) return entries;
  const live = active(state, id);
  const runs = new Map(
    state.runs
      .filter((r) => r.subject === id && (r === live || segments(r).length))
      .map((r) => [r.id, r]),
  );
  if (!runs.size) return entries;
  /** @type {Row[]} */
  const rows = [];
  /** @type {Row[]} */
  const queued = [];
  const held = new Set(
    (state.inputs ?? []).filter((i) => i.status === "held").map((i) => i.id),
  );
  let placed = false;
  for (const entry of entries) {
    const run = runs.get(entry.run ?? "");
    if (live && run === live && held.has(entry.inputId ?? "")) {
      queued.push(entry);
      continue;
    }
    const parts = segments(run);
    const index =
      entry.role === "You" && entry.inputId
        ? parts.findIndex((s) => s.id === entry.inputId)
        : -1;
    if (run && index >= 0) {
      const old = previous(run, index);
      if (old) rows.push(old);
    }
    rows.push(entry);
    if (
      run &&
      index >= 0 &&
      index === parts.length - 1 &&
      (run !== live || !placed)
    ) {
      rows.push(progressRow(run));
      if (run === live) placed = true;
    }
  }
  if (live && !placed) rows.push(progressRow(live));
  return rows.concat(queued);
}
/**
 * @param {State} state
 * @param {string} id
 * @param {Set<string | null>} [toggles] Turns folded differently than usual.
 * @returns {Row[]}
 */
export function messages(state, id, toggles = new Set()) {
  if (id === "main" && Array.isArray(state.timeline))
    return consoleMessages(state, toggles);
  const entries = state.entries.filter((e) => e.subject === id);
  if (id !== "main") return projectMessages(state, id, entries);
  /** @typedef {{ x: State["exchanges"][number], prompt?: Entry, replies: Entry[], after: Entry[] }} Group */
  const byId = new Map(
    state.exchanges.map((x) => [
      x.id,
      /** @type {Group} */ ({ x, replies: [], after: [] }),
    ]),
  );
  /** @type {Row[]} */
  const head = [];
  let after = head;
  for (const entry of entries) {
    const group = byId.get(entry.run ?? "");
    if (!group) after.push(entry);
    else if (entry.role === "You") {
      group.prompt = entry;
      after = group.after;
    } else group.replies.push(entry);
  }
  return head.concat(
    [...byId.values()].flatMap(({ x, prompt, replies, after }) => [
      {
        ...prompt,
        id: prompt?.id ?? x.id,
        role: "You",
        text: x.text,
        inputId: x.inputId,
        stage: x.status,
      },
      ...(replies.length
        ? replies
        : x.answer
          ? [{ role: "Console", text: x.answer }]
          : []
      ).map((e) => ({ ...e, link: x.subject })),
      ...after,
    ]),
  );
}
/** @param {number} ms */
export function duration(ms) {
  let s = Math.max(0, Math.floor(ms / 1000));
  /** @type {[number, string][]} */
  const units = [
    [86400, "d"],
    [3600, "h"],
    [60, "m"],
    [1, "s"],
  ];
  return units
    .map(([unit, label]) => {
      const n = Math.floor(s / unit);
      s %= unit;
      return n || unit === 1 ? n + label : "";
    })
    .filter(Boolean)
    .join(" ");
}
/** @param {{ type?: string, unit?: string, total?: number, remaining?: number }} item */
export function remaining({ type, unit = "", total = 0, remaining }) {
  if (
    type === "subscription" &&
    ["USD", "CNY"].includes(unit) &&
    total > 0 &&
    remaining !== undefined &&
    remaining >= 0 &&
    remaining < 0.005
  )
    return 0;
  return remaining;
}

/**
 * @param {Run} run
 * @returns {{ label: string, ms: number, partial?: boolean, since?: number }[]}
 */
export function timeRows(run) {
  const rows = [],
    a = run.activity,
    t = a?.timing,
    live = run.status === "running" && !run.ended;
  if (t) {
    const since = live && !a.gap ? a.lastActivityAt : undefined;
    rows.push(
      {
        label: "Model time",
        ms: t.modelMs,
        partial: a.gap,
        since: !a.current && a.requestStartedAt ? since : undefined,
      },
      {
        label: "Tool time",
        ms: t.toolMs,
        partial: a.gap,
        since: a.current ? since : undefined,
      },
    );
  }
  const q =
    run.status === "waiting_quota" && !run.quotaWait?.selector
      ? run.quotaWait?.since
      : undefined;
  if (q || run.quotaWaitMs)
    rows.push({ label: "Quota wait", ms: run.quotaWaitMs || 0, since: q });
  const s = run.supervision;
  if (s?.attempt && s.attempt === run.attempt && s.quietThreshold) {
    const ms =
      (s.excessMs || 0) +
      (run.ended ? Math.max(0, run.ended - s.quietThreshold) : 0);
    if (live || ms)
      rows.push({
        label: "Beyond idle limit",
        ms,
        since: live ? s.quietThreshold : undefined,
      });
  }
  return rows;
}
// Keep direct inbox targets separate from the set of executing subjects.
// A waiting turn is reachable even if its notice was muted.
/** @param {State} state */
export function workspaceGroups(state) {
  const [needs, unread, running] = attention(state);
  const busy = new Set(running.map((r) => r.subject));
  const pending = new Set(needs.map((i) => i.subject));
  const waiting = new Map();
  for (const r of state.runs) {
    if (
      r.parent ||
      busy.has(r.subject) ||
      ![
        "waiting",
        "waiting_quota",
        "uncertain",
        "queued",
        "delegated",
      ].includes(r.status)
    )
      continue;
    waiting.set(r.subject, r);
  }
  const inbox = [...needs, ...unread];
  const linked = new Set(inbox.map((i) => i.subject));
  const idle = state.subjects
    .filter((s) => !busy.has(s.id) && !waiting.has(s.id) && !linked.has(s.id))
    .reverse();
  return {
    inbox,
    needs,
    unread,
    running: [...running].reverse(),
    waiting: [...waiting.values()]
      .filter((r) => !pending.has(r.subject))
      .reverse(),
    idle,
  };
}
