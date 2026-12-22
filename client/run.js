import {
  backgroundCommands,
  command,
  inputClosed,
  timeRows,
  waitingForClientExit,
} from "./model.js";
import { job, workers } from "./job.js";
import { add, clientRetry, elapsed, live, subagents } from "./progress.js";
import { date, number, tr } from "./text.js";

/**
 * A run of the snapshot. Older daemons omit fields.
 * @typedef {{
 *   id: string, subject: string, status: string, text: string,
 *   attempt?: string, parent?: string, child?: string,
 *   architect?: string, executor?: string, category?: string,
 *   started?: number, ended?: number, result?: string,
 *   cancel?: boolean, issue?: string, activity?: Activity,
 *   review?: string, reviewing?: boolean, directing?: boolean,
 *   blockedBy?: string[], blockedReason?: string, slotWait?: string,
 *   takeover?: string, serialReason?: string, complexity?: string,
 *   recoveryOf?: string, nativeQuotaRetryAt?: number,
 *   nativeQuotaWindowMinutes?: number,
 *   quotaWait?: { since?: number, checkAt?: number, selector?: string },
 *   externalWait?: { attempt?: string, reason: string, deadline: number },
 *   supervision?: {
 *     attempt?: string, quietThreshold?: number, excessMs?: number,
 *     checkAt?: number, reason?: string,
 *   },
 *   interimReply?: { attempt: string, text: string, truncated?: boolean },
 *   interruptTimeline?: {
 *     attempt: string,
 *     segments: { id: string, started: number, superseded?: boolean }[],
 *     answeredAt?: number, preview?: { id: string, at: number, text: string },
 *   },
 *   interruption?: {
 *     cause: string, unknownEffects?: boolean,
 *     recovery?: { action: string, change?: string },
 *   },
 *   executorTarget?: { platform?: string, modelId?: string, effort?: string },
 *   parallel?: Parallel, group?: { jobs: string[], reviewing?: string },
 *   member?: Member, dependencies?: Dependency[],
 *   resourceHolders?: { resource: string, name?: string, job: string }[],
 *   isolation?: { state: string, branch: string, base: string },
 *   quietReview?: { id: string, subject: string, attempt: string, text: string },
 *   quotaWaitMs?: number, inputClosed?: boolean, queueAfterReview?: boolean,
 *   directionTarget?: { job: string, attempt?: string } | null,
 *   canAmend?: boolean, canDirectJob?: boolean, canInterrupt?: boolean,
 *   canStopAndSend?: boolean, stoppingForInput?: boolean,
 *   canEndAndSend?: boolean, endingForInput?: boolean,
 * }} Run
 * @typedef {{
 *   latest?: PublicLine, current?: { tool: string, label: string },
 *   operations?: number, completed?: number, failed?: number, gap?: boolean,
 *   retry?: string, requestStartedAt?: number, lastProgressAt?: number,
 *   subagents?: { items?: Subagent[], truncated?: boolean },
 *   lastActivityAt?: number, backgroundCommands?: number,
 *   timing?: {
 *     modelMs?: number, toolMs?: number, tokens?: Tokens, lastUsage?: Tokens,
 *   },
 * }} Activity
 * @typedef {{
 *   context?: number, cacheRead?: number, output?: number, reasoning?: number,
 * }} Tokens
 * @typedef {{
 *   kind: string, seq?: number, at?: number, text?: string, slot?: number,
 *   status?: string,
 * }} PublicLine
 * @typedef {{
 *   slot: number, status: string, role?: string, step?: string,
 *   tokens?: number, tools?: number, title?: string, action?: string,
 *   summary?: { text: string, at: number },
 *   progress?: { text: string, at: number },
 *   resumed?: boolean, previousSession?: boolean,
 * }} Subagent
 * @typedef {{
 *   limits?: { global: number, project: number, account: number },
 *   running: number, peak?: number, queued?: number, quota?: number,
 *   uncertain?: number, reviews?: number, consecutiveSerial?: number,
 *   serialReason?: string,
 * }} Parallel
 * @typedef {{
 *   name: string, revision?: number, verificationOnly?: boolean,
 *   blocked?: string, review?: string, evidence?: string, replaces?: string,
 *   resources?: string[],
 * }} Member
 * @typedef {{ id: string, name?: string, accepted?: boolean }} Dependency
 * @typedef {{
 *   runs: Run[],
 *   subjects?: { id: string, title?: string, adapter?: string, cwd?: string }[],
 *   features?: Record<string, string[] | undefined>,
 * }} State
 */
/**
 * @typedef {import("./progress.js").Line} Line
 * @typedef {{ path: string, body: object }} Request
 * @typedef {object} Action
 * @property {string} key
 * @property {string} label
 * @property {boolean} [danger]
 * @property {string} [confirm] Ask this before sending the request
 * @property {{ title: string, hint: string, limit: number }} [input]
 *   Ask for a message and add it with `withText()` from `job.js`
 * @property {Request} request
 */
/**
 * @typedef {object} Head
 * @property {string} agent
 * @property {string} status
 * @property {string} label Both of them, also as the accessible name
 * @property {{ text: string, ms?: number, since?: number }} [clock]
 */
/**
 * An activity card from top to bottom. A brief card has a head, `live` and
 * either `lines` or `workers`.
 * @typedef {object} Card
 * @property {Head} head
 * @property {import("./job.js").Workers} [workers]
 * @property {Line[]} live
 * @property {import("./progress.js").Children} [children]
 * @property {Line[]} facts
 * @property {import("./job.js").Job} [job]
 * @property {Line[]} lines
 * @property {{ label: string, text: string }} [preview] Markdown
 * @property {Action} [action]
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
    if (run.blockedBy?.length) return tr("Waiting for workspace");
  }
  if (run.status === "queued" || run.status === "waiting_quota") {
    if (run.slotWait === "account") return tr("Waiting for account slot");
    if (run.slotWait === "capacity") return tr("Waiting for worker slot");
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
      uncertain: tr("Needs review"),
      cancelled: tr("Cancelled"),
      failed: tr("Failed"),
      completed: tr("Completed"),
    }[run.status] || run.status
  );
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
 * @param {string} agent From `actor()`
 * @returns {Head}
 */
export function head(run, agent, now = Date.now()) {
  const label = status(run, now);
  const { started, ended } = (run && command(run)) ?? {};
  const clock =
    started &&
    (ended ? { ms: Math.max(0, ended - started) } : { since: started });
  return {
    agent,
    status: label,
    label: agent + " · " + label,
    clock: clock ? { text: elapsed(clock, now), ...clock } : undefined,
  };
}

/**
 * How an executor was selected and why it stopped. The details add what the
 * attempt consumed.
 * @param {Run} run
 */
export function executorFacts(run, details = false) {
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
  if (!details || !timing) return lines;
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

/** @param {Run} run */
function externalWait(run) {
  const wait = run.externalWait;
  if (run.status === "running" && wait && wait.attempt === run.attempt)
    return { reason: wait.reason, deadline: date(wait.deadline, true) };
}

/**
 * Text the client has published before its turn settles.
 * @param {Run} run
 */
function preview(run) {
  if (run.status !== "running" || run.cancel) return;
  const line = run.interruptTimeline,
    reply = run.interimReply;
  if (
    line?.attempt === run.attempt &&
    line?.preview?.text &&
    line.segments?.at(-1)?.id === line.preview.id
  )
    return { label: tr("Reply preview"), text: line.preview.text };
  if (run.attempt && reply?.attempt === run.attempt && reply.text)
    return {
      label: reply.truncated
        ? tr("Reply preview · truncated")
        : tr("Reply preview"),
      text: reply.text,
    };
}

/**
 * @param {Run} run
 * @returns {Action | undefined}
 */
function runAction(run) {
  const expectedAttempt = run.attempt ?? null;
  if (run.status === "uncertain")
    return {
      key: "resolve",
      label: tr("Review interrupted run"),
      confirm: [
        run.result,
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
      label: tr("Cancel run"),
      danger: true,
      confirm: tr("Cancel run") + "?",
      request: {
        path: "runs/" + run.id + "/cancel",
        body: { expectedAttempt, expectedStatus: run.status },
      },
    };
}

/**
 * @param {State} state
 * @param {Run} run
 * @returns {Card}
 */
export function card(state, run, brief = false, now = Date.now()) {
  const wait = externalWait(run);
  /** @type {Line[]} */
  const lines = [];
  const quotaCheck = date(run.quotaWait?.checkAt, true);
  const common = {
    head: head(run, actor(state, run), now),
    live: live(run, brief, now),
    lines,
  };
  if (brief) {
    const quota = run.status === "waiting_quota" && quotaCheck;
    if (wait) add(lines, "wait", wait.reason + " · " + wait.deadline);
    else if (quota) add(lines, "quota", tr("Next quota check") + " · " + quota);
    const delegated = !wait && run.status === "delegated";
    return {
      ...common,
      workers: delegated ? workers(run) : undefined,
      facts: [],
    };
  }
  const facts = run.parent ? executorFacts(run) : [];
  if (run.group)
    facts.push({
      key: "open jobs",
      label: tr("Open jobs"),
      text: number(run.group.jobs.length),
    });
  for (const { label, ms, since, partial } of timeRows(run))
    lines.push({
      key: label,
      label: tr(label) + (partial ? tr(" (partial)") : ""),
      text: elapsed({ ms, since }, now),
      ms,
      since,
      // Supervision starts to count once the attempt has been quiet too long.
      after: label === "Beyond idle limit" && !ms ? since : undefined,
    });
  const { completed = 0, failed = 0 } = run.activity ?? {};
  if (completed || failed)
    add(
      lines,
      "tools",
      number(completed + failed) + " · " + tr("Failed") + " " + number(failed),
      tr("Tool calls"),
    );
  add(lines, "wait", wait?.reason);
  add(lines, "deadline", wait?.deadline, tr("Deadline"));
  if (run.blockedBy?.length && !run.member?.blocked)
    add(lines, "workspace", tr("Waiting for workspace"));
  add(lines, "quota", quotaCheck, tr("Next quota check"));
  add(lines, "check", date(run.supervision?.checkAt, true), tr("Next check"));
  add(lines, "supervision", run.supervision?.reason);
  return {
    ...common,
    workers: workers(run),
    children: subagents(run, now),
    facts,
    job: run.member && job(state, run),
    preview: preview(run),
    action: runAction(run),
  };
}
