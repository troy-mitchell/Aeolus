/**
 * The state fields a snapshot always carries. Screens read more of them.
 * @typedef {object} State
 * @property {number} throughSeq
 * @property {string} [language]
 * @property {{ id?: string, subject: string, role: string, text: string }[]} entries
 *
 * @typedef {object} Snapshot
 * @property {string} revision
 * @property {State} state
 */

/**
 * Apply a full snapshot or a positional patch to the exact revision before it.
 * @param {Snapshot | undefined} previous
 * @param {any} response
 * @returns {Snapshot}
 */
export function merge(previous, response) {
  if (!response.base && response.entryTextRefs === 1) {
    const { state, revision } = response;
    // Resolve only one hop within this response. Keep the materialized
    // strings even if a later patch removes or reorders the source rows.
    /** @param {any[]} rows @param {string[]} fields */
    const restore = (rows, fields) =>
      rows.map((row) => {
        let restored = row;
        for (const field of fields) {
          const i = row[field];
          if (typeof i !== "number") continue;
          const text = state.entries[i]?.text;
          if (!Number.isSafeInteger(i) || typeof text !== "string")
            throw Error("Invalid text reference");
          restored = { ...restored, [field]: text };
        }
        return restored;
      });
    return {
      revision,
      state: {
        ...state,
        entries: restore(state.entries, ["text"]),
        runs: restore(state.runs, ["text", "result"]),
        exchanges: restore(state.exchanges, ["text", "answer"]),
      },
    };
  }
  if (!response.base) return response;
  if (!previous || response.base !== previous.revision)
    throw Error("Stale update");
  /** @type {any} */
  const state = { ...previous.state, ...response.state };
  for (const key of Object.keys(response.patch)) {
    const { length, edits } = response.patch[key];
    const next = state[key].slice(0, length);
    for (const [index, row] of edits) next[index] = row;
    state[key] = next;
  }
  return { revision: response.revision, state };
}

/**
 * An update requested during a read must wait for a later read. In
 * particular, a POST receipt can arrive while a pre-command snapshot is in
 * flight.
 * @param {() => Promise<void>} read
 * @returns {() => Promise<void>}
 */
export function coalesce(read) {
  /** @type {Promise<void> | undefined} */
  let current;
  /** @type {Promise<void> | undefined} */
  let next;
  /** @returns {Promise<void>} */
  function update() {
    if (current) {
      next ??= current.then(() => {
        next = undefined;
        return update();
      });
      return next;
    }
    current = read().finally(() => {
      current = undefined;
    });
    return current;
  }
  return update;
}
