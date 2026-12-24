// What a client keeps for a conversation: drafts, answers, unconfirmed
// requests and the reading position. All of it ends when the conversation is
// deleted, on every device.
import { placesKey, without } from "./position.js";

/**
 * @typedef {import("./snapshot.js").State} State
 *
 * The device's own storage for one daemon.
 * @typedef {object} Area
 * @property {(key: string) => string | null} get
 * @property {(key: string, value: string) => void} set
 * @property {(key: string) => void} remove
 * @property {() => string[]} keys
 */

// Some keys name only a run or an inbox item, which a later snapshot no
// longer has. A record under this prefix keeps their conversation.
const OWNER = "aeolus.owner.";

/** @param {string} text */
const parts = (text) => "." + text.replace(/[/ ]/g, ".") + ".";

/** Whether an ID is one of the parts of a key. @param {string} key @param {string} id */
const names = (key, id) => !!id && parts(key).includes(parts(id));

/**
 * The store of one daemon. Pass every snapshot to `follow`. It removes what
 * belongs to a conversation in the daemon's list of deleted ones. A
 * conversation that is only detached is not in that list and keeps all.
 * @param {Area} store
 */
export function stored(store) {
  /** @type {Pick<State, "subjects" | "inbox" | "runs">} */
  let now = { subjects: [], inbox: [], runs: [] };
  /** @type {Set<string>} */
  let deleted = new Set();
  /** @type {string | undefined} */
  let last;
  let followed = false;
  /** @type {Map<string, string>} */
  const owners = new Map();

  /** @param {string} key */
  function record(key) {
    if (owners.has(key) || now.subjects.some((s) => names(key, s.id))) return;
    const owner =
      now.inbox.find((i) => names(key, i.id)) ??
      now.runs.find((r) => names(key, r.id));
    if (!owner) return;
    store.set(OWNER + key, owner.subject);
    owners.set(key, owner.subject);
  }
  /** @param {string} key */
  function gone(key) {
    const owner = owners.get(key) ?? store.get(OWNER + key);
    if (owner && deleted.has(owner)) return true;
    for (const id of deleted) if (names(key, id)) return true;
    return false;
  }
  /** @param {string} key */
  function remove(key) {
    store.remove(key);
    store.remove(OWNER + key);
  }

  return {
    /** @param {string} key */
    get: (key) => store.get(key),
    /**
     * A screen can still write while its conversation disappears.
     * @param {string} key @param {string} value
     */
    set(key, value) {
      if (deleted.size && gone(key)) return;
      record(key);
      // One value holds the positions of all conversations.
      store.set(key, key === placesKey ? without(value, deleted) : value);
    },
    remove,
    /** @param {Pick<State, "subjects" | "inbox" | "runs" | "deleted">} state */
    follow(state) {
      now = state;
      const newest = state.deleted?.at(-1)?.id;
      if (followed && newest === last) return;
      last = newest;
      deleted = new Set(state.deleted?.map((d) => d.id));
      const keys = store
        .keys()
        .map((key) => (key.startsWith(OWNER) ? key.slice(OWNER.length) : key));
      for (const key of new Set(keys))
        if (gone(key)) remove(key);
        // Text of an earlier version has no record yet.
        else if (!followed) record(key);
      const places = store.get(placesKey) ?? "";
      const kept = without(places, deleted);
      if (kept !== places) store.set(placesKey, kept);
      followed = true;
    },
  };
}
