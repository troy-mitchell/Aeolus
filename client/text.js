// Interface language. English strings are the keys of ui/zh-CN.json. A client
// shows one language at a time and loads the dictionary its own way.
/** @type {Record<string, string>} */
let dictionary = {};
let locale = "en";
/** @param {Record<string, string>} value */
export function translations(value) {
  dictionary = value;
}
/** @param {string} value */
export function language(value) {
  locale = value;
}
/** @param {string} key */
export function tr(key) {
  return locale === "zh-CN" && Object.hasOwn(dictionary, key)
    ? dictionary[key]
    : key;
}
/** @param {number | null | undefined} ms */
export function date(ms, full = false) {
  return ms
    ? new Date(ms).toLocaleString(locale, {
        ...(full ? { month: "short", day: "numeric" } : {}),
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";
}
/** @param {number} n */
export function number(n) {
  return n.toLocaleString(locale, { maximumFractionDigits: 6 });
}
