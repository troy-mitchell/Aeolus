// The rows of an open conversation. `folded` hides a turn's text, not its row.
import { release } from "./compose.js";
import { emphasis, plainText } from "./markdown.js";
import {
  active,
  agentName,
  duration,
  folder,
  jobs,
  messages,
  replyPreview,
  title,
} from "./model.js";
import { date, tr } from "./text.js";

/**
 * @typedef {import("./snapshot.js").State} State
 * @typedef {import("./snapshot.js").Run} Run
 * @typedef {import("./model.js").Row} Row
 * @typedef {import("./snapshot.js").Notice} Notice
 * @typedef {import("./compose.js").Request} Request
 *
 * A place to open. Only the inbox opens an entry as a visit, which reads
 * it. A source link or a search result leaves the message to be read.
 * @typedef {{ id: string, entry?: string, visit?: boolean }} Place
 *
 * @typedef {object} Action One of `question`, which opens its decision, or a request.
 * @property {"release" | "answer" | "read"} key
 * @property {string} label
 * @property {Notice} [question]
 * @property {Request} [request]
 * @property {string} [input] The held message. Pass it through release() first.
 *
 * @typedef {object} Message
 * @property {"message"} kind
 * @property {string} key
 * @property {Row} entry Pass this to the reading rules.
 * @property {boolean} mine Shown as written. Any other text is Markdown.
 * @property {string | undefined} actor The client whose icon stands beside the name.
 * @property {string} name
 * @property {string} text
 * @property {string} time
 * @property {string} label
 * @property {boolean} folded
 * @property {string} [excerpt] Of a folded message.
 * @property {string} [unread] Marks a folded message.
 * @property {string} [receipt] How far the message got.
 * @property {string} [reason] Why it was not delivered.
 * @property {{ key: string | null | undefined, label: string }} [turn] Starts a turn that a press folds or unfolds.
 * @property {{ label: string, open: Place }} [source] The conversation it came from.
 * @property {Action[]} actions
 *
 * @typedef {{ kind: "previous", key: string, text: string }} Previous An interrupted command.
 *
 * @typedef {object} Progress
 * @property {"progress"} kind
 * @property {string} key
 * @property {Run} run
 * @property {boolean} compact
 * @property {boolean} [previewAbove] Its public reply has a measurable row.
 * @property {Run[]} children Jobs with cards of their own.
 * @property {{ label: string, open: Place }} [source] Set outside of a turn.
 */

const PAGE = 36;

/** The request that clears a notice. @param {string} id */
export const read = (id) => ({ path: "inbox/" + id + "/read", body: {} });

/** @param {string} text */
function excerpt(text) {
  const prefix = Array.from(text.slice(0, 400)).slice(0, 180).join("");
  return (
    prefix.replace(/\s+/g, " ").trim() +
    (text.length > prefix.length ? "…" : "")
  );
}

/** @param {Row} e @param {State["inputs"][number]} [input] */
function receipt(e, input) {
  if (e.pendingAnswer) return tr("receipt pending");
  if (input)
    return (
      new Map([
        ["held", tr("Waiting for this turn to finish")],
        ["released", tr("Next turn")],
        ["rejected", tr("Not delivered")],
        ["unknown", tr("Response not confirmed")],
        ["completed", tr("Processed")],
        ["started", tr("Running")],
        ["sending", tr("Sending")],
        ["queued", tr("CLI queued")],
      ]).get(input.status) ?? input.status
    );
  const { stage } = e;
  if (stage === "queued") return tr("Console · Received");
  if (stage === "running") return tr("Console · Processing…");
  if (stage === "interrupted") return tr("Interrupted");
  if (stage === "failed") return tr("Failed");
  return stage && stage !== "done" ? tr(stage) : undefined;
}

/** @param {State} state @param {string} id @param {string} [entry] */
function source(state, id, entry) {
  const cwd = state.subjects.find((s) => s.id === id)?.cwd;
  return {
    label: [folder(cwd), title(state, id)].filter(Boolean).join(" · "),
    open: { id, entry },
  };
}

/** @param {State} state @param {string} id @param {Row} e @param {string} key @returns {Message} */
function message(state, id, e, key) {
  const mine = e.role === "You" && !e.architect && !e.mirror,
    folded = !!e.folded,
    text = e.text ?? "",
    time = date(e.at, true);
  const input = state.inputs.find((i) => i.id === e.inputId);
  const notice = !e.preview
    ? state.inbox.find((i) => i.id === e.id && !i.muted)
    : undefined;
  const actor =
    typeof e.architect === "string"
      ? e.architect.replace(/^architect-/i, "").toLowerCase()
      : undefined;
  // The daemon already replaced some console roles with a project's title.
  const role =
    e.mirror && e.role === "You"
      ? tr("Architect")
      : id === "main" && e.run && state.runs.some((r) => r.id === e.run)
        ? e.role
        : tr(e.role ?? "");
  const name = e.preview
    ? tr("Reply preview")
    : mine
      ? tr("You")
      : actor && agentName(actor) !== actor
        ? agentName(actor)
        : e.architect || role || "";
  const unread = folded && notice && !notice.needs ? tr("Unread") : undefined;
  const progress = receipt(e, input);
  /** @type {Action[]} */
  const actions = [];
  const next =
    input?.status === "held" ? release(state, id, input.id) : undefined;
  if (next)
    actions.push({
      key: "release",
      label: tr("End turn and send now"),
      input: input?.id,
      request: next,
    });
  if (notice?.questionId)
    actions.push({ key: "answer", label: tr("Answer"), question: notice });
  if (notice && !notice.needs && !folded)
    actions.push({
      key: "read",
      label: tr("Mark read"),
      request: read(notice.id),
    });
  return {
    kind: "message",
    key,
    entry: e,
    mine,
    actor,
    name,
    text,
    time,
    label: [name, time, unread, progress].filter(Boolean).join(" · "),
    folded,
    excerpt: folded
      ? mine
        ? excerpt(text)
        : plainText(emphasis(excerpt(text)))
      : undefined,
    unread,
    receipt: progress,
    reason: input?.reason,
    turn: e.first
      ? { key: e.turn, label: folded ? tr("Expand turn") : tr("Fold turn") }
      : undefined,
    source:
      e.link && (e.first || (!folded && (!e.turn || e.source)))
        ? source(state, e.link, e.source)
        : undefined,
    actions,
  };
}

/** @param {State} state @param {string} id @param {Row} e @param {string} key @returns {Message | Previous | Progress} */
function row(state, id, e, key) {
  if (e.previous) {
    const { actor, id, superseded, elapsed } = e.previous;
    const text = [
      agentName(actor),
      id.slice(0, 8),
      superseded ? tr("Superseded") : tr("Interrupted"),
      duration(elapsed),
    ].join(" · ");
    return { kind: "previous", key, text };
  }
  if (!e.progress) return message(state, id, e, key);
  const run = e.progress;
  const compact =
    !!e.folded || ["completed", "cancelled", "failed"].includes(run.status);
  return {
    kind: "progress",
    key,
    run,
    compact,
    children: compact ? [] : jobs(state, run),
  };
}

// Measure the reply itself. A tall card can be partly hidden even when
// the entire reply has been read. Keep the row after acknowledgement.
/**
 * @param {State} state
 * @param {string} id
 * @param {Message | Previous | Progress} item
 * @returns {(Message | Previous | Progress)[]}
 */
function withPreview(state, id, item) {
  if (item.kind !== "progress" || item.compact) return [item];
  const { run } = item;
  const p = replyPreview(run);
  if (!p?.readId || p.truncated !== false) return [item];
  const entry = {
    id: p.readId,
    run: run.id,
    subject: run.subject,
    preview: true,
    text: p.text,
    at: p.at,
  };
  return [message(state, id, entry, p.readId), { ...item, previewAbove: true }];
}

// An older daemon sends the console no timeline, so its work follows the text.
/** @param {State} state @param {string} id @returns {Progress[]} */
function untimed(state, id) {
  if (id !== "main" || Array.isArray(state.timeline)) return [];
  return state.runs
    .filter((r) => !r.parent && active(state, r.subject)?.id === r.id)
    .map((run) => ({
      kind: "progress",
      key: "live:" + run.id,
      run,
      compact: false,
      children: jobs(state, run),
      source: {
        label: title(state, run.subject),
        open: { id: run.subject },
      },
    }));
}

/**
 * What a reader opened, folded and paged to. Keep one for the client's
 * lifetime, because folds survive a visit to another conversation.
 */
export function transcript() {
  /** @type {Set<string | null>} */
  const toggles = new Set();
  let limit = PAGE;
  /** @param {string | null | undefined} turn */
  function toggle(turn = null) {
    if (!toggles.delete(turn)) toggles.add(turn);
  }
  return {
    // Fold or unfold a turn. Keep the pressed row in place meanwhile.
    toggle,
    earlier() {
      limit += PAGE;
    },
    // Another conversation starts at its end again.
    leave() {
      limit = PAGE;
    },
    /**
     * Page back to an entry and unfold its turn. The caller then scrolls to
     * its row and highlights it. False means that the entry is gone.
     * @param {State} state @param {string} id @param {string} entry
     */
    show(state, id, entry) {
      const rows = messages(state, id, toggles);
      const index = rows.findIndex((e) => e.id === entry);
      if (index < 0) return false;
      limit = Math.max(limit, rows.length - index);
      if (rows[index].folded) toggle(rows[index].turn);
      return true;
    },
    /**
     * @param {State} state
     * @param {string} id
     * @param {{ has(key: string): boolean }} [mounted] The rows on display,
     * for a reader who is not at the end. New entries then push none out.
     */
    view(state, id, mounted) {
      const all = messages(state, id, toggles);
      const first = mounted
        ? all.findIndex((e) => !!e.id && mounted.has(e.id))
        : -1;
      if (first >= 0) limit = Math.max(limit, all.length - first);
      // Include a whole request at the page boundary. In particular never
      // leave a progress card without its prompt and expand control.
      while (
        all.length > limit &&
        all.at(-limit)?.turn &&
        all.at(-limit - 1)?.turn === all.at(-limit)?.turn
      )
        limit++;
      const rows = all
        .slice(-limit)
        .map((e, i) => row(state, id, e, e.id || "row" + i));
      return {
        // Offer earlier messages.
        more: all.length > limit,
        rows: [...rows, ...untimed(state, id)].flatMap((item) =>
          withPreview(state, id, item),
        ),
        // Stands before any work if there are no messages yet.
        empty: all.length
          ? undefined
          : {
              title: title(state, id),
              text: state.mainstage
                ? tr("What would you like to work on?")
                : tr("Console disabled · Run aeolus setup console"),
            },
      };
    },
  };
}
