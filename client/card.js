// A turn as a conversation shows it: a card while it goes on, one line once it
// is over or folded. Everything else about it is in the details, see
// `activity.js`.
import { review } from "./job.js";
import { flatten } from "./markdown.js";
import {
  agentName,
  backgroundCommands,
  finished,
  inputClosed,
  jobs,
  quietReview,
} from "./model.js";
import { published, subagents, takeover } from "./progress.js";
import {
  actions,
  actor,
  counts,
  head,
  mark,
  preview,
  reason,
  status,
} from "./run.js";
import { excerpt, number, tr } from "./text.js";

/**
 * @typedef {import("./snapshot.js").State} State
 * @typedef {import("./snapshot.js").Run} Run
 * @typedef {import("./progress.js").Mark} Mark
 * @typedef {import("./run.js").Head} Head
 * @typedef {{ ms?: number, since?: number }} Clock
 *
 * The attempt whose details a press opens.
 * @typedef {{ run: string, attempt?: string }} Target
 */
/**
 * The conversation that a press on a turn leads to. Nothing if the turn stands
 * in its own conversation, where the press opens its details instead.
 * @param {State} state
 * @param {string} here The conversation that shows the turn
 * @param {Target} target
 * @returns {string | undefined}
 */
export function leads(state, here, { run }) {
  const subject = state.runs.find((r) => r.id === run)?.subject;
  return subject === here ? undefined : subject;
}

/**
 * A line that keeps its place in the card. It has no text while there is
 * nothing to say, and the client keeps its room.
 * @typedef {object} CardLine
 * @property {"update" | "step"} key
 * @property {string} text
 * @property {import("./markdown.js").Node[]} [nodes] The text with its emphasis
 * @property {"amber" | "muted"} [tone] Amber if it says why the run waits
 * @property {number} [at] Show how long ago this was
 * @property {number} [since] Show how long this has been going on
 */
/**
 * A subagent or a job.
 * @typedef {object} CardRow
 * @property {string} key
 * @property {Mark} mark
 * @property {string} name
 * @property {string} detail Its tokens, or its worker and state
 * @property {string} label Everything, for a screen reader
 * @property {Clock} [clock]
 * @property {CardLine} [step] What a running job does
 * @property {Target} [open] Set for a job
 */
/**
 * @typedef {object} CardPart
 * @property {string} [label]
 * @property {CardRow[]} rows
 * @property {string} [more] What the details add
 */
/**
 * @typedef {object} Card
 * @property {Head} head
 * @property {Target} open
 * @property {CardLine[]} lines
 * @property {CardPart} [subagents]
 * @property {CardPart} [jobs]
 * @property {{ label: string, text: string }} [preview] Markdown
 * @property {(import("./run.js").Action & { run: string })[]} actions What
 *   needs a decision of the user. The details stop and redirect.
 * @property {number} [until] A caption expires then. Read the card again.
 */
/**
 * A turn in one line.
 * @typedef {object} Outcome
 * @property {Head} head
 * @property {Target} open
 * @property {string} [jobs] How many it had
 * @property {string} [reason] Why it waits or failed
 */

/** Lines of a card. The details show the rest. */
const SUBAGENTS = 4;
const JOBS = 6;

/** @param {Run} run @returns {Target} */
const target = ({ id, attempt }) => ({ run: id, attempt });

/** @param {number} count */
const more = (count) =>
  count > 0
    ? tr("+{count} more").replace("{count}", () => number(count))
    : undefined;

/** @param {State} state @param {Run} run @param {number} now @returns {CardLine} */
function step(state, run, now) {
  /** @type {(text?: string, rest?: Partial<CardLine>) => CardLine} */
  const line = (text = "", rest) => ({ key: "step", text, ...rest });
  if (["waiting", "alert"].includes(mark(run, now)))
    return line(reason(state, run, now), { tone: "amber" });
  const quiet = quietReview(run);
  if (quiet)
    return line(tr("Quiet") + " · " + excerpt(quiet.text, flatten), {
      tone: "amber",
    });
  const ending = takeover(run);
  if (ending) return line(ending);
  if (run.status === "delegated")
    return line(
      [jobCount(state, run), counts(run)].filter(Boolean).join(" · "),
    );
  if (run.status !== "running" || run.ended != null) return line();
  const { current, requestStartedAt } = run.activity ?? {};
  if (current)
    return line(
      current.tool === "subagent"
        ? tr("Subagent call")
        : excerpt(current.label || current.tool),
      { since: current.at },
    );
  const background = backgroundCommands(run);
  if (background)
    return line(tr("Background commands") + " " + number(background));
  if (requestStartedAt)
    return line(tr("Waiting for model"), { since: requestStartedAt });
  return line(inputClosed(run) ? tr("Input closed") : undefined);
}

/** @param {Run} run @returns {CardLine} */
function update(run) {
  const text = published(run);
  return text
    ? { key: "update", ...text, at: run.activity?.latest?.at }
    : { key: "update", text: tr("No update yet"), tone: "muted" };
}

/** @param {Run} run @param {ReturnType<typeof subagents>} all @returns {CardPart | undefined} */
function helpers(run, all) {
  if (!all || run.status !== "running" || run.ended != null) return;
  // Those at work stay on the card. All of them keep their order.
  const shown = new Set(
    [
      ...all.rows.filter((row) => row.mark === "running"),
      ...all.rows.filter((row) => row.mark !== "running"),
    ].slice(0, SUBAGENTS),
  );
  return {
    label: [all.total, all.running, all.previous?.label]
      .filter(Boolean)
      .join(" · "),
    rows: all.rows
      .filter((row) => shown.has(row))
      .map(({ key, mark, text, tokens, accessible }) => ({
        key,
        mark,
        name: text,
        detail: tokens,
        label: [mark === "running" && tr("Running"), accessible]
          .filter(Boolean)
          .join(" · "),
      })),
    more: more(all.rows.length - shown.size),
  };
}

/** @param {State} state @param {Run} run @param {number} now @returns {CardRow} */
function job(state, run, now) {
  const { mark, clock } = head(run, "", now);
  const name = run.member?.name || run.category || tr("Executor");
  const detail = [
    run.executor && agentName(run.executor),
    (run.status === "completed" && review(run)) || status(run, now),
  ]
    .filter(Boolean)
    .join(" · ");
  const doing =
    run.status === "running" && !run.cancel ? step(state, run, now) : undefined;
  return {
    key: run.id,
    mark,
    name,
    detail,
    label: [name, detail, doing?.text].filter(Boolean).join(" · "),
    clock: clock && { ms: clock.ms, since: clock.since },
    step: doing,
    open: target(run),
  };
}

/** @param {CardRow} row */
const rank = ({ mark }) =>
  mark === "running" ? 0 : mark === "waiting" || mark === "alert" ? 1 : 2;

/**
 * The jobs of a turn: those at work, then those that wait, then the rest.
 * @param {State} state
 * @param {Run} run
 * @param {number} now
 * @param {number} [limit]
 * @returns {CardPart | undefined}
 */
export function batch(state, run, now, limit = Infinity) {
  const rows = jobs(state, run)
    .map((run) => job(state, run, now))
    .sort((a, b) => rank(a) - rank(b));
  if (!rows.length) return;
  return { rows: rows.slice(0, limit), more: more(rows.length - limit) };
}

/** @param {State} state @param {Run} run */
function jobCount(state, run) {
  const count = finished(run)
    ? state.runs.filter((r) => r.parent === run.id).length
    : jobs(state, run).length;
  return count ? tr("Jobs") + " " + number(count) : undefined;
}

/**
 * The card of a turn that is not over.
 * @param {State} state
 * @param {Run} run
 * @returns {Card}
 */
export function card(state, run, now = Date.now()) {
  const all = subagents(run, now);
  const lost = jobs(state, run).filter((job) => job.status === "uncertain");
  return {
    head: head(run, agentName(actor(state, run)), now),
    open: target(run),
    lines: [update(run), step(state, run, now)],
    subagents: helpers(run, all),
    jobs: batch(state, run, now, JOBS),
    preview: preview(run),
    actions: [run, ...lost].flatMap((of) =>
      actions(state, of)
        .filter((action) => action.key === "resolve")
        .map((action) => ({
          ...action,
          label: of.member
            ? action.label + " · " + of.member.name
            : action.label,
          run: of.id,
        })),
    ),
    until: all?.until,
  };
}

/**
 * The line of a turn that is over or folded.
 * @param {State} state
 * @param {Run} run
 * @returns {Outcome}
 */
export function outcome(state, run, now = Date.now()) {
  return {
    head: head(run, agentName(actor(state, run)), now),
    open: target(run),
    jobs: jobCount(state, run),
    reason: reason(state, run, now),
  };
}
