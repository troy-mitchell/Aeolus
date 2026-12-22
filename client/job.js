import { jobAction } from "./model.js";
import { add } from "./progress.js";
import { number, tr } from "./text.js";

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
 * @property {string} state
 * @property {Line[]} facts
 * @property {Action[]} actions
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

/** @param {Run} run */
function jobState(run) {
  /** @type {Record<string, string>} */
  const wait = {
    dependencies: tr("Waiting for prerequisites"),
    resources: tr("Waiting for shared resource"),
    capacity: tr("Waiting for worker slot"),
    account: tr("Waiting for account slot"),
    review: tr("Waiting for review"),
    workspace: tr("Waiting for workspace"),
  };
  /** @type {Record<string, string>} */
  const review = {
    pending: tr("Awaiting review"),
    reviewing: tr("Reviewing"),
    accepted: tr("Accepted"),
    revised: tr("Revision requested"),
    rejected: tr("Not accepted"),
  };
  /** @type {Record<string, string>} */
  const isolation = {
    creating: tr("Creating worktree"),
    ready: tr("Isolated worktree"),
    retained: tr("Worktree retained"),
    transferred: tr("Transferred to revision"),
    releasing: tr("Removing worktree"),
    released: tr("Worktree removed"),
  };
  const { member } = run;
  return [
    member?.verificationOnly && tr("Verification only"),
    wait[member?.blocked ?? ""],
    review[member?.review ?? ""],
    isolation[run.isolation?.state ?? ""],
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * @param {import("./snapshot.js").State} state
 * @param {Run} run
 * @returns {Action[]}
 */
function jobActions(state, run) {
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
    ["cancel", tr("Cancel job")],
  ];
  return offers.flatMap(([key, label, hint, limit]) => {
    const request = jobAction(state, run, key);
    if (!request) return [];
    const [path, body] = /** @type {[string, object]} */ (request);
    const title = label + " · " + run.member?.name;
    const ask =
      hint && limit
        ? { input: { title, hint, limit } }
        : { danger: true, confirm: title + "?" };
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
 * @param {import("./snapshot.js").State} state
 * @param {Run} run
 * @returns {Job | undefined}
 */
export function job(state, run) {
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
    actions: jobActions(state, run),
  };
}
