import { unanswered } from "./live.js";
import { tr } from "./text.js";

// Read a snapshot without a page. Every function takes the state it needs.

/**
 * @typedef {import("./snapshot.js").State} State
 * @typedef {import("./snapshot.js").Subject} Subject
 * @typedef {import("./snapshot.js").Entry} Entry
 * @typedef {import("./snapshot.js").Notice} Notice
 * @typedef {import("./snapshot.js").Run} Run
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
 * @property {boolean} [preview] A complete public reply awaiting settlement.
 * @property {boolean} [passed] The console's note that it passed the request
 *   on. The turn shows the work itself.
 * @property {{ actor?: string, id: string, superseded: boolean, elapsed: number }} [previous]
 * @property {Run} [progress]
 * @property {string} [work] The exchange that the console is working on, or
 *   the message that starts a turn.
 * @property {string} [actor] Who works on it, if it is not the console.
 * @property {string} [stands] The row whose place this one takes.
 * @property {import("./draft.js").Message["status"]} [sending] Of a message
 *   that the daemon has not confirmed. See pending.js.
 * @property {string} [request] Its ID.
 * @property {string} [note] How far it got.
 * @property {boolean} [plain] No line follows below it, so the note takes no
 *   room.
 */

const names = new Map([
  ["claude", "Claude"],
  ["codex", "Codex"],
  ["agy", "AGY"],
]);
/**
 * The product name of an architect adapter. Other names stay as they are.
 * @template {string | undefined} T
 * @param {T} [name]
 * @returns {T | string}
 */
export function agentName(name) {
  return names.get(name ?? "") ?? /** @type {T} */ (name);
}
/** The last part of a directory. @param {string} [cwd] */
export function folder(cwd) {
  return cwd?.split("/").filter(Boolean).at(-1);
}
/**
 * The selected level for this architect. A preference for a previous
 * architect does not follow a handoff to a different one.
 * @param {State} state
 * @param {Subject} [subject]
 */
export function reasoningLevel(state, subject) {
  if (!subject?.adapter) return;
  if (subject.effortPreference?.adapter === subject.adapter)
    return subject.effortPreference.level;
  return state.profiles?.find((p) => p.adapter === subject.adapter)?.effort;
}
/** @param {number} [peers] */
export function workspaceLabel(peers = 0) {
  return peers > 0 ? tr("Other active sessions") + " " + peers : undefined;
}
/** @param {State} state @param {string} id */
export function title(state, id) {
  return id === "main"
    ? tr("Console")
    : (state.subjects?.find((s) => s.id === id)?.title ?? tr("Subject"));
}
/** @param {State} state @param {string} id */
export function known(state, id) {
  return id === "main" || state.subjects.some((s) => s.id === id);
}
const unsettled = [
  "queued",
  "running",
  "delegated",
  "waiting_quota",
  "waiting",
  "uncertain",
];
/** Whether nothing more happens to a run. @param {Run} run */
export function finished(run) {
  return ["completed", "cancelled", "failed"].includes(run.status);
}
/** @param {State} state @param {string} id */
export function active(state, id) {
  return state.runs.find(
    (r) => r.subject === id && !r.parent && unsettled.includes(r.status),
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
/** The turns that have begun or wait to, but do not work. @param {State} state */
export function waitingRuns(state) {
  const busy = new Set(working(state));
  return state.runs.filter(
    (r) => !r.parent && unsettled.includes(r.status) && !busy.has(r),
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
    count !== undefined &&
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
/** Public text from the current command only. @param {Run} run */
export function replyPreview(run) {
  if (run.status !== "running" || run.parent || run.cancel || !run.attempt)
    return;
  const latest = run.interruptTimeline?.preview;
  if (latest?.id && latest.text && segments(run).at(-1)?.id === latest.id)
    return latest;
  const reply = run.interimReply;
  if (reply?.attempt === run.attempt && reply.text)
    return /** @type {import("./snapshot.js").ReplyPreview} */ (reply);
}
/**
 * The address of a running turn's latest reply once the reply has its own
 * entry. Its text then comes with the entry only.
 * @param {Run} run
 */
export function postedReply(run) {
  const reply = run.interimReply;
  if (
    run.status === "running" &&
    !run.parent &&
    !run.cancel &&
    run.attempt &&
    reply?.attempt === run.attempt &&
    reply.text === undefined &&
    reply.readId
  )
    return { id: reply.readId, read: !!reply.read };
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
/**
 * What the console does until it answers, in the place of what comes of it.
 * @param {{ id: string, status: string }} exchange
 * @param {Entry} [prompt]
 */
const workRow = ({ id, status }, prompt) => ({
  id: "work:" + id,
  work: id,
  stage: status,
  at: prompt?.at,
});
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
    // The console has only passed this request on. A message to a running
    // turn has an input, and its note says how far it got. After an adoption
    // only the note tells which request was sent.
    const passed =
      x?.kind === "dispatch" &&
      !!x.run &&
      !x.inputId &&
      !x.previewsRequest &&
      (!!(run && !run.parent) ||
        !!turn.previous ||
        turn.entries.some((i) => {
          const e = state.entries[i];
          return !!e && e.run !== x.id;
        }));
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
          passed,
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
        passed:
          passed &&
          e.run === x.id &&
          !state.inbox.some((notice) => notice.id === e.id),
      });
    }
    if (turn.previous) {
      const old = previous(
        state.runs[turn.previous.run],
        turn.previous.segment,
      );
      if (old) rows.push({ ...group, ...old });
    }
    if (run && !run.parent)
      rows.push({
        ...group,
        ...progressRow(run),
        stands: x && workRow(x).id,
      });
    if (x && unanswered(x.status))
      rows.push({ ...group, ...workRow(x, prompts.get(x.id)) });
  }
  return rows;
}
/** @param {State} state @param {string} id @param {Entry[]} entries */
function projectMessages(state, id, entries) {
  if (!state.runs) return entries;
  const live = active(state, id);
  const runs = new Map(
    state.runs
      .filter((r) => r.subject === id && !r.parent)
      .map((r) => [r.id, r]),
  );
  if (!runs.size) return entries;
  // What came of a settled turn stands below its last message.
  /** @type {Map<string | undefined, Entry>} */
  const last = new Map(entries.map((e) => [e.run, e]));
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
    if (!run) continue;
    if (finished(run)) {
      if (last.get(run.id) === entry) rows.push(progressRow(run));
    } else if (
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
      ...(unanswered(x.status) ? [workRow(x, prompt)] : []),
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
/**
 * How long something is over, in one unit. It changes less often than a
 * running time, so a line that shows it stays calm.
 * @param {number} ms
 */
export function age(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const [unit, label] =
    s >= 86400
      ? [86400, "d"]
      : s >= 3600
        ? [3600, "h"]
        : s >= 60
          ? [60, "m"]
          : [1, "s"];
  return Math.floor(s / Number(unit)) + label + " " + tr("ago");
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
  const idle = state.subjects
    .filter((s) => !busy.has(s.id) && !waiting.has(s.id))
    .reverse();
  return {
    inbox,
    needs,
    unread,
    running: [...running].reverse(),
    waiting: [...waiting.values()].reverse(),
    idle,
  };
}
