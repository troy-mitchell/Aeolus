import { lexer } from "./marked.js";
const zh = await (await fetch("/zh-CN.json")).json();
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
const paths = {
  wind: "M3 8h10a3 3 0 1 0-3-3 M2 12h17a3 3 0 1 0-3-3 M5 16h9a3 3 0 1 1-3 3",
  chat: "M6 4h12q3 0 3 3v8q0 3-3 3H9l-6 4V7q0-3 3-3Z M8 10h8M8 14h5",
  inbox: "M3 13l3-9h12l3 9v7H3z M3 13h5l2 3h4l2-3h5",
  usage: "M10 3a9 9 0 1 0 11 11H10z M14 2v8h8a9 9 0 0 0-8-8Z",
  project: "M2 7q0-2 2-2h5l2 2h9q2 0 2 2v9q0 2-2 2H4q-2 0-2-2z",
  add: "M12 4v16M4 12h16",
  settings:
    "M3 6h4m4 0h10M7 6a2 2 0 1 0 4 0a2 2 0 1 0-4 0M3 17h10m4 0h4M13 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0",
  menu: "M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM9 4v16",
  send: "M12 20V4M5 11l7-7 7 7",
  copy: "M9 9h12v12H9ZM15 5V3H3v12h2",
  close: "M5 5l14 14M19 5 5 19",
  more: "M4 12h.8M12 12h.8M20 12h.8",
  pulse: "M2 12h5l3-8 4 16 3-8h5",
  refresh: "M20 10a8 8 0 1 0 0 5M20 4v6h-6",
  search: "M16 16l5 5M18 10a8 8 0 1 0-16 0a8 8 0 1 0 16 0",
  back: "M15 5l-7 7 7 7",
};
export function icon(name) {
  const ns = "http://www.w3.org/2000/svg",
    svg = document.createElementNS(ns, "svg"),
    path = document.createElementNS(ns, "path");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}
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
  d.onclose = () => d.remove();
  document.body.append(d);
  d.showModal();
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
