// Where a browser keeps something and until when. A page works with two areas:
// the storage of its tab, which ends with the tab, and the storage that all
// tabs of an address share.

/**
 * @typedef {object} Values
 * @property {(key: string) => string | null} get
 * @property {(key: string, value: string) => void} set
 * @property {(key: string) => void} remove
 *
 * @typedef {Values & { keys(): string[] }} Area
 *
 * The part of the browser's Storage that is used here.
 * @typedef {object} Source
 * @property {(key: string) => string | null} getItem
 * @property {(key: string, value: string) => void} setItem
 * @property {(key: string) => void} removeItem
 */

/**
 * An area that never throws. A browser can refuse to store anything, or a
 * value for which it has no room. The page then keeps the value itself.
 * @param {() => Source} open Blocked storage already fails here.
 * @returns {Area}
 */
export function area(open) {
  /** @type {Map<string, string>} */
  const page = new Map();
  /** @template T @param {(source: Source) => T} use @param {T} otherwise */
  function attempt(use, otherwise) {
    try {
      return use(open());
    } catch {
      return otherwise;
    }
  }
  return {
    get: (key) =>
      page.get(key) ?? attempt((source) => source.getItem(key), null),
    set(key, value) {
      page.delete(key);
      const stored = attempt((source) => {
        source.setItem(key, value);
        return true;
      }, false);
      if (stored) return;
      // The older value would come back after a reload.
      attempt((source) => source.removeItem(key), undefined);
      page.set(key, value);
    },
    remove(key) {
      page.delete(key);
      attempt((source) => source.removeItem(key), undefined);
    },
    keys: () => [
      ...new Set([...page.keys(), ...attempt((s) => Object.keys(s), [])]),
    ],
  };
}

/**
 * What a tab stores for its daemon, with a copy that outlives it while the
 * browser `keeps` such things. A tab reads its own value first. Without one it
 * shows the copy, which another tab can still change or remove. Which
 * conversation a value belongs to is the business of stored.js, one level up.
 * @param {Area} tab
 * @param {Area} local
 * @param {() => boolean} keeps
 * @param {string[]} [common] Keys whose newest value counts in every tab. They
 * have no copy of their own in a tab while the browser keeps them.
 */
export function mirrored(tab, local, keeps, common = []) {
  /** @param {string} key */
  const joint = (key) => keeps() && common.includes(key);
  /** What this tab itself holds. @param {string} key */
  const own = (key) => (joint(key) ? null : tab.get(key));
  return {
    /** @param {string} key */
    get: (key) => own(key) ?? (keeps() ? local.get(key) : null),
    /** @param {string} key @param {string} value */
    set(key, value) {
      if (!joint(key)) tab.set(key, value);
      if (keeps()) local.set(key, value);
    },
    /**
     * The user sent or cleared what this tab shows. The copy stays if it is
     * another text, which another tab wrote meanwhile.
     * @param {string} key
     */
    remove(key) {
      const text = own(key);
      tab.remove(key);
      if (keeps() && (text === null || text === local.get(key)))
        local.remove(key);
    },
    /** Remove a value whoever wrote it. @param {string} key */
    drop(key) {
      tab.remove(key);
      if (keeps()) local.remove(key);
    },
    keys: () => [...new Set([...tab.keys(), ...(keeps() ? local.keys() : [])])],
    /** Whether the value here is only the copy. @param {string} key */
    shows: (key) => keeps() && own(key) === null,
  };
}

/** What stays on the device after signing out. */
const preferences = ["theme", "language", "keys", "left", "right"].map(
  (name) => "aeolus." + name,
);
/** Drop everything of a session from an area. @param {Area} area */
export function erase(area) {
  for (const key of area.keys())
    if (key.startsWith("aeolus.") && !preferences.includes(key))
      area.remove(key);
}
