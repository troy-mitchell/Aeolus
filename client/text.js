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
// Creating a formatter takes many times longer than using it, and a
// conversation has a time in every row.
/** @type {Map<string, Intl.DateTimeFormat>} */
const formatters = new Map();
/** @param {number | null | undefined} ms */
export function date(ms, full = false) {
  if (!ms) return "";
  // A formatter keeps the time zone it was created in, but a phone travels.
  const key = [locale, full, new Date().getTimezoneOffset()].join();
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      ...(full ? { month: "short", day: "numeric" } : {}),
      hour: "2-digit",
      minute: "2-digit",
    });
    formatters.set(key, formatter);
  }
  return formatter.format(ms);
}
/** @param {number} n */
export function number(n) {
  return n.toLocaleString(locale, { maximumFractionDigits: 6 });
}
/** @param {string} text */
const oneLine = (text) => text.replace(/\s+/g, " ").trim();
/**
 * The start of a text on one line. A snapshot may come without the text. Pass
 * `flatten` from markdown.js to read Markdown.
 * @param {string} [text]
 */
export function excerpt(text = "", read = oneLine) {
  const prefix = Array.from(text.slice(0, 400)).slice(0, 180).join("");
  return read(prefix) + (text.length > prefix.length ? "…" : "");
}
