import { attention, quietReview } from "./model.js";
import { agentName, folder, title } from "./names.js";
import { date, number, tr } from "./text.js";

/**
 * @typedef {import("./run.js").Request} Request
 * @typedef {{
 *   id: string, subject: string, source: string, kind: string, text: string,
 *   at?: number, questionId?: string, needs?: boolean, muted?: boolean,
 *   requiresResolution?: boolean, replyOptions?: boolean,
 *   form?: { choices: string[], multiple?: boolean, custom?: boolean },
 * }} Notice An inbox item of the snapshot
 * @typedef {import("./run.js").State & {
 *   inbox: Notice[],
 *   entries: { id?: string, text: string }[],
 *   exchanges: { id: string, answer?: string }[],
 * }} State
 * @typedef {{ subject: string, entry: string }} Target
 *   A message to open in its conversation
 */
/**
 * A question or confirmation. Without `prompt` the full text is missing, so
 * show only the notice. It must not be approved from its preview.
 * @typedef {object} Prompt
 * @property {string} title
 * @property {string} [notice]
 * @property {string} [prompt]
 * @property {{ agent?: string, text: string }} [source]
 * @property {string[]} choices
 * @property {boolean} multiple
 * @property {{ label: string, placeholder: string }} [custom] Accept free text
 * @property {{ key: string, label: string, primary?: boolean }[]} actions
 * @property {Target} [open] Its conversation
 */
/**
 * @typedef {object} InboxRow
 * @property {string} key
 * @property {string} title
 * @property {string} text
 * @property {string} time
 * @property {string} [reminder]
 * @property {Notice} [decide] Press to answer it with `decisionForm()`
 * @property {Target} open Press to open it, unless it can be decided
 * @property {{ key: string, label: string, request?: Request }[]} actions
 *   The one without a request opens the message
 */
/**
 * @typedef {object} InboxSection
 * @property {string} key
 * @property {string} label
 * @property {string} [empty]
 * @property {InboxRow[]} rows
 */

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
      notice: tr("Full confirmation unavailable. Esc to close."),
      choices: [],
      multiple: false,
      actions: [],
    };
  const subject = state.subjects?.find((s) => s.id === item.subject);
  const { form } = item;
  const actions = [];
  // Aeolus asks these itself. An architect's own question has no refusal.
  if (
    item.subject === "main" ||
    /^(inspection|direction|architect-wait):/.test(item.source)
  )
    actions.push({ key: "decline", label: tr("Decline") });
  if (confirmation)
    actions.push({ key: "approve", label: tr("Approve"), primary: true });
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
    prompt:
      entry?.text ??
      state.exchanges.find((x) => x.id === item.source)?.answer ??
      item.text,
    source: subject && {
      agent: subject.adapter,
      text: [agentName(subject.adapter), folder(subject.cwd), label]
        .filter(Boolean)
        .join(" · "),
    },
    choices: form?.choices ?? [],
    multiple: !!form?.multiple,
    custom:
      item.kind === "question" && (!form || form.custom)
        ? {
            label: tr("Answer"),
            placeholder: tr("Or write your own answer…"),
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
  /** @type {string | undefined} */
  let error;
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
  return {
    ...prompt,
    key: item.id + "." + item.questionId,
    view: () => ({
      selected: prompt.choices.map((_, i) => selected.has(i)),
      text,
      error,
      sending,
    }),
    /** @param {number} index */
    choose(index) {
      if (prompt.multiple && selected.delete(index)) return;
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
      error = !body
        ? tr("Choose an option or enter an answer")
        : current
          ? undefined
          : tr("Question changed. Esc to close.");
      if (error) return;
      sending = true;
      return {
        path: "inbox/" + item.id + "/answer",
        body: { questionId: item.questionId, ...body },
      };
    },
    fail() {
      sending = false;
      error = tr("Response not confirmed");
    },
  };
}

/**
 * @param {State} state
 * @param {Notice & { started?: number }} item
 * @param {import("./run.js").Run} [run] The item itself if it is a turn
 * @returns {InboxRow}
 */
function row(state, item, run) {
  /** @type {{ id: string, text: string } | undefined} */
  const quiet = quietReview(run);
  /** @type {(id: string) => Request} */
  const read = (id) => ({ path: "inbox/" + id + "/read", body: {} });
  /** @type {InboxRow["actions"]} */
  const actions = [];
  if (run) {
    if (quiet)
      actions.push({
        key: "dismiss",
        label: tr("Dismiss reminder"),
        request: read(quiet.id),
      });
  } else if (!item.needs)
    actions.push({
      key: "read",
      label: tr("Mark read"),
      request: read(item.id),
    });
  else if (item.questionId) {
    actions.push({ key: "open", label: tr("Open") });
    const key = item.muted ? "restore" : "ignore";
    if (state.features?.inbox?.includes(key))
      actions.push({
        key,
        label: item.muted ? tr("Restore") : tr("Ignore"),
        request: {
          path: "inbox/" + item.id + "/" + key,
          body: { questionId: item.questionId },
        },
      });
  }
  return {
    key: item.id,
    title: title(state, item.subject),
    text: item.text,
    time: date(item.at || item.started, true),
    reminder: quiet && tr("Quiet") + " · " + quiet.text,
    // A turn may keep the ID of a question it already got an answer to.
    decide:
      !run && item.questionId && !item.requiresResolution ? item : undefined,
    open: { subject: item.subject, entry: quiet?.id ?? item.id },
    actions,
  };
}

/**
 * The inbox page. Ignored questions have a section only while there are any.
 * @param {State} state
 * @returns {InboxSection[]}
 */
export function inbox(state) {
  const [needs, unread, running] = attention(state);
  const ignored = state.inbox.filter((i) => i.muted);
  /** @type {(key: string, label: string, rows: InboxRow[], empty?: string) => InboxSection} */
  const section = (key, label, rows, empty) => ({
    key,
    label: label + " · " + number(rows.length),
    empty: rows.length ? undefined : empty,
    rows,
  });
  /** @type {(items: Notice[]) => InboxRow[]} */
  const notices = (items) => items.map((i) => row(state, i));
  /** @type {InboxRow[]} */
  const turns = running.map((/** @type {any} */ r) => row(state, r, r));
  const sections = [
    section("needs", tr("Needs you"), notices(needs), tr("No pending items")),
    section("unread", tr("Unread"), notices(unread), tr("No unread replies")),
    section("running", tr("Running"), turns, tr("No active work")),
  ];
  if (ignored.length)
    sections.push(section("ignored", tr("Ignored"), notices(ignored)));
  return sections;
}
