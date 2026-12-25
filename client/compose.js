// What the composer of an open conversation offers and what a press sends.
import {
  active,
  agentName,
  inputClosed,
  modes,
  releasable,
  sendBody,
  title,
} from "./model.js";
import { stop } from "./run.js";
import { tr } from "./text.js";

/**
 * @typedef {import("./snapshot.js").State} State
 * @typedef {import("./snapshot.js").Run} Run
 * @typedef {import("./snapshot.js").Notice} Notice
 *
 * The address names the question that was open when the draft was started,
 * so that the text can never answer another one.
 * @typedef {{ text: string, address: string }} Draft
 *
 * Another way to deliver a message to the current run. Its pins name the
 * run and attempt that the user sees.
 * @typedef {object} Mode
 * @property {string} key
 * @property {string} label
 * @property {string} [confirm] Ask this before sending.
 * @property {ReturnType<typeof sendBody>} pins
 *
 * A request to submit as it is. It stays pinned even if the conversation
 * moves on while the user confirms it.
 * @typedef {{ path: string, body: object, confirm?: import("./run.js").Question }} Request
 *
 * What a press does without a draft. `label` names it in its question.
 * @typedef {{ label: string, danger: boolean, request: Request }} Press
 */

/** @param {State} state @param {string} id */
function question(state, id) {
  return state.inbox.find((i) => i.subject === id && i.questionId && !i.muted);
}
/** @param {Notice} [ask] */
const address = (ask) => (ask ? JSON.stringify([ask.id, ask.questionId]) : "");
/** @param {unknown} a @param {unknown} b */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** @param {string} id */
const send = (id) =>
  id === "main" ? "mainstage/send" : "subjects/" + id + "/send";
const ending = () =>
  tr(
    "End this turn? The client's current and background work stops. Your message runs next.",
  );

/** @param {string} mode */
function label(mode) {
  if (mode === "queue") return tr("Queue");
  if (mode === "stopAndSend") return tr("Stop and send");
  if (mode === "endAndSend") return tr("End turn and send");
  return tr("Interrupt");
}
/** @param {State} state @param {Run} [run] @returns {Mode[]} */
function offers(state, run) {
  if (!run) return [];
  return modes(state, run).map((key) => ({
    key,
    label: label(key),
    confirm: key === "endAndSend" ? ending() : undefined,
    pins: sendBody(undefined, key, run),
  }));
}
// Name the modes that still deliver a message to this conversation.
/** @param {Mode[]} offered */
const closed = (offered) =>
  [
    tr("This client no longer accepts input"),
    ...offered.map((m) => m.label),
  ].join(" · ");
/** @param {Mode[]} offered */
const kept = (offered) => tr("Draft kept.") + " " + closed(offered);

/** Where a client keeps the draft of a conversation. @param {string} id */
export const draftKey = (id) => "aeolus.draft." + id;

/**
 * The draft after an edit, or nothing once it is empty. Only an empty draft
 * takes the address of another question.
 * @param {State} state
 * @param {string} id
 * @param {Draft | null | undefined} draft
 * @param {string} text
 * @returns {Draft | undefined}
 */
export function edit(state, id, draft, text) {
  if (text)
    return { text, address: draft?.address ?? address(question(state, id)) };
}

/**
 * The state without the questions that a message on its way answers. What is
 * written after the answer is meant for the conversation.
 * @param {State} state
 * @param {{ path: string }[] | undefined} messages
 * @returns {State}
 */
export function answered(state, messages) {
  const done = new Set(messages?.map(({ path }) => path));
  const inbox = state.inbox.filter(
    ({ id }) => !done.has("inbox/" + id + "/answer"),
  );
  return inbox.length < state.inbox.length ? { ...state, inbox } : state;
}

/**
 * Stop the turn of a project. The console has none, because the button of its
 * composer would not say which of its messages it ends.
 * @param {State} state
 * @param {string} id
 * @returns {Press | undefined}
 */
function halt(state, id) {
  const action = id === "main" ? undefined : stop(state, active(state, id));
  if (!action) return;
  const { label, confirm, request } = action;
  return { label, danger: true, request: { ...request, confirm } };
}

/**
 * The held message that Ctrl+X runs next, where the client offers that.
 * @param {State} state @param {string} id
 */
function waiting(state, id) {
  const run = active(state, id);
  const held = run && releasable(state, run);
  return held ? release(state, id, held) : undefined;
}

/**
 * The key that does the same as a button: that of a mode, or "stop".
 * @param {State} state @param {string} id
 * @returns {Record<string, "queue" | "interrupt">}
 */
function keys(state, id) {
  const queue = shortcut(state, id, "e").mode,
    interrupt = shortcut(state, id, "x").mode;
  return {
    ...(queue && { [queue.key]: "queue" }),
    ...(interrupt && { [interrupt.key]: "interrupt" }),
    ...(!waiting(state, id) && { stop: "interrupt" }),
  };
}

/**
 * As much of a name as one line of the empty field has room for, on a phone
 * and with larger text. Android cuts through the second line. A Chinese sign
 * is twice as wide as a letter.
 * @param {string} name
 */
function start(name) {
  let room = 24;
  const signs = [...name];
  const end = signs.findIndex((sign) => (room -= sign > "\u2e7f" ? 2 : 1) < 0);
  return end < 0 ? name : signs.slice(0, end).join("").trimEnd();
}

/**
 * The composer. `question` opens its decision. `modes` follow in order
 * before the ordinary send button, which `enabled` controls. Without a single
 * character in the draft that button is `stop` instead, if there is one.
 * `keys` names the key in keys.js that does the same as each of them.
 * @param {State} state
 * @param {string} id
 * @param {boolean} online
 */
export function compose(state, id, online) {
  const subject = state.subjects.find((s) => s.id === id),
    run = active(state, id),
    ask = question(state, id),
    offered = offers(state, run);
  const noInput = inputClosed(run) && !ask;
  const blocked =
    !state.mainstage &&
    (!subject ||
      (state.features?.environment?.includes("requiresConsole") &&
        !run &&
        !ask));
  const effort =
    subject?.effortPreference?.adapter === subject?.adapter
      ? subject?.effortPreference?.level
      : state.profiles.find((p) => p.adapter === subject?.adapter)?.effort;
  const peers = subject?.workspacePeers ?? 0;
  return {
    placeholder: noInput
      ? closed(offered)
      : id === "main"
        ? tr("Ask anything across your projects…")
        : tr("Message") + " " + start(title(state, id)) + "…",
    recipient: subject
      ? [
          agentName(subject.adapter),
          subject.model,
          effort,
          peers > 0 && tr("Other active sessions") + " " + peers,
        ]
          .filter(Boolean)
          .join(" · ")
      : tr("Console"),
    question: ask,
    modes: offered,
    keys: keys(state, id),
    note: blocked ? tr("Setup required") : undefined,
    enabled: online && !blocked && !noInput,
    stop: online ? halt(state, id) : undefined,
  };
}

/**
 * What Ctrl+X does without a single character in the draft, as in the
 * terminal: it runs a held message next where the client offers that, and
 * stops the turn otherwise. Both ask first. Nothing leaves the key its usual
 * effect.
 * @param {State} state
 * @param {string} id
 * @returns {Press | undefined}
 */
export function bare(state, id) {
  const request = waiting(state, id);
  if (request)
    return { label: tr("End turn and send now"), danger: true, request };
  return halt(state, id);
}

/**
 * The mode of Ctrl+X or Ctrl+E, or a note if the client accepts no input.
 * Neither means that the key keeps its usual effect.
 * @param {State} state
 * @param {string} id
 * @param {string} key
 * @returns {{ mode?: Mode, note?: string }}
 */
export function shortcut(state, id, key) {
  const run = active(state, id),
    offered = offers(state, run);
  // A proven stop or an explicit end replaces the interruption.
  const wanted =
    key === "x" ? ["stopAndSend", "endAndSend", "interrupt"] : ["queue"];
  const mode = offered.find((m) => wanted.includes(m.key));
  if (mode) return { mode };
  return inputClosed(run) ? { note: kept(offered) } : {};
}

/**
 * Turn a press into a request, a decision to open or a note about why the
 * draft stays. Nothing happens for a blank draft or a mode of a run or
 * attempt that was replaced since it was shown.
 * @param {State} state
 * @param {string} id
 * @param {Draft | null | undefined} draft
 * @param {Mode} [mode] Without one the message goes the ordinary way.
 * @returns {{ request?: Request, question?: Notice, note?: string }}
 */
export function prepare(state, id, draft, mode) {
  if (!draft?.text.trim()) return {};
  const { text } = draft,
    ask = question(state, id),
    run = active(state, id);
  if (draft.address !== address(ask))
    return {
      note: tr("Pending question changed. Clear the draft and try again."),
    };
  if (mode) {
    const now = offers(state, run).find((m) => m.key === mode.key);
    if (!run || !now || !same(now.pins, mode.pins)) return {};
    return {
      request: {
        path: send(id),
        body: sendBody(text, now.key, run),
        confirm: now.confirm,
      },
    };
  }
  if (run?.status === "uncertain") return { note: tr("Needs review") };
  if (ask && id !== "main") {
    if (ask.kind !== "question" || (ask.form && !ask.form.custom))
      return { question: ask };
    return {
      request: {
        path: "inbox/" + ask.id + "/answer",
        body: { text, questionId: ask.questionId },
      },
    };
  }
  if (inputClosed(run)) return { note: kept(offers(state, run)) };
  return { request: { path: send(id), body: { text } } };
}

/**
 * End the turn so that this held message goes next. It keeps its identity
 * and its place in the queue, so the request has no text. Pass the shown
 * request again on a press and after a confirmation that does not block:
 * nothing returns if it no longer applies.
 * @param {State} state
 * @param {string} id
 * @param {string} input
 * @param {Request} [shown]
 * @returns {Request | undefined}
 */
export function release(state, id, input, shown) {
  const run = id === "main" ? undefined : active(state, id);
  if (!run || releasable(state, run) !== input) return;
  const body = sendBody(undefined, "endAndSend", run);
  if (!shown || same(body, shown.body))
    return { path: send(id), body, confirm: ending() };
}
