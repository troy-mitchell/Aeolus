// What the console is doing with a message that has no answer yet. The daemon
// tells it at GET /v1/live, beside the snapshot. All of it stays in memory and
// is gone with the answer. The terminal has the same rules in Rust. Both read
// their cases from tests/fixtures/console-work.json.
import { number, tr } from "./text.js";

/**
 * @typedef {import("./snapshot.js").State} State
 * @typedef {import("./snapshot.js").LiveTurn} LiveTurn
 *
 * One block of a fixed height: a line for the head and two for the thinking.
 * @typedef {object} Work
 * @property {import("./run.js").Head} head
 * @property {boolean} waits Its turn has not begun, so the sign stands still.
 * @property {string} said What a screen reader says once.
 * @property {string} text Untrusted plain text. Show its last two lines as
 *   they are drawn, never as Markdown.
 * @property {string} [count] Stands in place of a text.
 */

/** Between two reads, and the longest pause after failures. */
const PAUSE = 500;
const LONGEST = 5000;
/** Characters of a text before its beginning is cut off, and what remains. */
const MOST = 4000;
const REST = 2000;
/** This much has to agree before two ends of a text count as one text. */
const SHARED = 32;

/** Whether a message waits for the console. @param {string} [status] */
export const unanswered = (status) =>
  status === "queued" || status === "running";

/** Whether this daemon tells what a turn is doing. @param {State} state */
export const offersLive = (state) => !!state.features?.live?.includes("turns");

/** @param {string} [phase] */
function step(phase) {
  switch (phase) {
    case "received":
      return tr("Console · Received");
    case "history":
      return tr("Console · Tidying history");
    case "thinking":
      return tr("Console · Thinking");
    case "reading":
      return tr("Console · Reading");
    case "dispatching":
      return tr("Console · Dispatching");
  }
  return tr("Console · Working");
}

/** The step of a message without its turn, such as a folded one. @param {string} status */
export const receipt = (status) =>
  step(status === "queued" ? "received" : undefined);

/** @param {number | undefined} tokens */
function count(tokens) {
  if (!tokens || !Number.isSafeInteger(tokens) || tokens < 0) return;
  // It is an estimate. More digits would only flicker.
  const unit = tokens < 100 ? 1 : tokens < 1000 ? 10 : 100;
  return tr("about {count} tokens of thinking").replace("{count}", () =>
    number(Math.round(tokens / unit) * unit),
  );
}

/**
 * What stands there until the daemon has a message.
 * @param {string} status See Working in transcript.js
 * @param {string} agent
 * @returns {Work}
 */
function sending(status, agent) {
  const word =
    status === "behind" ? tr("Waiting for the message above") : tr("Sending…");
  const label = agent + " · " + word;
  return {
    head: { mark: "running", agent, word, label, clock: undefined },
    waits: true,
    said: word,
    text: "",
    count: undefined,
  };
}

/**
 * @param {{ status: string, at?: number, agent?: string }} message Its state
 *   in the snapshot, and when it was sent. `agent` works on it, if it is not
 *   the console.
 * @param {LiveTurn} [turn] From an older daemon there is none.
 * @returns {Work}
 */
export function work({ status, at, agent: actor }, turn) {
  if (status === "sending" || status === "behind")
    return sending(status, actor ?? tr("Console"));
  const phase = turn?.phase ?? (status === "queued" ? "received" : undefined);
  const label = step(phase);
  const [agent, word = ""] = label.split(" · ");
  const text = turn?.text ?? "";
  // A daemon that has restarted counts from its start. The user does not.
  const since = at ?? turn?.since;
  return {
    head: {
      mark: "running",
      agent,
      word,
      label,
      clock: since ? { text: "", since } : undefined,
    },
    waits: status === "queued" && phase === "received",
    said: tr("Console is working"),
    text,
    count: text ? undefined : count(turn?.tokens),
  };
}

const sequences =
  /\u001b\][^\u0007\u001b\n]*(?:\u0007|\u001b\\)?|(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|\u001b[^\n]?/g;
const unseen = /(?!\s)[\p{Cc}\p{Cf}\p{Cs}]/gu;
/**
 * The daemon has left out everything that is no text. Do not rely on it.
 * @param {unknown} text
 */
const plain = (text) =>
  typeof text === "string"
    ? text
        .replace(sequences, "")
        .split("\n")
        .map((line) => line.replace(/\s+/g, " ").replace(unseen, "").trim())
        .filter(Boolean)
        .join("\n")
    : "";

/**
 * The daemon sends the end of a text. Continue what is shown with it, so that
 * the lines on the screen do not break anew each time.
 * @param {string} before
 * @param {string} next
 */
export function roll(before, next) {
  let text = next;
  if (before.length >= SHARED && next.length >= SHARED) {
    const start = next.slice(0, SHARED);
    for (
      let at = before.indexOf(start);
      at >= 0;
      at = before.indexOf(start, at + 1)
    )
      if (next.startsWith(before.slice(at))) {
        text = before.slice(0, at) + next;
        break;
      }
  }
  if (text.length <= MOST) return text;
  const rest = text.slice(-REST);
  const line = rest.indexOf("\n");
  const cut = line >= 0 && line < REST / 2 ? line : rest.indexOf(" ");
  return rest.slice(cut + 1).replace(/^[\udc00-\udfff]/, "");
}

/**
 * Reads the turns while one of them is on the screen: one request at a time,
 * about twice a second, less often after a failure. A failure shows nothing,
 * because the time in the block goes on without it.
 * @param {object} needs
 * @param {() => Promise<any>} needs.read GET /v1/live
 * @param {{ setTimeout(run: () => void, ms: number): any, clearTimeout(id: any): void }} needs.timers
 * @param {() => number} needs.now
 */
export function liveTurns({ read, timers, now }) {
  /** @type {Map<string, LiveTurn>} */
  const turns = new Map();
  /** @type {Set<() => void>} */
  const listeners = new Set();
  /** @type {Set<string>} */
  let pending = new Set();
  /** @type {any} */
  let timer;
  /** @type {string | undefined} The newest deletion in the snapshot. */
  let erased;
  let watched = false,
    reading = false,
    outdated = false,
    pause = PAUSE,
    due = 0;

  function plan() {
    timers.clearTimeout(timer);
    if (watched && !reading)
      timer = timers.setTimeout(request, Math.max(0, due - now()));
  }
  async function request() {
    reading = true;
    outdated = false;
    try {
      const answer = await read();
      if (!outdated) take(answer);
      pause = PAUSE;
    } catch {
      pause = Math.min(LONGEST, 2 * pause);
    }
    reading = false;
    due = now() + pause;
    plan();
  }
  const tell = () => {
    for (const listener of [...listeners]) listener();
  };
  /** @param {any} answer */
  function take(answer) {
    let changed = false;
    for (const turn of Array.isArray(answer?.turns) ? answer.turns : []) {
      // The snapshot decides which messages wait. An answer that is late
      // cannot bring one back.
      if (!pending.has(turn?.id) || !Number.isSafeInteger(turn.seq)) continue;
      const last = turns.get(turn.id);
      if (last && turn.seq <= last.seq) continue;
      const text = roll(last?.text ?? "", plain(turn.text));
      turns.set(turn.id, { ...turn, text });
      changed = true;
    }
    if (changed) tell();
  }
  return {
    /** The turn of a message. Its identity changes only with its content. @param {string} id */
    get: (id) => turns.get(id),
    /** @param {() => void} listener */
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** The messages without an answer in a new snapshot. @param {State} state */
    keep(state) {
      pending = new Set(
        state.exchanges.flatMap((x) => (unanswered(x.status) ? x.id : [])),
      );
      for (const id of turns.keys()) if (!pending.has(id)) turns.delete(id);
      const newest = state.deleted?.at(-1)?.id;
      if (newest === erased) return;
      // What a running turn thinks can quote a conversation that was just
      // deleted. The daemon says no more of it, but an answer that is under
      // way can be older. The next one has the other turns.
      erased = newest;
      outdated = true;
      if (!turns.size) return;
      turns.clear();
      tell();
    },
    /** Whether a block is on the screen and its daemon can be asked. @param {boolean} on */
    watch(on) {
      if (watched === on) return;
      watched = on;
      plan();
    },
  };
}
