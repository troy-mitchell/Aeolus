// The confirmation before a conversation is deleted: what goes, what stays
// and what became of the request. The daemon decides both lists. The terminal
// lists the same facts in the same order in tui/src/view/delete.rs.
import { identity } from "./appearance.js";
import { resting } from "./archive.js";
import { agentName } from "./model.js";
import { number, tr } from "./text.js";

/**
 * @typedef {import("./snapshot.js").State} State
 *
 * The daemon's answer to `subjects/{id}/deletion`.
 * @typedef {object} Preview
 * @property {string} title
 * @property {string} cwd
 * @property {string} [blocked] active, uncertain, rotating or busy.
 * @property {number} waiting
 * @property {{ adopted: number, clients: { client: string, created: number, adopted: number, unsupported: number }[] }} sessions
 * @property {{ path: string, branch: string }[]} worktrees
 * @property {string} stamp What the daemon compares before it deletes.
 *
 * @typedef {{ key: string, text: string, items?: { key: string, text: string }[] }} Fact
 * @typedef {{ key: "gone" | "kept", label: string, rows: Fact[] }} Group
 *
 * @typedef {object} View
 * @property {import("./appearance.js").Identity} [mark]
 * @property {string} title
 * @property {string} directory
 * @property {string} [alert] Why it cannot go on, or what just happened.
 * @property {string} [loading]
 * @property {Group[]} groups
 * @property {{ label: string, on: boolean, enabled: boolean }} [adopted] The offer to include sessions that were opened elsewhere.
 * @property {string} [warning]
 * @property {{ key: "delete" | "check", label: string, enabled: boolean, busy: boolean }} action
 * @property {number} [after] When the action becomes available by itself.
 */

/**
 * A double press can reach a button that appeared below it. A new list has to
 * be on the screen for this time before it can be confirmed.
 */
export const HOLD = 1000;

/** Whether this daemon can delete the conversation. @param {State} state @param {string} id */
export const deletable = (state, id) =>
  id !== "main" &&
  !!state.features?.subjects?.includes("delete") &&
  !!listed(state, id);

/** An archived conversation can be deleted as well. @param {State} state @param {string} id */
const listed = (state, id) =>
  state.subjects.find((s) => s.id === id) ?? resting(state, id);

/** How the user can go on. @param {string} blocked */
function reason(blocked) {
  switch (blocked) {
    case "active":
      return tr(
        "Work is in progress. Stop it before you delete this conversation.",
      );
    case "uncertain":
      return tr(
        "The outcome of the last work is unknown. Resolve it before you delete this conversation.",
      );
    case "rotating":
      return tr(
        "A session rotation is pending. Try again when it has finished.",
      );
    default:
      return tr(
        "A worktree operation or another deletion is in progress. Try again.",
      );
  }
}

/**
 * @param {Preview} preview
 * @param {boolean} adopted
 * @returns {Group[]}
 */
function contents({ waiting, sessions, worktrees }, adopted) {
  /** @param {string} key @param {string} label @param {"created" | "adopted" | "unsupported"} kind @returns {Fact[]} */
  const native = (key, label, kind) => {
    const clients = sessions.clients
      .filter((c) => c[kind] > 0)
      .map((c) => agentName(c.client) + " " + number(c[kind]));
    return clients.length
      ? [{ key, text: [label, ...clients].join(" · ") }]
      : [];
  };
  const external = native(
    "adopted",
    tr("Sessions opened outside Aeolus"),
    "adopted",
  );
  return [
    {
      key: "gone",
      label: tr("Will be deleted"),
      rows: [
        { key: "messages", text: tr("Messages, runs and results") },
        ...(waiting > 0
          ? [
              {
                key: "waiting",
                text:
                  tr("Waiting messages and questions") +
                  " · " +
                  number(waiting),
              },
            ]
          : []),
        ...native("created", tr("Native sessions"), "created"),
        ...(adopted ? external : []),
      ],
    },
    {
      key: "kept",
      label: tr("Will stay"),
      rows: [
        { key: "project", text: tr("Project directory and Git history") },
        ...(adopted ? [] : external),
        ...native(
          "unsupported",
          tr("Sessions that their client cannot delete"),
          "unsupported",
        ),
        ...(worktrees.length
          ? [
              {
                key: "worktrees",
                text: tr("Worktrees with local work"),
                items: worktrees.map(({ path, branch }) => ({
                  key: path,
                  text: path + " · " + branch,
                })),
              },
            ]
          : []),
      ],
    },
  ];
}

/**
 * One open confirmation. It starts without a list: read `source` and pass the
 * answer to `loaded` or its refusal to `unread`. `begin` returns the request
 * for `commands()`, if any. Pass its outcome to `settle`.
 * @param {string} id
 */
export function deletion(id) {
  /** @type {"loading" | "failed" | "ready" | "sending"} */
  let step = "loading";
  /** @type {Preview | undefined} */
  let preview;
  let adopted = false;
  /** @type {string | undefined} */
  let note;
  /** The response to this list's confirmation was lost. */
  let unsure = false;
  let after = 0;

  /** @param {string} message */
  const daemon = (message) => tr(message.replace(/^Error: /, ""));
  /** @param {string} [why] */
  function reload(why) {
    step = "loading";
    preview = undefined;
    adopted = unsure = false;
    note = why;
  }
  const again = () =>
    step === "failed" || (step === "ready" && !!preview?.blocked);
  /** @param {string} [refusal] The daemon's message, if it gave one */
  function unread(refusal) {
    step = "failed";
    note =
      refusal === undefined
        ? tr("Could not read what would be deleted.")
        : daemon(refusal);
  }
  const deleted = () => tr("Deleted") + " · " + (preview?.title ?? "");
  /** @param {boolean} online @returns {string | undefined} */
  function alert(online) {
    if (step === "sending") return;
    if (!online)
      return unsure
        ? tr(
            "Offline. The deletion is not confirmed. Try again after reconnecting.",
          )
        : tr("Offline. Nothing was deleted.");
    return preview?.blocked ? reason(preview.blocked) : note;
  }

  return {
    /** Where to read what would be deleted. */
    source: "subjects/" + id + "/deletion",
    /** @param {any} answer @param {number} now */
    loaded(answer, now) {
      if (typeof answer?.stamp !== "string") return unread();
      preview = answer;
      step = "ready";
      after = now + HOLD;
    },
    unread,
    /** Read the list again. Every choice starts over with it. */
    check() {
      if (!again()) return false;
      reload();
      return true;
    },
    /** Also delete the sessions that were opened elsewhere. @param {boolean} on */
    include(on) {
      if (step !== "ready") return;
      adopted = on;
      unsure = false;
      note = undefined;
    },
    /** @param {boolean} online @param {number} now */
    begin(online, now) {
      if (step !== "ready" || !preview || preview.blocked) return;
      if (!online || now < after) return;
      step = "sending";
      note = undefined;
      return {
        path: "subjects/" + id + "/delete",
        body: { stamp: preview.stamp, adopted },
      };
    },
    /**
     * `say` is for a toast: the conversation is gone, or the user closed the
     * confirmation before the answer. `read` asks for a new list, because
     * something changed.
     * @param {State} state The newest one, after the outcome
     * @param {import("./commands.js").Outcome} outcome
     * @returns {{ done?: boolean, read?: boolean, say?: string }}
     */
    settle(state, { result, note: message, refused }) {
      if (refused) {
        reload(daemon(message ?? ""));
        return { read: true, say: note };
      }
      if (result || (message && !listed(state, id)))
        return { done: true, say: deleted() };
      step = "ready";
      unsure = true;
      note = tr("Not confirmed. Delete again to repeat the same request.");
      // Without a message this client signed out or repeats itself.
      return message ? { say: note } : {};
    },
    /** What to say when a snapshot no longer has the conversation. */
    ended() {
      // The request in flight says it itself.
      if (step === "sending") return;
      return unsure
        ? deleted()
        : tr("Conversation removed from the subject list");
    },
    /** @param {State} state @param {boolean} online @param {number} now @returns {View} */
    view(state, online, now) {
      const subject = listed(state, id);
      const ready = step === "ready" && !preview?.blocked;
      const offer = ready || step === "sending";
      return {
        mark: subject && identity(subject),
        title: preview?.title ?? subject?.title ?? "",
        directory: preview?.cwd ?? subject?.cwd ?? "",
        alert: alert(online),
        loading: step === "loading" ? tr("Loading…") : undefined,
        groups: preview ? contents(preview, adopted) : [],
        adopted:
          preview && offer && preview.sessions.adopted > 0
            ? {
                label: tr("Also delete sessions opened outside Aeolus"),
                on: adopted,
                enabled: ready,
              }
            : undefined,
        warning: offer ? tr("This cannot be undone.") : undefined,
        action: again()
          ? {
              key: "check",
              label: tr("Check again"),
              enabled: online,
              busy: false,
            }
          : {
              key: "delete",
              label:
                step === "sending"
                  ? tr("Deleting…")
                  : tr("Delete conversation"),
              enabled: ready && online && now >= after,
              busy: step === "sending",
            },
        after: ready && now < after ? after : undefined,
      };
    },
  };
}
