/**
 * Send commands so that a lost response cannot repeat one. The daemon
 * records a request ID once. Until a response arrives, the same command
 * keeps its ID.
 * @param {{ api(path: string, body: object): Promise<any>, update(): Promise<void> }} client
 * @param {() => string} newId A fresh, unguessable request ID
 */
export function commands(client, newId) {
  /** @type {Map<string, { body: string, requestId: string }>} */
  const unconfirmed = new Map();
  const busy = new Set();
  /**
   * Resolve after the snapshot includes the command. Resolve to undefined
   * without sending while the same path has one in flight.
   * @param {string} path
   * @param {object} data
   */
  return async function submit(path, data) {
    if (busy.has(path)) return;
    const body = JSON.stringify(data);
    let saved = unconfirmed.get(path);
    if (saved?.body !== body) {
      saved = { body, requestId: newId() };
      unconfirmed.set(path, saved);
    }
    busy.add(path);
    try {
      const result = await client.api(path, {
        requestId: saved.requestId,
        ...data,
      });
      unconfirmed.delete(path);
      await client.update();
      return result;
    } catch (e) {
      if (/** @type {any} */ (e)?.kind === "rejected") unconfirmed.delete(path);
      throw e;
    } finally {
      busy.delete(path);
    }
  };
}
