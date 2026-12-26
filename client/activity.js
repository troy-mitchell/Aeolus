import { batch } from "./card.js";
import { agentName, command, timeRows, title } from "./model.js";
import { job, serialLabel, workers } from "./job.js";
import {
  add,
  elapsed,
  live,
  milestone,
  subagents,
  toolCounts,
} from "./progress.js";
import {
  actions,
  actor,
  executorFacts,
  head,
  place,
  reason,
  status,
} from "./run.js";
import { identity } from "./appearance.js";
import { date, number, tr } from "./text.js";

/**
 * @typedef {import("./snapshot.js").Run} Run
 * @typedef {import("./snapshot.js").State} State
 * @typedef {import("./progress.js").Line} Line
 */
/**
 * The detail view of one attempt, from top to bottom. With a `notice` the
 * attempt is no longer current and nothing else is shown. The history below
 * comes from `activityHistory()`.
 * @typedef {object} Details
 * @property {import("./run.js").Head} head
 * @property {string} status The whole state in words
 * @property {string} [reason] Why it waits
 * @property {import("./appearance.js").Identity} [mark]
 * @property {ReturnType<typeof measurements>} readings
 * @property {string} [job] The name of a delegated job
 * @property {string} [category]
 * @property {string} [state] What else there is to say about the job
 * @property {string} [result] Markdown. It says why a failed run failed.
 * @property {{ label: string, text: string }} [evidence]
 * @property {Line[]} live
 * @property {import("./progress.js").Children} [children]
 * @property {import("./card.js").CardPart} [jobs]
 * @property {string} text The request
 * @property {Line[]} facts
 * @property {import("./run.js").Action[]} actions
 * @property {import("./transcript.js").Place} place Its conversation
 */
/**
 * @typedef {{
 *   kind: string, seq?: number, at?: number, tool?: string, label?: string,
 *   outcome?: string, error?: string, startedSeq?: number,
 * }} Entry
 * @typedef {object} History The response to a history request
 * @property {string} run
 * @property {string} [attempt]
 * @property {(Entry | null)[]} tail
 * @property {(import("./snapshot.js").PublicLine | null)[]} [notes]
 * @property {boolean} [notesTruncated]
 * @property {{ completed?: number, failed?: number, gap?: boolean }} [summary]
 */
/**
 * One event of the history. The architect's public updates have no `state`.
 * @typedef {object} Event
 * @property {string} key
 * @property {"progress" | "subagent" | "started" | "failed" | "completed" | "other"} kind
 * @property {string} time
 * @property {string} date
 * @property {string} text
 * @property {import("./markdown.js").Node[]} [nodes] The text with its emphasis
 * @property {string} [state]
 */

/**
 * Whether both refer to one attempt of a run.
 * @param {Run | undefined} a
 * @param {Run | undefined} b
 * @returns {boolean}
 */
export function sameAttempt(a, b) {
  return (
    !!a &&
    !!b &&
    a.id === b.id &&
    a.subject === b.subject &&
    a.parent === b.parent &&
    a.attempt === b.attempt
  );
}
/** @type {(a: Run, b: Run) => boolean} */
const sameCommand = (a, b) =>
  sameAttempt(a, b) && command(a).id === command(b).id;
const replaced = () => tr("Activity no longer matches this attempt");

/** What an attempt has taken and used so far. @param {Run} run @param {number} now */
function measured(run, now) {
  /** @type {Line[]} */
  const lines = timeRows(run).map(({ label, ms, since, partial }) => ({
    key: label,
    label: tr(label) + (partial ? tr(" (partial)") : ""),
    text: elapsed({ ms, since }, now),
    ms,
    since,
    // Supervision starts to count once the attempt has been quiet too long.
    after: label === "Beyond idle limit" && !ms ? since : undefined,
  }));
  const batch = workers(run);
  add(
    lines,
    "workers",
    batch && [batch.total, ...batch.notes.map((n) => n.text)].join(" · "),
  );
  if (run.group)
    add(lines, "open jobs", number(run.group.jobs.length), tr("Open jobs"));
  add(lines, "check", date(run.supervision?.checkAt, true), tr("Next check"));
  add(lines, "supervision", run.supervision?.reason);
  return lines;
}

/**
 * A short summary above the full facts. Keep the clock with the current
 * command. Activity counters belong to the attempt and can cover earlier
 * commands, so leave them with the facts after an interruption.
 * @param {Run} run
 */
function measurements(run) {
  const { id, started, ended } = command(run);
  const ticking = !ended && ["running", "delegated"].includes(run.status);
  const clock =
    started && Number.isSafeInteger(started) && started > 0
      ? ended && Number.isSafeInteger(ended) && ended >= started
        ? { ms: ended - started }
        : ticking
          ? { since: started }
          : undefined
      : undefined;
  const activity = run.activity;
  const partial = id !== run.id || activity?.gap;
  const { completed, failed, timing } = activity ?? {};
  const output = timing?.tokens?.output;
  const total =
    completed !== undefined &&
    failed !== undefined &&
    completed >= 0 &&
    failed >= 0 &&
    Number.isSafeInteger(completed) &&
    Number.isSafeInteger(failed)
      ? completed + failed
      : undefined;
  return {
    clock,
    calls:
      !partial && total !== undefined && Number.isSafeInteger(total)
        ? number(total)
        : undefined,
    tokens:
      !partial &&
      output !== undefined &&
      output >= 0 &&
      Number.isSafeInteger(output)
        ? number(output)
        : undefined,
  };
}

/**
 * @param {State} state The newest snapshot
 * @param {Run} shown The run as the user selected it
 * @returns {{ title: string, notice: string } | { title: string, notice?: undefined } & Details}
 */
export function details(state, shown, now = Date.now()) {
  const name = title(state, shown.subject);
  const run = state.runs.find((r) => r.id === shown.id);
  if (!run || !sameCommand(run, shown))
    return { title: name, notice: replaced() };
  const subject = state.subjects?.find((s) => s.id === run.subject);
  const member = job(run);
  const facts = [
    ...measured(run, now),
    ...(member?.facts ?? []),
    ...(run.parent ? executorFacts(run) : []),
  ];
  const limits = run.parallel?.limits;
  add(
    facts,
    "limits",
    limits &&
      [limits.global, limits.project, limits.account].map(number).join("/"),
    tr("Limits (global/project/account)"),
  );
  add(facts, "serial", serialLabel(run.serialReason), tr("Serial"));
  const { isolation } = run;
  add(
    facts,
    "isolation",
    member &&
      isolation &&
      isolation.branch + " · " + isolation.base.slice(0, 12),
    tr("Isolated worktree"),
  );
  // The input that the attempt works on, as the command line names it.
  add(facts, "input", command(run).id, tr("Run"));
  const top = head(run, agentName(actor(state, run)), now);
  const evidence = run.member?.evidence;
  return {
    title: name,
    head: top,
    mark: subject && identity(subject),
    readings: measurements(run),
    status: status(run, now),
    reason: top.mark === "waiting" ? reason(state, run, now) : undefined,
    job: member?.name,
    category: run.category,
    state: member?.state || undefined,
    result: run.result || undefined,
    evidence: evidence
      ? { label: tr("Review evidence"), text: evidence }
      : undefined,
    live: live(run, now),
    children: subagents(run, now),
    jobs: batch(state, run, now),
    text: run.text,
    facts,
    actions: actions(state, run),
    place: place(state, run),
  };
}

// Local seconds distinguish events in one minute. The daemon sequence
// still defines ordering, even when wall clocks move backwards.
const eventTime = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/**
 * @param {History} data
 * @param {Run} run
 * @returns {{ note?: string, events: Event[] }}
 */
function readHistory(data, run) {
  const tail = data.tail.slice(-40);
  /** @type {Set<number | undefined>} */
  const closed = new Set(tail.flatMap((e) => e?.startedSeq ?? []));
  /** @type {(Event & { seq: number })[]} */
  const events = [];
  /** @type {(e: Entry, shown: import("./progress.js").Update, state?: string) => void} */
  const push = (e, shown, state) => {
    const { at = 0, seq = 0 } = e;
    const known = Number.isSafeInteger(at) && at > 0 && at <= 8640000000000000;
    events.push({
      key: (state === undefined ? "update:" : "tool:") + seq,
      kind:
        state === undefined
          ? "progress"
          : e.outcome === "failed"
            ? "failed"
            : e.tool === "subagent"
              ? "subagent"
              : e.kind === "tool.started"
                ? "started"
                : e.outcome === "succeeded"
                  ? "completed"
                  : "other",
      seq,
      time: known ? eventTime.format(at) : "",
      date: known ? date(at, true) : "",
      ...shown,
      state,
    });
  };
  for (const e of tail) {
    if (!e || e.kind === "gap") continue;
    const started = e.kind === "tool.started";
    // Its end is listed, or the attempt is over and it never got one.
    if (started && (closed.has(e.seq) || run.status !== "running")) continue;
    push(
      e,
      {
        text:
          e.tool === "subagent"
            ? tr("Subagent call")
            : e.label || e.tool || e.kind,
      },
      started
        ? tr("Started")
        : e.outcome === "failed"
          ? tr("Failed")
          : e.outcome === "succeeded"
            ? tr("Completed")
            : e.error || e.outcome || "",
    );
  }
  if (!run.parent && Array.isArray(data.notes))
    for (const e of data.notes.slice(-40)) {
      const update = milestone(e);
      if (e && update && Number.isSafeInteger(e.seq)) push(e, update);
    }
  // The newest one stands first, below what the attempt does now.
  events.sort((a, b) => b.seq - a.seq);
  const partial =
    data.notesTruncated ||
    data.summary?.gap ||
    tail.some((e) => e?.kind === "gap");
  const empty = !events.length && !run.activity?.subagents?.items?.length;
  return {
    note: partial
      ? tr("Activity history truncated or incomplete")
      : empty
        ? tr("No activity")
        : undefined,
    events,
  };
}

/**
 * Follow the history of one attempt while its details are open. Call
 * `observe` with each snapshot. Send the request from `begin` and settle it
 * once with the response, or with nothing if it failed. A newer observation
 * discards the response, and `begin` then returns another request. Once the
 * attempt is replaced the view keeps only its notice.
 * @param {Run} run
 */
export function activityHistory(run) {
  /** @type {string | undefined} */
  let wanted;
  /** @type {string | undefined} */
  let reading;
  /** @type {string | undefined} */
  let settled;
  let failed = false;
  /** @type {{ notice?: string, tools?: Line, note?: string, events: Event[] }} */
  let view = { events: [] };
  const retire = () => {
    view = { notice: replaced(), events: [] };
  };
  /** @param {{ completed?: number, failed?: number }} [a] */
  const tools = (a) =>
    a
      ? { key: "tools", label: tr("Tool calls"), text: toolCounts(a) }
      : view.tools;
  return {
    view: () => view,
    /** @param {Run | undefined} latest */
    observe(latest) {
      if (view.notice) return;
      if (!latest || !sameCommand(run, latest)) return retire();
      const a = latest.activity;
      view = { ...view, tools: tools(a) };
      // Counters of subagents change often and are not part of the history.
      wanted = JSON.stringify([
        latest.status,
        a?.latest?.seq,
        a?.completed,
        a?.failed,
        a?.current,
        a?.operations,
        a?.retry,
        a?.gap,
      ]);
    },
    /** Read once more if the last request failed, for example offline. */
    again() {
      if (failed) settled = undefined;
    },
    /** @returns {string | undefined} The path to read */
    begin() {
      if (view.notice || reading || wanted === settled) return;
      reading = wanted;
      return "runs/" + run.id + "/activity";
    },
    /**
     * @param {History | undefined} data
     * @param {Run | undefined} latest The run in the newest snapshot
     */
    settle(data, latest) {
      const current = reading === wanted;
      reading = undefined;
      if (view.notice || !current) return;
      settled = wanted;
      failed = !data;
      if (data && (!latest || !sameCommand(run, latest))) return retire();
      if (
        !latest ||
        data?.run !== run.id ||
        data.attempt !== run.attempt ||
        !Array.isArray(data.tail)
      ) {
        const note = tr("Activity details unavailable");
        view = { tools: view.tools, note, events: [] };
        return;
      }
      view = {
        tools: tools(latest.activity ?? data.summary),
        ...readHistory(data, latest),
      };
    },
  };
}
