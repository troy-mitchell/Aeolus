import { agentName, jobAction, title } from "./model.js";
import { add } from "./progress.js";
import { flatten } from "./markdown.js";
import { excerpt, number, tr } from "./text.js";

/**
 * @typedef {import("./snapshot.js").Run} Run
 * @typedef {import("./run.js").Action} Action
 * @typedef {import("./progress.js").Line} Line
 */
/**
 * Worker counts of an architect turn.
 * @typedef {{ total: string, notes: Line[] }} Workers
 */
/**
 * One job of a delegated batch.
 * @typedef {object} Job
 * @property {string} name
 * @property {string} [category]
 * @property {string} goal
 * @property {string} state What the state of its run does not say
 * @property {Line[]} facts
 */

/**
 * The recipient as it was when the message action was offered. One
 * architect can have several jobs with the same executor.
 * @typedef {{ detail: string, task: string, queued: boolean }} Recipient
 */

/** @param {string} [reason] */
export function serialLabel(reason) {
  switch (reason) {
    case "single_outcome":
      return tr("One outcome");
    case "dependency":
      return tr("Prerequisite required");
    case "shared_state":
      return tr("Shared writes");
    case "isolation_unavailable":
      return tr("Isolation unavailable");
    case "user_requested":
      return tr("Requested by user");
    case "revision":
      return tr("Focused revision");
  }
}

/**
 * @param {Run} run
 * @returns {Workers | undefined}
 */
export function workers(run) {
  const p = run.parallel;
  if (!p?.limits) return;
  const { global, project } = p.limits;
  /** @type {[string, string, number | undefined][]} */
  const counts = [
    ["peak", tr("Peak"), p.peak],
    ["queued", tr("Queued"), p.queued],
    ["quota", tr("Waiting for quota"), p.quota],
    ["uncertain", tr("Uncertain"), p.uncertain],
    ["reviews", tr("Awaiting review"), p.reviews],
  ];
  /** @type {Line[]} */
  const notes = counts.flatMap(([key, label, n]) =>
    n ? [{ key, text: label + " " + number(n) }] : [],
  );
  if (p.consecutiveSerial)
    notes.push({
      key: "serial",
      text: [
        tr("Serial") + " ×" + number(p.consecutiveSerial),
        serialLabel(p.serialReason),
      ]
        .filter(Boolean)
        .join(" · "),
    });
  return {
    total:
      tr("Workers") +
      " " +
      number(p.running) +
      "/" +
      number(Math.min(global, project)),
    notes,
  };
}

/** What a job or a turn waits for. @param {string} [reason] */
export function waits(reason) {
  switch (reason) {
    case "dependencies":
      return tr("Waiting for prerequisites");
    case "resources":
      return tr("Waiting for shared resource");
    case "capacity":
      return tr("Waiting for worker slot");
    case "account":
      return tr("Waiting for account slot");
    case "review":
      return tr("Waiting for review");
    case "workspace":
      return tr("Waiting for workspace");
  }
}

/** What the architect makes of a job. @param {Run} run */
export function review({ member }) {
  switch (member?.review) {
    case "pending":
      return tr("Awaiting review");
    case "reviewing":
      return tr("Reviewing");
    case "accepted":
      return tr("Accepted");
    case "revised":
      return tr("Revision requested");
    case "rejected":
      return tr("Not accepted");
  }
}

/** What the state of the run does not say. @param {Run} run */
function jobState(run) {
  /** @type {Record<string, string>} */
  const isolation = {
    creating: tr("Creating worktree"),
    ready: tr("Isolated worktree"),
    retained: tr("Worktree retained"),
    transferred: tr("Transferred to revision"),
    releasing: tr("Removing worktree"),
    released: tr("Worktree removed"),
  };
  return [
    run.member?.verificationOnly && tr("Verification only"),
    review(run),
    isolation[run.isolation?.state ?? ""],
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * What to ask before a task or a job stops. It names what stops.
 * @param {string} name
 * @param {boolean} job
 * @param {string} [text] Its request
 * @returns {import("./run.js").Question}
 */
export function stopping(name, job, text) {
  return {
    title: (job ? tr("Stop job “{name}”?") : tr("Stop task “{name}”?")).replace(
      "{name}",
      () => name,
    ),
    text: excerpt(text, flatten) || undefined,
  };
}

/**
 * @param {import("./snapshot.js").State} state
 * @param {Run} run
 * @returns {Action[]}
 */
export function jobActions(state, run) {
  /** @type {[string, string, string?, number?][]} */
  const offers = [
    [
      "amend",
      tr("Amend job"),
      tr("Add instructions before this job starts."),
      2000,
    ],
    [
      "redirect",
      tr("Redirect job"),
      tr("The architect may stop this job."),
      8000,
    ],
    ["cancel", tr("Stop job")],
  ];
  return offers.flatMap(([key, label, hint, limit]) => {
    const request = jobAction(state, run, key);
    if (!request) return [];
    const [path, body] = /** @type {[string, object]} */ (request);
    const name = run.member?.name ?? "";
    const ask =
      hint && limit
        ? {
            input: { title: name, hint, limit },
            recipient: {
              detail: [
                title(state, run.subject),
                agentName(run.executor),
                run.category,
              ]
                .filter(Boolean)
                .join(" · "),
              task: run.text,
              queued: run.status === "queued",
            },
          }
        : { danger: true, confirm: stopping(name, true, run.text) };
    return [{ key, label, ...ask, request: { path, body } }];
  });
}

/**
 * The request of an action that asks for a message. An empty message
 * sends nothing.
 * @param {Action} action
 * @param {string} text
 * @returns {import("./run.js").Request | undefined}
 */
export function withText({ request: { path, body } }, text) {
  const message = text.trim();
  if (message) return { path, body: { ...body, text: message } };
}

/**
 * @param {Run} run
 * @returns {Job | undefined}
 */
export function job(run) {
  const { member } = run;
  if (!member) return;
  /** @type {Line[]} */
  const facts = [];
  add(
    facts,
    "dependencies",
    run.dependencies
      ?.map((j) => (j.accepted ? "✓ " : "") + (j.name || j.id.slice(0, 8)))
      .join(", "),
    tr("Depends on"),
  );
  add(facts, "replaces", member.replaces?.slice(0, 8), tr("Revision of"));
  add(
    facts,
    "resources",
    member.resources?.join(", "),
    tr("Exclusive resources"),
  );
  for (const { resource, name, job } of run.resourceHolders ?? [])
    add(
      facts,
      "holder:" + resource + ":" + job,
      [resource, name, job.slice(0, 8)].filter(Boolean).join(" · "),
      tr("Blocked by"),
    );
  return {
    name: member.name,
    category: run.category,
    goal: run.text,
    state: jobState(run),
    facts,
  };
}
