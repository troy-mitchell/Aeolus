import { icon } from "./icons.js";
export { icon };
import { lexer } from "./marked.js";
import { markdown as parse } from "../client/markdown.js";
import { language as setLanguage, tr, translations } from "../client/text.js";
export { date, number, tr } from "../client/text.js";
await fetch("/zh-CN.json")
  .then((res) => res.json())
  .then(translations)
  .catch(() => {});
export function language(value) {
  setLanguage(value);
  document.documentElement.lang = value;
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
// Draw the shared tree as a limited DOM vocabulary.
const draw = (nodes) =>
  nodes.map((node) => {
    if (typeof node === "string") return node;
    const { type, text } = node;
    const children = node.children ? draw(node.children) : [];
    switch (type) {
      case "code":
        return el(
          "div",
          "code",
          btn(tr("Copy"), () => copy(text), "copy", "round"),
          el("pre", "", text),
        );
      case "codespan":
        return el("code", "", text);
      case "plain":
        return el("pre", "", text);
      case "heading":
        return el("h" + Math.min(6, node.depth + 2), "", ...children);
      case "paragraph":
        return el("p", "", ...children);
      case "list": {
        const list = el(
          node.ordered ? "ol" : "ul",
          "",
          ...node.items.map(({ checked, children }) =>
            el(
              "li",
              "",
              checked === undefined ? "" : checked ? "☑ " : "☐ ",
              ...draw(children),
            ),
          ),
        );
        if (node.start !== 1) list.start = node.start;
        return list;
      }
      case "table":
        return el(
          "div",
          "table",
          el(
            "table",
            "",
            ...node.rows.map((row, i) =>
              el(
                "tr",
                "",
                ...row.map((cell) => el(i ? "td" : "th", "", ...draw(cell))),
              ),
            ),
          ),
        );
      case "link": {
        const a = el("a", "", ...children);
        if (node.href) {
          a.href = node.href;
          a.rel = "noopener noreferrer";
          a.target = "_blank";
        }
        return a;
      }
      default:
        return el(type, "", ...children);
    }
  });
export const markdown = (text) =>
  el("div", "markdown", ...draw(parse(lexer, text)));
