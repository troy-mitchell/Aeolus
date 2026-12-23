import { icon } from "./icons.js";
export { icon };
import { lexer } from "./marked.js";
const zh = await fetch("/zh-CN.json")
  .then((res) => res.json())
  .catch(() => ({}));
let locale = "en";
export function language(value) {
  locale = value;
  document.documentElement.lang = value;
}
export function tr(key) {
  return locale === "zh-CN" && Object.hasOwn(zh, key) ? zh[key] : key;
}
export function date(ms, full = false) {
  return ms
    ? new Date(ms).toLocaleString(locale, {
        ...(full ? { month: "short", day: "numeric" } : {}),
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";
}
export function number(n) {
  return n.toLocaleString(locale, { maximumFractionDigits: 6 });
}
export function el(tag, cls, ...children) {
  const element = document.createElement(tag);
  if (cls) element.className = cls;
  element.append(...children.filter((c) => c != null && c !== false));
  return element;
}
export const row = (...c) => el("div", "row", ...c),
  small = (t) => el("small", "", t),
  heading = (t) => el("h2", "", t);
export function btn(label, fn, name, cls = "") {
  const b = el(
    "button",
    cls,
    name && icon(name),
    cls.includes("round") ? null : label,
  );
  b.type = "button";
  b.title = label;
  b.setAttribute("aria-label", label);
  b.onclick = fn;
  return b;
}
export function select(label, list, current, fn) {
  const s = el("select", "");
  s.setAttribute("aria-label", label);
  for (const [key, text] of list) s.add(new Option(text, key));
  s.value = current;
  s.onchange = () => fn(s.value);
  return s;
}
export function dialog(title, ...nodes) {
  const d = el(
    "dialog",
    "",
    row(
      heading(title),
      btn(tr("Close"), () => d.close(), "close", "round"),
    ),
    ...nodes,
  );
  const changed = () => document.dispatchEvent(new Event("aeolus-modal"));
  d.addEventListener(
    "close",
    () => {
      changed();
      // Allow the native top layer to finish fading without keeping a closed
      // dialog interactive. Older engines remove it immediately.
      const exits = d.getAnimations().map((a) => a.finished);
      if (!exits.length) d.remove();
      else Promise.allSettled(exits).then(() => d.remove());
    },
    { once: true },
  );
  const handle = d.firstElementChild;
  const label = handle.firstElementChild;
  d.setAttribute("aria-label", title);
  label.classList.add("truncate");
  let start;
  handle.addEventListener(
    "touchstart",
    (e) => {
      start = e.touches.length === 1 ? e.touches[0] : null;
    },
    { passive: true },
  );
  handle.addEventListener(
    "touchend",
    (e) => {
      if (!start || !matchMedia("(max-width: 800px)").matches) return;
      const touch = e.changedTouches[0],
        dy = touch.clientY - start.clientY;
      if (dy > 60 && dy > Math.abs(touch.clientX - start.clientX) * 1.5)
        d.close();
      start = null;
    },
    { passive: true },
  );
  document.body.append(d);
  d.showModal();
  changed();
  return d;
}
export async function copy(text) {
  try {
    if (navigator.clipboard) return await navigator.clipboard.writeText(text);
  } catch {}
  const ta = el("textarea", "");
  ta.value = text;
  (document.querySelector("dialog[open]") || document.body).append(ta);
  ta.select();
  try {
    if (!document.execCommand("copy")) prompt(tr("Copy"), text);
  } finally {
    ta.remove();
  }
}
// Render Markdown tokens as a limited DOM vocabulary. No HTML, remote
// media, event attributes or automatic requests from untrusted input.
function tokens(list, depth = 0) {
  if (depth > 18) return [el("pre", "", list.map((t) => t.raw).join(""))];
  return list.map((t) => {
    const nested = () =>
      t.tokens ? tokens(t.tokens, depth + 1) : [t.text ?? t.raw];
    switch (t.type) {
      case "space":
        return "";
      case "code":
        return el(
          "div",
          "code",
          btn(tr("Copy"), () => copy(t.text), "copy", "round"),
          el("pre", "", t.text),
        );
      case "codespan":
        return el("code", "", t.text);
      case "heading":
        return el("h" + Math.min(6, t.depth + 2), "", ...nested());
      case "blockquote":
      case "em":
      case "strong":
      case "del":
        return el(t.type, "", ...nested());
      case "paragraph":
        return el("p", "", ...nested());
      case "hr":
      case "br":
        return el(t.type, "");
      case "list":
        return el(
          t.ordered ? "ol" : "ul",
          "",
          ...t.items.map((x) =>
            el(
              "li",
              "",
              x.task ? (x.checked ? "☑ " : "☐ ") : "",
              ...tokens(x.tokens, depth + 1),
            ),
          ),
        );
      case "table":
        return el(
          "div",
          "table",
          el(
            "table",
            "",
            ...[t.header, ...t.rows].map((r, i) =>
              el(
                "tr",
                "",
                ...r.map((c) =>
                  el(i ? "td" : "th", "", ...tokens(c.tokens, depth + 1)),
                ),
              ),
            ),
          ),
        );
      case "link": {
        const a = el("a", "", ...nested());
        if (/^https?:\/\//i.test(t.href)) {
          a.href = t.href;
          a.rel = "noopener noreferrer";
          a.target = "_blank";
        }
        return a;
      }
      case "text":
        return el("span", "", ...nested());
      default:
        return t.raw;
    }
  });
}
export function markdown(text) {
  try {
    return el(
      "div",
      "markdown",
      ...tokens(lexer(text, { breaks: true, gfm: true })),
    );
  } catch {
    return el("pre", "", text);
  }
}
