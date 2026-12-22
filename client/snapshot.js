/**
 * The daemon's state as a snapshot carries it. src/server/browser-state.ts
 * selects the fields and src/core/ defines them. The daemon sends more than
 * this. Add a field here when a shared module or a screen starts to read it.
 * A daemon can be older or newer than its client. Mark a field optional when
 * an older one omits it, and expect values that are not listed.
 *
 * @typedef {object} Subject
 * @property {string} id
 * @property {string} title
 * @property {string} [delegation] "off", or missing while delegation.yaml applies.
 *
 * @typedef {object} Entry
 * @property {string} [id] Unique within a subject. A mirrored reply shares it.
 * @property {string} subject
 * @property {string} role
 * @property {string} text
 * @property {string} [run] The exchange's ID for a console entry.
 * @property {boolean} [pendingAnswer]
 *
 * @typedef {object} Run
 * @property {string} id
 * @property {string} subject
 * @property {string} [parent] The delegated turn that owns this job.
 * @property {string} status queued, running, waiting_quota, delegated,
 *   waiting, uncertain, completed, cancelled or failed.
 *
 * @typedef {object} Notice
 * @property {string} id The entry it announces.
 * @property {string} source The run or step that raised it.
 * @property {string} subject
 * @property {string} kind unread, question, confirmation or review.
 * @property {boolean} [needs] It waits for a decision.
 * @property {boolean} [requiresResolution]
 * @property {boolean} [muted]
 *
 * @typedef {object} Exchange
 * @property {string} id
 * @property {string} status queued, running or done.
 * @property {string} [kind] How the console answered, such as direct.
 * @property {string} [answer]
 *
 * @typedef {object} State
 * @property {number} throughSeq
 * @property {string} [language]
 * @property {{ subjects?: string[] }} [features] The commands this daemon offers.
 * @property {boolean} [delegationAvailable]
 * @property {Subject[]} subjects
 * @property {Entry[]} entries
 * @property {Run[]} runs
 * @property {Notice[]} inbox
 * @property {Exchange[]} exchanges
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
