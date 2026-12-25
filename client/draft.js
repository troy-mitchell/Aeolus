// The draft of one conversation for every composer that shows it. A floating
// conversation and the full one can be mounted together for a moment. Only
// this object writes, so neither can overwrite or send again what the other
// one shows.
import { delivered, draftKey, edit, prepare } from "./compose.js";

/**
 * @typedef {import("./snapshot.js").State} State
 * @typedef {import("./snapshot.js").Notice} Notice
 * @typedef {import("./compose.js").Draft} Draft
 * @typedef {import("./compose.js").Mode} Mode
 * @typedef {import("./compose.js").Request} Request
 *
 * The part of stored() that a draft needs.
 * @typedef {object} Store
 * @property {(key: string) => string | null} get
 * @property {(key: string, value: string) => void} set
 * @property {(key: string) => void} remove
 * @property {(key: string, change: () => void) => () => void} watch
 *
 * What a composer draws. `sending` is the key of the mode that is on its way,
 * or "send" for the ordinary one.
 * @typedef {{ text: string, sending?: string }} Writing
 *
 * What only the client can do with a press.
 * @typedef {object} Outlets
 * @property {(note: string) => void} say
 * @property {(question: Notice) => void} ask Open the decision of a question.
 * @property {(request: Request, mode?: Mode) => Promise<unknown>} submit
 * Resolves with nothing if the draft must stay.
 */

/**
 * @param {Store} store
 * @param {string} id The conversation, "main" for the console
 * @param {() => State} state
 */
export function drafting(store, id, state) {
  const key = draftKey(id);
  /** @type {Set<() => void>} */
  const listeners = new Set();
  let ignore = () => {};
  /** @type {Writing} */
  let now = { text: "" };
  /** @returns {Draft | null} */
  const stored = () => JSON.parse(store.get(key) ?? "null");
  /** What another tab or an earlier visit left there. */
  function read() {
    const text = stored()?.text ?? "";
    if (text !== now.text) now = { ...now, text };
  }
  /** @param {Partial<Writing>} change */
  function show(change) {
    now = { ...now, ...change };
    for (const listener of [...listeners]) listener();
  }
  /** @param {string} text */
  function change(text) {
    // Another tab can have stored a text that no field here shows.
    const draft = edit(state(), id, now.text ? stored() : null, text);
    if (draft) store.set(key, JSON.stringify(draft));
    else store.remove(key);
    show({ text });
  }
  return {
    /** @returns {Writing} The same object until something changes. */
    get() {
      if (!listeners.size) read();
      return now;
    },
    /** @param {() => void} listener */
    subscribe(listener) {
      if (!listeners.size)
        ignore = store.watch(key, () => {
          read();
          show({});
        });
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) ignore();
      };
    },
    change,
    /**
     * Send what the composers show, once. The text stays until the daemon has
     * confirmed it, and text that was typed in the meantime stays after it.
     * Resolves to whether the draft was delivered.
     * @param {Mode | undefined} mode Without one it goes the ordinary way.
     * @param {Outlets} outlets
     */
    async send(mode, { say, ask, submit }) {
      if (now.sending) return false;
      const draft = stored();
      if (!draft || draft.text !== now.text) return false;
      const { request, question, note } = prepare(state(), id, draft, mode);
      if (note) say(note);
      if (question) ask(question);
      if (!request) return false;
      show({ sending: mode?.key ?? "send" });
      let receipt;
      try {
        receipt = await submit(request, mode);
      } finally {
        show({ sending: undefined });
      }
      if (!receipt || !delivered(stored(), draft)) return false;
      change("");
      return true;
    },
  };
}
