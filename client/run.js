import {
  agentName,
  backgroundCommands,
  command,
  inputClosed,
  replyPreview,
  title,
  waitingForClientExit,
} from "./model.js";
import { jobActions, stopping, waits, workers } from "./job.js";
import { flatten } from "./markdown.js";
import { add, clientRetry, elapsed, period } from "./progress.js";
import { date, excerpt, number, tr } from "./text.js";

/**
 * @typedef {import("./snapshot.js").State} State
 * @typedef {import("./snapshot.js").Run} Run
 * @typedef {import("./progress.js").Line} Line
 * @typedef {import("./progress.js").Mark} Mark
 * @typedef {{ path: string, body: object }} Request
 * @typedef {string | { title: string, text?: string }} Question
 * @typedef {object} Action
 * @property {string} key
 * @property {string} label
 * @property {boolean} [danger]
 * @property {Question} [confirm] Ask this before sending the request
 * @property {{ title: string, hint: string, limit: number }} [input]
 *   Ask for a message and add it with `withText()` from `job.js`
 * @property {import("./job.js").Recipient} [recipient]
 * @property {Request} request
 */
/**
 * @typedef {object} Head
 * @property {Mark} mark
 * @property {string} agent
 * @property {string} word The state in a word or two
 * @property {string} label The agent and the whole state, as the accessible name
 * @property {{ text: string, ms?: number, since?: number }} [clock]
 */

/**
 * @param {Run | undefined} run Undefined once the attempt was replaced
 * @returns {string}
 */
export function status(run, now = Date.now()) {
  if (!run) return tr("Unconfirmed");
  if (run.status === "failed" && run.interruption) return tr("Interrupted");
  if (run.cancel && ["running", "delegated"].includes(run.status))
    return tr("Cancelling");
  if (run.directing) return tr("Architect deciding");
  if (clientRetry(run, now)) return tr("Client quota wait");
  if (run.status === "queued") {
    if (run.blockedReason === "session") return tr("Waiting for session");
    if (run.blockedReason === "uncertain")
      return tr("Waiting for worker recovery");
  }
  if (run.status === "queued" || run.status === "waiting_quota") {
    const wait = waits(run.member?.blocked) ?? waits(run.slotWait);
    if (wait) return wait;
  }
  if (run.status === "queued") {
    if (run.blockedBy?.length) return waits("workspace") ?? "";
    if (run.reviewing ?? run.review) return tr("Review queued");
  }
  if (run.status === "waiting_quota") {
    if (run.quotaWait?.selector === "pending") return tr("Selecting executor");
    if (run.parent) return tr("Waiting for executor");
    if (run.quotaWait?.availability === "setup")
      return tr("Check architect sign-in and configuration");
    if (run.quotaWait?.availability === "unknown")
      return tr("Waiting for architect availability");
  }
  if (
    run.status === "running" &&
    run.externalWait?.attempt === run.attempt &&
    run.externalWait
  )
    return tr("Waiting externally");
  if (
    run.status === "running" &&
    !run.parent &&
    run.attempt &&
    (inputClosed(run) || run.interimReply?.attempt === run.attempt) &&
    backgroundCommands(run)
  )
    return tr("Background work");
  if (waitingForClientExit(run)) return tr("Waiting for client exit");
  if (run.status === "running" && (run.reviewing ?? run.review))
    return tr("Reviewing");
  return (
    {
      queued: tr("Queued"),
      running: tr("Running"),
      delegated: tr("Delegating"),
      waiting: tr("Waiting for reply"),
      waiting_quota: tr("Waiting for quota"),
      uncertain: run.clientAlive
        ? tr("Still running, connection lost")
        : tr("Needs review"),
      cancelled: tr("Cancelled"),
      failed: tr("Failed"),
      completed: tr("Completed"),
    }[run.status] || run.status
  );
}

/** The workers of a batch, and what its jobs wait for. @param {Run} run */
export function counts(run) {
  const { total, notes } = workers(run) ?? {};
  return [
    total,
    ...(notes ?? []).flatMap(({ key, text }) =>
      ["queued", "quota", "uncertain", "reviews"].includes(key) ? text : [],
    ),
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * Whether a turn with an attempt stands still for now.
 * @param {Run} run
 * @param {number} now
 */
function held(run, now) {
  const { running, queued, quota, uncertain } = run.parallel ?? {};
  return (
    !run.cancel &&
    !run.directing &&
    (!!clientRetry(run, now) ||
      !!externalWait(run) ||
      (run.status === "delegated" &&
        running === 0 &&
        !!(queued || quota || uncertain)))
  );
}

/** @param {Run | undefined} run @returns {Mark} */
export function mark(run, now = Date.now()) {
  switch (run?.status) {
    case "completed":
      return "done";
    case "cancelled":
      return "stopped";
    case "failed":
      return "failed";
    case "running":
    case "delegated":
      return held(run, now) ? "waiting" : "running";
    case "queued":
    case "waiting":
    case "waiting_quota":
      return "waiting";
    case "uncertain":
      return "alert";
  }
  return "unknown";
}

/** @param {Run | undefined} run @param {number} now */
function word(run, now) {
  if (run?.status === "queued") return tr("Queued");
  return mark(run, now) === "waiting" ? tr("Waiting") : status(run, now);
}

/** The first line that says something. @param {string} [text] */
function line(text = "") {
  for (const row of text.trim().split("\n", 20)) {
    const words = excerpt(row, flatten);
    if (words) return words;
  }
}

/**
 * Why a run does not go on, or why it failed. The state itself says enough
 * if there is nothing to add.
 * @param {State} state
 * @param {Run} run
 */
export function reason(state, run, now = Date.now()) {
  // The state already says that the client goes on without a connection.
  if (run.status === "uncertain" && run.clientAlive) return;
  if (run.status === "failed" || run.status === "uncertain")
    return line(run.result);
  if (mark(run, now) !== "waiting") return;
  const wait = externalWait(run);
  if (wait) return wait.reason + " · " + wait.deadline;
  const retry = clientRetry(run, now);
  if (retry)
    return [
      tr("Client retry at") + " " + date(retry, true),
      period(run.nativeQuotaWindowMinutes),
    ]
      .filter(Boolean)
      .join(" · ");
  if (run.status === "delegated") return counts(run);
  const label = status(run, now);
  if (label === word(run, now)) return;
  const check = date(run.quotaWait?.checkAt, true);
  return [
    label,
    ...(label === waits("workspace") ? blockers(state, run) : []),
    check && tr("Next quota check") + " " + check,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The conversations that a run waits for. @param {State} state @param {Run} run */
function blockers(state, run) {
  const names = (run.blockedBy ?? []).flatMap((id) => {
    const other = state.runs.find((r) => r.id === id);
    return other ? title(state, other.subject) : [];
  });
  return [...new Set(names)];
}

/**
 * The adapter or executor at work.
 * @param {State} state
 * @param {Run} run
 */
export function actor(state, run) {
  if (run.parent) return run.executor || tr("Executor");
  return (
    run.architect ||
    state.subjects?.find((s) => s.id === run.subject)?.adapter ||
    tr("Architect")
  );
}

/**
 * @param {Run | undefined} run Undefined once the attempt was replaced
 * @param {string} agent The name of `actor()`
 * @returns {Head}
 */
export function head(run, agent, now = Date.now()) {
  const { started, ended } = (run && command(run)) ?? {};
  const clock =
    started &&
    (ended ? { ms: Math.max(0, ended - started) } : { since: started });
  return {
    mark: mark(run, now),
    agent,
    word: word(run, now),
    label: agent + " · " + status(run, now),
    clock: clock ? { text: elapsed(clock, now), ...clock } : undefined,
  };
}

/**
 * How an executor was selected, why it stopped and what it consumed.
 * @param {Run} run
 */
export function executorFacts(run) {
  /** @type {Line[]} */
  const lines = [];
  const { modelId, effort } = run.executorTarget ?? {};
  add(lines, "model", modelId, tr("Model"));
  const tier = new Map([
    ["routine", tr("Routine")],
    ["standard", tr("Standard")],
    ["complex", tr("Complex")],
  ]).get(run.complexity ?? "");
  add(
    lines,
    "effort",
    [effort, tier].filter(Boolean).join(" · "),
    effort ? tr("Effort") : tr("Task complexity"),
  );
  add(lines, "follows", run.recoveryOf?.slice(0, 8), tr("Follows job"));
  const stop = run.interruption;
  if (stop) {
    const reason =
      stop.cause === "output_limit" ? tr("Output limit") : stop.cause;
    add(
      lines,
      "interrupted",
      [reason, stop.unknownEffects && tr("unknown effects")]
        .filter(Boolean)
        .join(" · "),
      tr("Interrupted"),
    );
    const action = new Map([
      ["review", tr("Architect review")],
      ["narrow", tr("Smaller checkpoint")],
      ["take_over", tr("Architect takeover")],
    ]).get(stop.recovery?.action ?? "");
    const change = new Map([
      ["changed", tr("Workspace changed")],
      ["unchanged", tr("No workspace change")],
      ["unknown", tr("Workspace comparison unavailable")],
    ]).get(stop.recovery?.change ?? "");
    if (action)
      add(lines, "recovery", [action, change].filter(Boolean).join(" · "));
  }
  const { gap, timing } = run.activity ?? {};
  if (!timing) return lines;
  /** @type {(key: string, label: string, value?: number) => void} */
  const count = (key, label, value) => {
    if (value !== undefined && Number.isSafeInteger(value) && value >= 0)
      add(lines, key, number(value) + " " + tr("tokens"), label);
  };
  const { tokens, lastUsage } = timing;
  if (gap) add(lines, "gap", tr("Activity incomplete · gap recorded"));
  count("context", tr("Context"), tokens?.context);
  count("cache", tr("Cache read"), tokens?.cacheRead);
  count("output", tr("Output"), tokens?.output);
  count("reasoning", tr("Reasoning used"), tokens?.reasoning);
  // A gap may hide the response these two numbers belong to.
  if (!gap) {
    count("last output", tr("Last response output"), lastUsage?.output);
    count(
      "last reasoning",
      tr("Last response reasoning"),
      lastUsage?.reasoning,
    );
  }
  return lines;
}

/** What a turn waits for outside of Aeolus. @param {Run} run */
export function externalWait(run) {
  const wait = run.externalWait;
  if (run.status === "running" && wait && wait.attempt === run.attempt)
    return { reason: wait.reason, deadline: date(wait.deadline, true) };
}

/**
 * Text the client has published before its turn settles.
 * @param {Run} run
 */
export function preview(run) {
  const reply = replyPreview(run);
  if (!reply) return;
  return {
    label: reply.truncated
      ? tr("Reply preview · truncated")
      : tr("Reply preview"),
    text: reply.text,
  };
}

/**
 * @param {State} state
 * @param {Run} run
 * @returns {Action | undefined}
 */
function runAction(state, run) {
  const expectedAttempt = run.attempt ?? null;
  if (run.status === "uncertain")
    return {
      key: "resolve",
      label: tr("Review interrupted run"),
      confirm: [
        run.result,
        ...(run.clientAlive
          ? [tr("The client is still running. Wait until it ends or stop it.")]
          : []),
        tr("Confirm only after all related processes have stopped."),
        tr("Confirming marks the run failed and releases the workspace."),
      ].join("\n"),
      request: {
        path: "runs/" + run.id + "/resolve",
        body: {
          confirmStopped: true,
          expectedAttempt,
          expectedIssue: run.issue ?? null,
        },
      },
    };
  if (
    !run.parent &&
    !run.cancel &&
    ["running", "waiting", "queued", "waiting_quota", "delegated"].includes(
      run.status,
    )
  )
    return {
      key: "cancel",
      label: tr("Stop task"),
      danger: true,
      confirm: stopping(title(state, run.subject), false, run.text),
      request: {
        path: "runs/" + run.id + "/cancel",
        body: { expectedAttempt, expectedStatus: run.status },
      },
    };
}

/**
 * What the user can do about an attempt. What stops it comes last, and a
 * client keeps that one apart.
 * @param {State} state
 * @param {Run} run
 * @returns {Action[]}
 */
export function actions(state, run) {
  const own = runAction(state, run);
  return [...jobActions(state, run), ...(own ? [own] : [])];
}

/**
 * What ends the turn that a conversation works on. Undefined for a turn that
 * already stops and for one that needs a review instead.
 * @param {State} state
 * @param {Run | undefined} run
 */
export function stop(state, run) {
  const action = run && runAction(state, run);
  return action?.key === "cancel" ? action : undefined;
}

/**
 * The conversation of a run, at the last request that its turn works on.
 * @param {State} state
 * @param {Run} run
 * @returns {import("./transcript.js").Place}
 */
export function place(state, run) {
  const { subject, id, parent = id } = run;
  const asked = state.entries.findLast(
    (e) => e.subject === subject && e.run === parent && e.role === "You",
  );
  return { id: subject, entry: asked?.id };
}
