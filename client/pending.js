// The rows of messages that the daemon has not confirmed. Each one stands
// where the daemon's own entry will stand, so that nothing moves when that one
// takes its place. None of it is news, a place to return to or an unread
// reply, and nothing counts it.
import { answered } from "./compose.js";
import { active, agentName, messages } from "./model.js";
import { tr } from "./text.js";

/**
 * @typedef {import("./snapshot.js").State} State
 * @typedef {import("./model.js").Row} Row
 * @typedef {import("./draft.js").Sent} Sent
 * @typedef {import("./draft.js").Message} Message
 */

/** The key of a message until it has an entry. @param {string} id */
const key = (id) => "pending:" + id;
/** The key of what stands for the work that it starts. @param {string} id */
const work = (id) => "work:" + id;

const HELD = ["queue", "stopAndSend", "endAndSend"];
/** The daemon puts these in front of what waits already. */
const FIRST = HELD.slice(1);

/**
 * With one more entry, at the end unless there is a place for it.
 * @param {State["entries"]} entries @param {number} at @param {State["entries"][number]} entry
 */
const insert = (entries, at, entry) =>
  at < 0
    ? [...entries, entry]
    : [...entries.slice(0, at), entry, ...entries.slice(at)];

/**
 * The state as it will be with one more message.
 * @param {State} state
 * @param {string} conversation
 * @param {Message} message
 * @param {State["inbox"]} inbox With the question that it answers.
 * @returns {{ state: State, starts: boolean, plain: boolean }} Whether it
 *   starts a turn, and whether its entry has no line below it.
 */
function add(state, conversation, { id, path, body, at }, inbox) {
  const { text, mode = "" } = body;
  const entry = { id: key(id), subject: conversation, role: "You", text, at };
  if (conversation === "main") {
    const exchange = { id, text, status: "queued" };
    const turn = { exchange: state.exchanges.length, entries: [] };
    return {
      state: {
        ...state,
        entries: [...state.entries, { ...entry, run: id }],
        exchanges: [...state.exchanges, exchange],
        timeline: state.timeline && [...state.timeline, turn],
      },
      starts: true,
      plain: false,
    };
  }
  const run = active(state, conversation);
  if (!run) {
    const run = { id, subject: conversation, status: "queued", text };
    return {
      state: {
        ...state,
        entries: [...state.entries, { ...entry, run: id }],
        runs: [...state.runs, run],
      },
      starts: true,
      plain: false,
    };
  }
  const asked = /^inbox\/(.+)\/answer$/.exec(path)?.[1];
  const source = inbox.find((i) => i.id === asked)?.source;
  const own = { ...entry, run: run.id };
  if (asked && source === run.id) {
    // Beside its question, which is not always the last message.
    const question = state.entries.findIndex(
      (e) => e.subject === conversation && e.id === asked,
    );
    const at = question < 0 ? -1 : question + 1;
    const entries = insert(state.entries, at, own);
    return { state: { ...state, entries }, starts: false, plain: false };
  }
  const held =
    HELD.includes(mode) ||
    !!run.queueAfterReview ||
    !!source?.startsWith("architect-wait:");
  const waits = new Set(
    state.inputs.flatMap((i) => (i.status === "held" ? i.id : [])),
  );
  const first = FIRST.includes(mode)
    ? state.entries.findIndex(
        (e) => e.run === run.id && waits.has(e.inputId ?? ""),
      )
    : -1;
  return {
    state: {
      ...state,
      entries: insert(state.entries, first, { ...own, inputId: id }),
      inputs: [...state.inputs, { id, status: held ? "held" : "sending" }],
    },
    starts: false,
    plain: mode === "redirect" || (!!asked && !held),
  };
}

/** @param {Message["status"]} status @param {boolean} below Its blocker stands there. */
function mark(status, below = false) {
  if (status === "unconfirmed") return tr("Not confirmed");
  if (status === "sending") return tr("Sending…");
  // Nothing has left yet, and that can last for hours.
  if (status === "waiting")
    return tr("Not sent yet. It leaves this device when the task begins.");
  return below
    ? tr("Waiting for the message below")
    : tr("Waiting for the message above");
}

/**
 * Tell which rows take the place of a pending one, so that they do not
 * arrive a second time.
 * @param {Row[]} rows
 * @param {Sent["arrived"]} arrived
 * @param {boolean} shared Later messages can stand between the one that
 *   started a turn and its card. In the console each has its own block.
 */
function succeed(rows, arrived, shared) {
  // The card belongs to the first of them, so that one has the last word.
  for (const { id, entry } of [...arrived].reverse()) {
    let i = entry ? rows.findIndex((e) => e.id === entry) : -1;
    if (i < 0) continue;
    rows[i] = { ...rows[i], stands: key(id) };
    while (++i < rows.length && (shared || rows[i].role !== "You"))
      if (rows[i].work || rows[i].progress) {
        rows[i] = { ...rows[i], stands: work(id) };
        break;
      }
  }
}

/**
 * The rows of a conversation with the messages that are on their way.
 * @param {State} state
 * @param {string} conversation
 * @param {Set<string | null>} toggles See messages() in model.js. A turn that
 *   was folded on the way stays folded.
 * @param {Sent} [sent]
 * @returns {Row[]}
 */
export function withPending(state, conversation, toggles, sent) {
  if (!sent) return messages(state, conversation, toggles);
  for (const { id, entry } of sent.arrived) {
    const run = state.entries.find((e) => e.id === entry)?.run;
    if (toggles.delete("exchange:" + id)) toggles.add("exchange:" + run);
  }
  let next = answered(state, sent.messages);
  /** @type {Map<string, Message & { starts: boolean, plain: boolean }>} */
  const pending = new Map();
  for (const message of sent.messages) {
    const now = add(next, conversation, message, state.inbox);
    next = now.state;
    const { starts, plain } = now;
    pending.set(message.id, { ...message, starts, plain });
  }
  const stuck = sent.messages.find((one) => one.status === "unconfirmed");
  const adapter = state.subjects.find((s) => s.id === conversation)?.adapter;
  let passed = false;
  /** @type {Row[]} */
  const rows = [];
  for (const row of messages(next, conversation, toggles)) {
    const started = pending.get(row.work ?? row.progress?.id ?? "");
    if (started) {
      const { id, status } = started;
      // Nobody knows whether anything has started.
      if (status === "unconfirmed") continue;
      const { turn, folded } = row;
      rows.push({
        id: work(id),
        work: id,
        stage: status,
        actor: agentName(adapter),
        turn,
        folded,
      });
      continue;
    }
    const message = pending.get(row.id?.slice(key("").length) ?? "");
    if (!message || row.id !== key(message.id)) {
      rows.push(row);
      continue;
    }
    const { id, status, starts, plain } = message;
    passed ||= id === stuck?.id;
    // The block below says it where there is one.
    const said = status !== "unconfirmed" && starts && !row.folded;
    rows.push({
      ...row,
      sending: status,
      request: id,
      note: said ? undefined : mark(status, !passed),
      plain,
    });
  }
  succeed(rows, sent.arrived, conversation !== "main");
  return rows;
}
