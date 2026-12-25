// Send each command once. The daemon records request IDs, so a send whose
// response was lost can repeat safely under its own ID.
import { tr } from "./text.js";

/**
 * What the daemon recorded for a command. Which of the IDs it has depends on
 * the command.
 * @typedef {{ subjectId?: string, runId?: string, exchangeId?: string, inputId?: string, itemId?: string, throughSeq?: number }} Receipt
 *
 * What became of a send. It is empty if the path already has a send in
 * flight or the client was abandoned.
 * @typedef {object} Outcome
 * @property {Receipt} [result] The snapshot already includes the command.
 * @property {string} [note] A message for the user. The draft stays.
 * @property {boolean} [refused] The note is the daemon's own. Nothing was done.
 * @property {string} [confirm] Nothing was sent. Ask this question and, if
 * the user agrees, submit the same command again with `replace`.
 *
 * What became of a message.
 * @typedef {object} Delivery
 * @property {Receipt} [result] The daemon has it.
 * @property {Promise<unknown>} [seen] Resolves after a snapshot that was read
 * later than the result.
 * @property {string} [note] The daemon's own words. It refused the message.
 */

/**
 * The daemon's message if it refused a request. After any other failure the
 * outcome is unknown and the request must keep its ID.
 * @param {any} error
 * @returns {string | undefined}
 */
export function refusal(error) {
  if (error?.rejected) return error.message;
}

/**
 * Commands of one connection. The store keeps an unconfirmed request, also
 * across a reload or the end of the process. Its methods may return promises.
 * @param {object} client
 * @param {(path: string, body: object) => Promise<Receipt>} client.api
 * @param {() => Promise<unknown>} client.update Read a snapshot that includes the command.
 * @param {{ get(key: string): any, set(key: string, value: string): any, remove(key: string): any }} client.store
 * @param {() => string} client.newId A fresh, unguessable ID.
 * @param {(id: string) => boolean} [client.settled] Whether the newest snapshot leaves nothing to read there.
 */
export function commands({ api, update, store, newId, settled }) {
  const inFlight = new Set();
  let abandoned = false;

  /** @param {string} path @param {object} body @returns {Promise<Outcome>} */
  async function send(path, body, replace = false) {
    const key = "aeolus.retry." + path;
    const data = JSON.stringify(body);
    const old = await store.get(key);
    const saved = old ? JSON.parse(old) : undefined;
    const same = !!saved && JSON.stringify(saved.data) === data;
    if (saved && !same && !replace)
      return {
        confirm: tr(
          "Previous send unconfirmed. Check the turn before editing this draft.",
        ),
      };
    const requestId = same ? saved.requestId : newId();
    if (abandoned) return {};
    await store.set(key, JSON.stringify({ requestId, data: body }));
    if (abandoned) return {};
    let result;
    try {
      result = await api(path, { requestId, ...body });
    } catch (e) {
      if (abandoned) return {};
      const refused = refusal(e);
      if (refused !== undefined) await store.remove(key);
      const failed =
        refused === undefined
          ? { note: tr("Response not confirmed") }
          : { note: refused, refused: true };
      const id = /^inbox\/(.+)\/read$/.exec(path)?.[1];
      if (id === undefined || !settled) return failed;
      // The refusal is newer than the snapshot on display.
      if (refused !== undefined) await update();
      if (abandoned) return {};
      if (!settled(id)) return failed;
      // Another client was faster, which is all that was wanted.
      await store.remove(key);
      return { result: {} };
    }
    if (abandoned) return {};
    await store.remove(key);
    await update();
    return abandoned ? {} : { result };
  }

  return {
    /**
     * The identity of a new message. The draft stores it together with the
     * text before the message leaves, so it needs no record here.
     */
    identify: () => newId(),
    /**
     * Send a message under its identity, for the first time or again. Without
     * a note or a result nobody knows whether it arrived. A snapshot that was
     * read since then can have the receipt, see `receipts` in connection.js.
     * Resolves with nothing if the client was abandoned.
     * @param {string} requestId @param {string} path @param {object} body
     * @returns {Promise<Delivery | undefined>}
     */
    async deliver(requestId, path, body) {
      if (abandoned) return;
      let result;
      try {
        result = await api(path, { requestId, ...body });
      } catch (e) {
        if (abandoned) return;
        const note = refusal(e);
        if (note !== undefined) return { note };
        // The next snapshot often knows more. Whoever has waited for an
        // answer until the time was up waits no longer for that.
        const read = update();
        if (/** @type {any} */ (e)?.kind !== "timeout") await read;
        return abandoned ? undefined : {};
      }
      if (!abandoned) return { result, seen: update() };
    },
    /** @type {typeof send} */
    async submit(path, body, replace) {
      if (abandoned || inFlight.has(path)) return {};
      inFlight.add(path);
      try {
        return await send(path, body, replace);
      } finally {
        inFlight.delete(path);
      }
    },
    // Sign out or connect elsewhere. Later results are ignored and leave
    // the stored request as it is.
    abandon() {
      abandoned = true;
    },
  };
}
