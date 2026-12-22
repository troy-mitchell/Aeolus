// Send each command once. The daemon records request IDs, so a send whose
// response was lost can repeat safely under its own ID.
import { tr } from "./text.js";

/**
 * @typedef {{ subjectId?: string, runId?: string, throughSeq?: number }} Receipt
 *
 * What became of a send. It is empty if the path already has a send in
 * flight or the client was abandoned.
 * @typedef {object} Outcome
 * @property {Receipt} [result] The snapshot already includes the command.
 * @property {string} [note] A message for the user. The draft stays.
 * @property {string} [confirm] Nothing was sent. Ask this question and, if
 * the user agrees, submit the same command again with `replace`.
 */

/**
 * The daemon's message if it refused a request. After any other failure the
 * outcome is unknown and the request must keep its ID. The browser's
 * connection flags a refusal, the native one names its kind.
 * @param {any} error
 * @returns {string | undefined}
 */
export function refusal(error) {
  if (error?.rejected || error?.kind === "rejected") return error.message;
}

/**
 * Commands of one connection. The store keeps an unconfirmed request, also
 * across a reload or the end of the process. Its methods may return promises.
 * @param {object} client
 * @param {(path: string, body: object) => Promise<Receipt>} client.api
 * @param {() => Promise<unknown>} client.update Read a snapshot that includes the command.
 * @param {{ get(key: string): any, set(key: string, value: string): any, remove(key: string): any }} client.store
 * @param {() => string} client.newId A fresh, unguessable ID.
 */
export function commands({ api, update, store, newId }) {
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
      return { note: refused ?? tr("Response not confirmed") };
    }
    if (abandoned) return {};
    await store.remove(key);
    await update();
    return abandoned ? {} : { result };
  }

  return {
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
