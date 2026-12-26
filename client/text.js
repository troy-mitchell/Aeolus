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

/**
 * Short local time on the transcript. Keep date(ms, true) for the full
 * accessibility label and tip. A fixed width leaves space for the author.
 * @param {number | null | undefined} ms
 */
export function stamp(ms) {
  if (!ms || !Number.isFinite(ms)) return "";
  const d = new Date(ms);
  if (!Number.isFinite(d.getTime())) return "";
  const parts = [d.getHours(), d.getMinutes()];
  return parts.map((n) => String(n).padStart(2, "0")).join(":");
}

/** The first visible day of history has a divider too. Compare calendar
 * dates in local time, including days shorter or longer than 24 hours.
 * @param {number | null | undefined} ms
 * @param {number | null | undefined} [previous]
 * @param {number} [now]
 */
export function divider(ms, previous, now = Date.now()) {
  if (!ms || !Number.isFinite(ms)) return "";
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) return "";
  const key = date.toDateString();
  if (previous && new Date(previous).toDateString() === key) return "";
  const today = new Date(now);
  if (today.toDateString() === key) return tr("Today");
  const withYear = today.getFullYear() !== date.getFullYear();
  today.setDate(today.getDate() - 1);
  if (today.toDateString() === key) return tr("Yesterday");
  const cache = [locale, "day", withYear, today.getTimezoneOffset()].join();
  let formatter = formatters.get(cache);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      ...(withYear ? { year: "numeric" } : {}),
    });
    formatters.set(cache, formatter);
  }
  return formatter.format(date);
}
