// The rows of an open conversation. A folded turn is one line for its request
// and one for what came of it.
import { identity } from "./appearance.js";
import { outcome } from "./card.js";
import { told } from "./archive.js";
import { answered, release } from "./compose.js";
import { receipt as consoleReceipt, unanswered } from "./live.js";
import { flatten, inline, plainText } from "./markdown.js";
import {
  active,
  agentName,
  duration,
  finished,
  folder,
  messages,
  replyPreview,
  title,
} from "./model.js";
import { withPending } from "./pending.js";
import { LINE, own, unseen } from "./position.js";
import { published } from "./progress.js";
import { date, excerpt, tr } from "./text.js";

/**
 * @typedef {import("./snapshot.js").State} State
 * @typedef {import("./snapshot.js").Run} Run
 * @typedef {import("./model.js").Row} Row
 * @typedef {import("./snapshot.js").Notice} Notice
 * @typedef {import("./compose.js").Request} Request
 * @typedef {import("./card.js").Outcome} Outcome
 *
 * A place to open. Only the inbox opens an entry as a visit, which reads
 * it. A source link or a search result leaves the message to be read.
 * @typedef {{ id: string, entry?: string, visit?: boolean }} Place
 *
 * @typedef {object} Action One of `question`, which opens its decision,
 *   `pending` or a request.
 * @property {"release" | "answer" | "read" | "again" | "edit"} key
 * @property {string} label
 * @property {string} [pending] The message to send again or to take back. Its
 *   draft does both.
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
 * @property {Outcome} [outcome] Its turn ended without a reply. This line
 *   stands instead of a name, and the text says why.
 * @property {string} [excerpt] Of a folded message.
 * @property {string} [unread] Marks a folded message.
 * @property {string} [receipt] How far the message got.
 * @property {boolean} [plain] No line stands there later, so this one takes no
 *   room.
 * @property {boolean} [still] The user has just sent it, so it is there at once.
 * @property {string} [stands] It takes the place of the row with this key.
 * @property {string} [reason] Why it was not delivered.
 * @property {{ key: string | null | undefined, label: string }} [turn] Starts a turn that a press folds or unfolds.
 * @property {{ label: string, open: Place, title?: string, mark?: import("./appearance.js").Identity }} [source] The conversation it came from.
 * @property {boolean} [unplaced] The console may still name a source. Keep
 *   its room, so that nothing moves when it does.
 * @property {Action[]} actions
 *
 * The rows that are no message name the turn that they stand `within`.
 * @typedef {{ kind: "previous", key: string, within?: string | null, text: string }} Previous An interrupted command.
 *
 * @typedef {object} Progress The work of a turn: its card, or a line once it is over.
 * @property {"progress"} kind
 * @property {string} key
 * @property {string | null} [within]
 * @property {Run} run
 * @property {Outcome} [outcome] Set once it is over.
 * @property {boolean} [previewAbove] Its public reply has a measurable row.
 * @property {{ label: string, open: Place }} [source] Set outside of a turn.
 * @property {string} [stands] It takes the place of the row with this key.
 *
 * @typedef {object} Working What the console does with a message that has no
 *   answer yet, or that a message is on its way which starts a turn. `work` in
 *   `live.js` says what it shows. Whatever comes of the message stands in its
 *   place, and the card of a turn has its height.
 * @property {"work"} kind
 * @property {string} key
 * @property {string | null} [within]
 * @property {string} id The exchange, which names its live turn.
 * @property {string} status That of the exchange, or "sending" or "behind".
 * @property {number} [at] When the message was sent.
 * @property {string} [agent] Who works on it, if it is not the console.
 * @property {boolean} [still] See Message.
 * @property {string} [stands]
 *
 * @typedef {object} Folded What came of a folded turn, or where it is.
 * @property {"folded"} kind
 * @property {string} key That of its last reply, else of its work.
 * @property {string} [run] Its work, if there is no reply.
 * @property {{ key: string | null | undefined, label: string }} turn
 * @property {Place} [open] Its conversation, at the reply. Without one the
 *   line unfolds the turn like its request.
 * @property {import("./progress.js").Mark} [mark]
 * @property {string} name
 * @property {string} [word] Its state, unless the text says it.
 * @property {string} text On one line.
 * @property {"amber" | "red"} [tone]
 * @property {string} [jobs]
 * @property {import("./card.js").Clock} [clock]
 * @property {string} [time]
 * @property {string} label
 * @property {string} [unread]
 * @property {Action[]} actions
 *
 * @typedef {{ kind: "news", key: string, text: string }} News Above what is new since the last visit.
 *
 * @typedef {Message | Previous | Progress | Working | Folded | News} Item
 */

const PAGE = 36;

/** The request that clears a notice. @param {string} id */
export const read = (id) => ({ path: "inbox/" + id + "/read", body: {} });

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
  // An open turn has a row for it.
  if (stage && unanswered(stage))
    return e.folded ? consoleReceipt(stage) : undefined;
  if (stage === "interrupted") return tr("Interrupted");
  if (stage === "failed") return tr("Failed");
  return stage && stage !== "done" ? tr(stage) : undefined;
}

/** @param {State} state @param {string} id @param {string} [entry] */
function source(state, id, entry) {
  const subject = state.subjects.find((s) => s.id === id);
  const name = title(state, id);
  return {
    label: [folder(subject?.cwd), name].filter(Boolean).join(" · "),
    title: name,
    mark: subject && identity(subject),
    open: { id, entry },
  };
}

/**
 * The run that failed or was stopped, if the entry is the daemon's note about
 * that and no reply.
 * @param {State} state @param {Row} e
 */
function ending(state, e) {
  if (!e.run || !e.text || e.architect || e.role === "You") return;
  const run = state.runs.find((r) => r.id === e.run);
  if (
    (run?.status === "failed" || run?.status === "cancelled") &&
    e.text === run.result
  )
    return run;
}

/** @param {State} state @param {string} id @param {Row} e @param {string} key @returns {Message} */
function message(state, id, e, key) {
  const run = ending(state, e);
  const over = run && outcome(state, run);
  const mine = own(e),
    folded = !!e.folded,
    said = told(e),
    // The line above says already that it was cancelled.
    text = over && tr(said) === over.head.word ? "" : said,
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
  const progress = e.sending ? e.note : receipt(e, input);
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
  if (e.sending === "unconfirmed")
    actions.push({ key: "again", label: tr("Send again"), pending: e.request });
  // What waits for another one can be taken back as well.
  if (e.sending && e.sending !== "sending")
    actions.push({ key: "edit", label: tr("Edit"), pending: e.request });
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
    label: [over?.head.label ?? name, time, unread, progress]
      .filter(Boolean)
      .join(" · "),
    folded,
    outcome: over,
    excerpt: folded
      ? mine
        ? excerpt(text, flatten)
        : plainText(inline(excerpt(text, flatten)))
      : undefined,
    unread,
    receipt: progress,
    plain: e.plain && e.sending !== "unconfirmed" ? true : undefined,
    still: e.sending && true,
    stands: e.stands,
    reason: input?.reason,
    turn: e.first
      ? { key: e.turn, label: folded ? tr("Expand turn") : tr("Fold turn") }
      : undefined,
    source: e.link ? source(state, e.link, e.source) : undefined,
    unplaced: (!folded && !!e.stage && unanswered(e.stage)) || undefined,
    actions,
  };
}

/** @param {State} state @param {string} id @param {Row} e @param {string} key @returns {Message | Previous | Progress | Working} */
function row(state, id, e, key) {
  const within = e.turn;
  if (e.work)
    return {
      kind: "work",
      key,
      within,
      id: e.work,
      status: e.stage ?? "",
      at: e.at,
      agent: e.actor,
      still: ["sending", "behind"].includes(e.stage ?? "") || undefined,
      stands: e.stands,
    };
  if (e.previous) {
    const { actor, id, superseded, elapsed } = e.previous;
    const text = [
      agentName(actor),
      id.slice(0, 8),
      superseded ? tr("Superseded") : tr("Interrupted"),
      duration(elapsed),
    ].join(" · ");
    return { kind: "previous", key, within, text };
  }
  if (!e.progress) return message(state, id, e, key);
  const run = e.progress;
  return {
    kind: "progress",
    key,
    within,
    run,
    outcome: finished(run) ? outcome(state, run) : undefined,
    stands: e.stands,
  };
}

/**
 * The rows of a folded turn on two lines, or on one if nothing came of it yet.
 * @param {State} state
 * @param {string} id The conversation that shows it
 * @param {string | null | undefined} turn
 * @param {(Message | Previous | Progress | Working)[]} rows
 * @returns {Item[]}
 */
function fold(state, id, turn, rows) {
  const first = rows[0]?.kind === "message" ? rows[0] : undefined;
  const rest = first ? rows.slice(1) : rows;
  const written = rest.flatMap((r) => (r.kind === "message" ? r : []));
  const reply = written.findLast((r) => !r.mine);
  const work = rest.findLast((r) => r.kind === "progress");
  const run = work?.run ?? (reply && ending(state, reply.entry));
  if (!run && !reply) return first ? [first] : [];
  const { head, jobs, reason } = run ? outcome(state, run) : {};
  const over = !run || finished(run);
  const text =
    reason ??
    (over ? reply?.excerpt : (published(run)?.text ?? reply?.excerpt)) ??
    "";
  // A reply shows that it is over, and most waits name themselves.
  const told = reason
    ? ["queued", "waiting", "waiting_quota"].includes(run?.status ?? "")
    : over && text;
  const word = told ? undefined : head?.word;
  const name = head?.agent ?? reply?.name ?? "";
  const unread = written.find((r) => r.unread)?.unread;
  const { link, source } = reply?.entry ?? {};
  const place = link
    ? { id: link, entry: source }
    : run && { id: run.subject, entry: undefined };
  return [
    ...(first ? [first] : []),
    {
      kind: "folded",
      key: reply?.key ?? work?.key ?? "",
      run: reply ? undefined : run?.id,
      turn: { key: turn, label: tr("Expand turn") },
      open: place && place.id !== id ? place : undefined,
      mark: head?.mark,
      name,
      word,
      text,
      tone: reason ? (head?.mark === "failed" ? "red" : "amber") : undefined,
      jobs,
      clock: head?.clock && { ms: head.clock.ms, since: head.clock.since },
      time: reply?.time,
      label: [head?.label ?? name, jobs, unread, text]
        .filter(Boolean)
        .join(" · "),
      unread,
      actions: written.flatMap((r) => r.actions),
    },
  ];
}

/**
 * The rows of each turn. Its project is named once, at the request.
 * @param {State} state
 * @param {string} id
 * @param {Row[]} all
 */
function turns(state, id, all) {
  /** @type {{ turn?: string | null, folded: boolean, items: (Message | Previous | Progress | Working)[] }[]} */
  const groups = [];
  let named = false;
  /** Turns whose end is told by a note, which carries their state. */
  const noted = new Set();
  all.forEach((e, i) => {
    const { turn, folded = false, passed, progress } = e;
    let group = groups.at(-1);
    if (!group || !turn || group.turn !== turn) {
      groups.push((group = { turn, folded, items: [] }));
      named = false;
    }
    if (passed || (progress && noted.has(turn + "\n" + progress.id))) return;
    const item = row(state, id, e, e.id || "row" + i);
    if (item.kind === "message") {
      if (item.outcome) noted.add(turn + "\n" + item.entry.run);
      if (named) item.source = undefined;
      named ||= !!item.source;
    }
    group.items.push(item);
  });
  return groups;
}

// Measure the reply itself. A tall card can be partly hidden even when
// the entire reply has been read. Keep the row after acknowledgement.
/**
 * @param {State} state
 * @param {string} id
 * @param {Item} item
 * @returns {Item[]}
 */
function withPreview(state, id, item) {
  if (item.kind !== "progress" || item.outcome) return [item];
  const { run } = item;
  const p = replyPreview(run);
  if (!p?.readId || p.truncated !== false) return [item];
  const entry = {
    id: p.readId,
    run: run.id,
    subject: run.subject,
    turn: item.within,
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
  /**
   * Page back to an entry, with at least `above` more in front of it.
   * @param {State} state @param {string} id @param {string} entry
   */
  function find(state, id, entry, above = 0) {
    const rows = messages(state, id, toggles);
    const index = rows.findIndex((e) => e.id === entry);
    if (index < 0) return;
    limit = Math.max(limit, rows.length - index + above);
    const { turn, folded, passed } = rows[index];
    // What stays of the turn when it is folded.
    const first = rows.find((e) => e.turn === turn)?.id;
    return { turn, folded, first, key: passed ? first : entry };
  }
  return {
    // Fold or unfold a turn. Keep the pressed row in place meanwhile.
    toggle,
    /**
     * Fold or unfold every turn. Later ones start as usual.
     * @param {State} state @param {string} id @param {boolean} folded
     */
    foldAll(state, id, folded) {
      const turns = new Map(
        messages(state, id, toggles).map((e) => [e.turn, e.folded]),
      );
      for (const [turn, now] of turns)
        if (turn && !!now !== folded) toggle(turn);
    },
    earlier() {
      limit += PAGE;
    },
    // Another conversation starts at its end again.
    leave() {
      limit = PAGE;
    },
    /**
     * Page back to an entry and unfold its turn. The caller then scrolls to
     * the returned row and highlights it. A turn that shows its work has none
     * for the note that passed it on, and its request stands for it. Without
     * a key the entry is gone.
     * @param {State} state @param {string} id @param {string} entry
     */
    show(state, id, entry) {
      const found = find(state, id, entry);
      if (found?.folded) toggle(found.turn);
      return found?.key;
    },
    /**
     * Page back to a message that the reader left, or to the first `fresh`
     * one, with a page above it. A turn unfolds if it hides the message that
     * was left, which it can only do after a new start. Returns the row that
     * stands for the message, or nothing if it is gone.
     * @param {State} state @param {string} id @param {string} entry
     */
    reach(state, id, entry, fresh = false) {
      const found = find(state, id, entry, PAGE);
      if (!found?.folded || found.first === entry) return found?.key;
      if (fresh) return found.first;
      toggle(found.turn);
      return found.key;
    },
    /**
     * @param {State} state
     * @param {string} id
     * @param {{ has(key: string): boolean }} [mounted] The rows on display,
     * for a reader who is not at the end. New entries then push none out.
     * @param {import("./position.js").Reader} [reader] What they have seen.
     * @param {import("./draft.js").Sent} [sent] The messages on their way.
     */
    view(state, id, mounted, reader, sent) {
      const all = withPending(state, id, toggles, sent);
      // The question of an answer that is under way waits for nothing.
      state = answered(state, sent?.messages);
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
      const since = reader && unseen(all, reader);
      /** @type {{ id: string, row: string }[]} */
      const news = [];
      /** @type {Item[]} */
      const rows = [];
      for (const { turn, folded, items } of turns(
        state,
        id,
        all.slice(-limit),
      )) {
        const shown = folded ? fold(state, id, turn, items) : items;
        // A folded turn is one thing to look at, from its request on.
        let line = -1;
        items.forEach(({ kind, key }, i) => {
          if (kind !== "message") return;
          if (since?.news.has(key))
            news.push({ id: key, row: folded ? shown[0].key : key });
          if (key === reader?.line) line = folded ? 0 : i;
        });
        if (line < 0) rows.push(...shown);
        else
          rows.push(
            ...shown.slice(0, line),
            { kind: "news", key: LINE, text: tr("New since your last visit") },
            ...shown.slice(line),
          );
      }
      // Anchor the first day to the actual history, even while the
      // preceding messages are outside the page. Otherwise a date appears
      // and disappears above the same entry as the user pages backwards.
      let previousAt;
      for (let i = all.length - limit - 1; i >= 0; i--) {
        const earlier = all[i];
        if (
          earlier.at &&
          !earlier.progress &&
          !earlier.previous &&
          !earlier.work
        ) {
          previousAt = earlier.at;
          break;
        }
      }
      return {
        previousAt,
        // Offer earlier messages.
        more: all.length > limit,
        rows: [...rows, ...untimed(state, id)].flatMap((item) =>
          withPreview(state, id, item),
        ),
        // The new messages on this page that the reader has not seen, each
        // with the row to look at, and the last one before them.
        news,
        last: since?.last,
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
