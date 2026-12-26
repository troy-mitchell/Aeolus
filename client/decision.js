import { choice, deletes, spoken } from "./archive.js";
import { agentName, attention, folder, quietReview, title } from "./model.js";
import { summary } from "./markdown.js";
import { read } from "./transcript.js";
import { date, number, tr } from "./text.js";

/**
 * @typedef {import("./run.js").Request} Request
 * @typedef {import("./snapshot.js").State} State
 * @typedef {import("./snapshot.js").Notice} Notice An inbox item
 * @typedef {{ subject: string, entry: string }} Target
 *   A message to open in its conversation
 * @typedef {{ agent?: string, text: string }} Source
 *   The agent of a conversation, and both its name and the directory
 */
/**
 * A question or confirmation. Without `prompt` the full text is missing, so
 * show only the notice. It must not be approved from its preview.
 * @typedef {object} Prompt
 * @property {string} title
 * @property {string} [notice]
 * @property {string} [prompt]
 * @property {Source} [source]
 * @property {string[]} choices
 * @property {boolean} multiple
 * @property {{ label: string, placeholder: string }} [custom] Accept free text
 * @property {{ key: string, label: string, primary?: boolean, danger?: boolean, apart?: boolean }[]} actions
 *   The one `apart` gives no answer. Keep it away from those that do.
 *   `danger` marks what destroys something
 * @property {Target} [open] Its conversation
 */
/**
 * @typedef {object} InboxRow
 * @property {string} key
 * @property {"question" | "alert" | "unread" | "quiet"} mark
 * @property {string} title
 * @property {Source} [source]
 * @property {string} text
 * @property {string} time Without the date if it is of today
 * @property {string} label All of this for a screen reader
 * @property {Notice} [decide] Press to answer it with `decisionForm()`
 * @property {Target} open Press to open it, unless it can be decided
 * @property {{ key: string, label: string, primary?: boolean, request?: Request }[]} actions
 *   The one without a request does the same as a press
 */
/**
 * @typedef {object} InboxSection
 * @property {string} key
 * @property {string} label
 * @property {InboxRow[]} rows
 * @property {{ label: string, requests: Request[] }} [all]
 *   Settles every row. Send one request after the other and stop at the first
 *   that fails
 */

/**
 * @param {State} state
 * @param {string} id
 * @returns {Source | undefined}
 */
function source(state, id) {
  const subject = state.subjects?.find((s) => s.id === id);
  if (!subject) return;
  const { adapter, cwd } = subject;
  return {
    agent: adapter,
    text: [agentName(adapter), folder(cwd)].filter(Boolean).join(" · "),
  };
}

/**
 * @param {State} state
 * @param {Notice} item
 * @returns {Prompt}
 */
function describe(state, item) {
  const confirmation = item.kind === "confirmation";
  const label = confirmation ? tr("Confirm") : tr("Question");
  const entry = state.entries.find((e) => e.id === item.id);
  if (confirmation && !entry)
    return {
      title: label,
      notice: tr("Full confirmation unavailable."),
      choices: [],
      multiple: false,
      actions: [],
    };
  const subject = state.subjects?.find((s) => s.id === item.subject);
  const { form } = item;
  const text =
    entry?.text ??
    state.exchanges.find((x) => x.id === item.source)?.answer ??
    item.text ??
    "";
  const actions = [];
  // Aeolus asks these itself. An architect's own question has no refusal.
  if (
    item.subject === "main" ||
    /^(inspection|direction|architect-wait):/.test(item.source)
  )
    actions.push({ key: "decline", label: tr("Decline"), apart: true });
  if (confirmation)
    actions.push({
      key: "approve",
      label: tr("Approve"),
      primary: true,
      ...(deletes(text) && { danger: true }),
    });
  else {
    if (item.replyOptions)
      actions.push(
        { key: "clarify", label: tr("Clarify") },
        { key: "supplement", label: tr("Supplement") },
      );
    actions.push({ key: "send", label: tr("Send"), primary: true });
  }
  return {
    title: subject?.title || label,
    prompt: spoken(text),
    source: source(state, item.subject),
    choices: form?.choices.map((c) => choice(text, c)) ?? [],
    multiple: !!form?.multiple,
    custom:
      item.kind === "question" && (!form || form.custom)
        ? {
            label: tr("Answer"),
            placeholder: form?.choices.length
              ? tr("Or write your own answer…")
              : tr("Write your answer…"),
          }
        : undefined,
    actions,
    open: subject && { subject: item.subject, entry: item.id },
  };
}

/**
 * Answer one inbox item. `view` holds the user's choices and text. Keep the
 * text under `key` until the answer is confirmed. `begin` returns the request
 * to send, or leaves an `error` to show. It does nothing while a request is
 * on its way. Call `fail` if the daemon did not confirm the request.
 * @param {State} state
 * @param {Notice} item
 */
export function decisionForm(state, item) {
  const prompt = describe(state, item);
  const selected = new Set();
  let text = "",
    sending = false;
  /** @type {"answer" | "changed" | "delivery" | undefined} */
  let problem;
  /** @param {string} action */
  function answer(action) {
    if (action === "approve" || action === "decline")
      return { decision: action };
    const choices = prompt.choices.flatMap((_, i) =>
      selected.has(i) ? [i] : [],
    );
    if (!!choices.length === !!text.trim()) return;
    const mode = action === "send" ? undefined : action;
    return choices.length ? { choices, mode } : { text, mode };
  }
  // Only a local validation warning can be resolved by editing the answer.
  function warning() {
    if (problem === "answer" && !answer("send"))
      return tr("Choose an option or enter an answer");
    if (problem === "changed") return tr("Question changed. Open Inbox again.");
    if (problem === "delivery") return tr("Response not confirmed");
  }
  return {
    ...prompt,
    key: item.id + "." + item.questionId,
    view: () => ({
      selected: prompt.choices.map((_, i) => selected.has(i)),
      text,
      error: warning(),
      sending,
    }),
    /**
     * Choose an option, or take it back. The only choice of a list can go
     * again where a text may take its place.
     * @param {number} index
     */
    choose(index) {
      if ((prompt.multiple || prompt.custom) && selected.delete(index)) return;
      if (!prompt.multiple) selected.clear();
      selected.add(index);
    },
    /** @param {string} value */
    write(value) {
      text = value;
    },
    /**
     * @param {string} action A key from `actions`
     * @param {State | null | undefined} latest The newest snapshot
     * @returns {Request | undefined}
     */
    begin(action, latest) {
      if (sending) return;
      const body = answer(action);
      const current = latest?.inbox.some(
        (i) =>
          i.id === item.id &&
          i.subject === item.subject &&
          i.questionId === item.questionId,
      );
      problem = !body ? "answer" : current ? undefined : "changed";
      if (problem) return;
      sending = true;
      return {
        path: "inbox/" + item.id + "/answer",
        body: { questionId: item.questionId, ...body },
      };
    },
    fail() {
      sending = false;
      problem = "delivery";
    },
  };
}

/** The time alone for what is of today. @param {number | undefined} at @param {number} now */
function when(at, now) {
  const day = (/** @type {number} */ ms) => new Date(ms).toDateString();
  return date(at, !at || day(at) !== day(now));
}

/**
 * @param {State} state
 * @param {Pick<Notice, "id" | "subject" | "text" | "at">} item
 * @param {number} now
 * @param {Pick<InboxRow, "mark" | "decide" | "actions">} kind
 * @returns {InboxRow}
 */
function row(state, item, now, kind) {
  const name = title(state, item.subject),
    from = source(state, item.subject),
    text = summary(spoken(item.text ?? ""));
  return {
    key: item.id,
    title: name,
    source: from,
    text,
    time: when(item.at, now),
    label: [name, from?.text, date(item.at, true), text]
      .filter(Boolean)
      .join(" · "),
    open: { subject: item.subject, entry: item.id },
    ...kind,
  };
}

/** @param {State} state @param {Notice} item @param {number} now */
function notice(state, item, now) {
  /** @type {InboxRow["actions"]} */
  const actions = [];
  const { id, needs, muted, questionId } = item;
  const decide = questionId && !item.requiresResolution ? item : undefined;
  if (!needs)
    actions.push({ key: "read", label: tr("Mark read"), request: read(id) });
  else if (questionId) {
    const key = muted ? "restore" : "ignore";
    if (state.features?.inbox?.includes(key))
      actions.push({
        key,
        label: muted ? tr("Restore") : tr("Ignore"),
        request: { path: "inbox/" + id + "/" + key, body: { questionId } },
      });
    if (decide && !muted)
      actions.push({
        key: "answer",
        label: item.kind === "confirmation" ? tr("Review") : tr("Answer"),
        primary: true,
      });
  }
  return row(state, item, now, {
    mark: !needs ? "unread" : questionId ? "question" : "alert",
    decide,
    actions,
  });
}

/**
 * The inbox page, without the sections that have nothing. What needs the user
 * comes first. Running work is there only while it has a reminder.
 * @param {State} state
 * @returns {InboxSection[]}
 */
export function inbox(state, now = Date.now()) {
  const [needs, unread, running] = attention(state);
  const ignored = state.inbox.filter((i) => i.muted);
  /** @type {(items: Notice[]) => InboxRow[]} */
  const notices = (items) => items.map((i) => notice(state, i, now));
  const reminders = running.flatMap((run) => {
    const quiet = quietReview(run);
    if (!quiet) return [];
    return row(state, { at: run.started, ...quiet }, now, {
      mark: "quiet",
      actions: [
        {
          key: "dismiss",
          label: tr("Dismiss reminder"),
          request: read(quiet.id),
        },
      ],
    });
  });
  /** @type {[string, string, InboxRow[]][]} */
  const sections = [
    ["needs", tr("Needs you"), notices(needs)],
    ["quiet", tr("Quiet"), reminders],
    ["unread", tr("Unread"), notices(unread)],
    ["ignored", tr("Ignored"), notices(ignored)],
  ];
  return sections
    .filter(([, , rows]) => rows.length)
    .map(([key, label, rows]) => ({
      key,
      label: label + " · " + number(rows.length),
      rows,
      all:
        key === "unread" && rows.length > 1
          ? {
              label: tr("Mark all read"),
              requests: rows.map((r) => read(r.key)),
            }
          : undefined,
    }));
}
