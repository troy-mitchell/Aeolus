/** @param {unknown} value @returns {value is Record<string, unknown>} */
const plain = (value) =>
  !!value &&
  typeof value === "object" &&
  Object.getPrototypeOf(value) === Object.prototype;

/** @param {unknown} row */
const name = (row) => (plain(row) ? (row.key ?? row.id) : undefined);

/**
 * Return `next` with every part that equals its counterpart in `previous`
 * taken from there. A view built from each snapshot then changes identity
 * only where its content changed, so a client redraws nothing else. Rows of
 * a list match by `key` or `id`, otherwise by position. Takes plain data.
 * @template T
 * @param {unknown} previous
 * @param {T} next
 * @returns {T}
 */
export function reuse(previous, next) {
  return /** @type {T} */ (share(previous, next));
}

/** @param {unknown} previous @param {unknown} next @returns {unknown} */
function share(previous, next) {
  if (Object.is(previous, next)) return previous;
  if (Array.isArray(previous) && Array.isArray(next)) {
    /** @type {Map<unknown, unknown> | undefined} */
    let rows;
    let same = previous.length === next.length;
    const result = next.map((row, i) => {
      let old = previous[i];
      const id = name(row);
      if (id !== undefined && name(old) !== id) {
        rows ??= new Map(previous.map((row) => [name(row), row]));
        old = rows.get(id);
      }
      const shared = share(old, row);
      same &&= Object.is(shared, previous[i]);
      return shared;
    });
    return same ? previous : result;
  }
  if (plain(previous) && plain(next)) {
    const keys = Object.keys(next);
    let same = keys.length === Object.keys(previous).length;
    /** @type {Record<string, unknown>} */
    const result = {};
    for (const key of keys) {
      result[key] = share(previous[key], next[key]);
      same &&=
        Object.hasOwn(previous, key) && Object.is(result[key], previous[key]);
    }
    return same ? previous : result;
  }
  return next;
}
