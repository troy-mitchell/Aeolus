/**
 * A reply as a plain tree that a client can only draw as text. It has no
 * HTML, images or remote content, and a link has an address only for http and https.
 * @typedef {string | Inline | Block} Node
 *
 * @typedef {{ type: "strong" | "em" | "del" | "span", children: Node[] }
 *   | { type: "link", href?: string, children: Node[] }
 *   | { type: "codespan", text: string }
 *   | { type: "br" }} Inline
 *
 * @typedef {{ type: "paragraph" | "blockquote", children: Node[] }
 *   | { type: "heading", depth: number, children: Node[] }
 *   | { type: "list", ordered: boolean, start: number, items: Item[] }
 *   | { type: "code" | "plain", text: string }
 *   | { type: "table", rows: Node[][][] }
 *   | { type: "hr" }} Block The first row of a table is its heading.
 *
 * @typedef {{ checked?: boolean, children: Node[] }} Item `checked` is set for a task.
 */

// CommonMark leaves the closing marker of `**重点。**下面` and both of
// `用**`a`**做` as text, because one side is punctuation and the other no space.
// Chinese has no such spaces. A noncharacter on both sides of a marker is
// neither, so the lexer accepts it. The tree never contains one.
const joiner = "\uFDD0";
/** Chinese, Japanese and Korean, and the quotes and dashes they share with others. */
const wide =
  /[\u1100-\u11ff\u2014\u2018-\u201d\u2026\u2e80-\ua4cf\ua960-\ua97f\uac00-\ud7ff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef\u{20000}-\u{3ffff}]/u;

/**
 * Leave a single `*` alone, because it is often part of a path such as `*.txt`.
 * The terminal draws the same cases, see tests/fixtures/replies.json.
 * @param {string} source
 */
const loosen = (source) =>
  source.replace(/\\[^]|\*+|~+/gu, (raw, at) => {
    if (!["**", "***", "~~"].includes(raw)) return raw;
    const before = [...source.slice(Math.max(0, at - 2), at)].at(-1) ?? " ";
    const end = at + raw.length;
    const after = [...source.slice(end, end + 2)][0] ?? " ";
    return /\s/.test(before + after) || !wide.test(before + after)
      ? raw
      : joiner + raw + joiner;
  });
/** @param {string} text */
const clean = (text) => text.replaceAll(joiner, "");

/** @param {any[]} list @param {number} depth @returns {Node[]} */
function nodes(list, depth) {
  // Drawing recurses. Untrusted input must not choose how deep.
  if (depth > 18)
    return [{ type: "plain", text: clean(list.map((t) => t.raw).join("")) }];
  return list.flatMap((t) => (clean(t.raw) && node(t, depth)) || []);
}

/** @param {any} t @param {number} depth @returns {Node | undefined} */
function node(t, depth) {
  /** @param {any[]} list */
  const inside = (list) => nodes(list, depth + 1);
  const children = () =>
    t.tokens ? inside(t.tokens) : [clean(t.text ?? t.raw)];
  switch (t.type) {
    case "space":
    case "checkbox":
      // Its list item says whether a task is done.
      return;
    case "escape":
      return clean(t.text);
    case "code":
    case "codespan":
      return { type: t.type, text: clean(t.text) };
    case "heading":
      return { type: t.type, depth: t.depth, children: children() };
    case "blockquote":
    case "paragraph":
    case "strong":
    case "em":
    case "del":
      return { type: t.type, children: children() };
    case "text":
      return { type: "span", children: children() };
    case "hr":
    case "br":
      return { type: t.type };
    case "list":
      return {
        type: t.type,
        ordered: t.ordered,
        start: t.ordered ? Number(t.start) : 1,
        items: t.items.map((/** @type {any} */ item) => ({
          ...(item.task && { checked: !!item.checked }),
          children: inside(item.tokens),
        })),
      };
    case "table":
      return {
        type: t.type,
        rows: [t.header, ...t.rows].map((row) =>
          row.map((/** @type {any} */ cell) => inside(cell.tokens)),
        ),
      };
    case "link":
      return {
        type: t.type,
        ...(/^https?:\/\//i.test(t.href) && { href: clean(t.href) }),
        children: children(),
      };
    default:
      return clean(t.raw);
  }
}

/**
 * @param {(text: string, options: object) => any[]} lexer From marked
 * @param {string} text
 * @returns {Node[]} The text itself if the lexer fails
 */
export function markdown(lexer, text) {
  try {
    return nodes(lexer(loosen(text), { breaks: true, gfm: true }), 0);
  } catch {
    return [{ type: "plain", text }];
  }
}

const markers = new Map([
  ["*", ["em"]],
  ["**", ["strong"]],
  ["***", ["strong", "em"]],
  ["~~", ["del"]],
]);

/**
 * The cells of one row or of several, without the empty ones. An escaped pipe
 * belongs to its cell.
 * @param {string} rows
 */
const cells = (rows) =>
  (rows.match(/(?:\\[^]?|[^\\|])+/g) ?? [])
    .map((text) => text.replaceAll("\\|", "|").trim())
    .filter(Boolean)
    .join(" · ");
/** The line of dashes below the head of a table, whole or cut off. @param {string} line */
const divides = (line) =>
  /^[|:\s-]+$/.test(line) &&
  line.includes("|") &&
  line.includes(line.startsWith("|") ? "-" : "--");
/** Whether a pipe ends the line that is not escaped. @param {string} line */
const closed = (line) => /(?:^|[^\\])(?:\\\\)*\|$/.test(line);
/** A row that shows it by itself. `||` alone is none. @param {string} line */
const framed = (line) =>
  line.startsWith("|") && closed(line) && /[^|]/.test(line);

/**
 * What stands after a text that a mark kept apart from the next one: a dot,
 * unless it ends with punctuation.
 * @param {string} text
 */
const joint = (text) =>
  !text ? "" : /[.,:;!?…。，：；！？、][*~]*$/.test(text) ? " " : " · ";

/**
 * A Markdown text in one line without the marks of its blocks, for a place
 * that shows only the beginning. Headings, quotes and list items lose their
 * mark. Fences, rules and the line of dashes in a table disappear. The number
 * of a list item stays, and so does everything inside a fence. Read the rest
 * with `inline`.
 *
 * A pipe marks a table only in a line that has one at both ends, that is next
 * to the line of dashes or that continues a table. The text can be cut
 * anywhere. So a last line needs only the first pipe if it begins a block, and
 * a first line only the last one if a row follows.
 * The terminal draws the same cases, see tests/fixtures/summaries.json.
 * @param {string} source
 */
export function flatten(source) {
  const lines = source.split("\n").map((line) => line.trim());
  const bare = lines.map((line) =>
    line.replace(/^(?:(?:#{1,6}|[-*+])(?:\s+|$)|>\s*)+/, ""),
  );
  let shown = "",
    fence = "",
    begins = true,
    // The text before is a heading, an item or a row.
    marked = false;
  /** @type {"rows" | "body" | undefined} The body follows the dashes. */
  let table;
  /** What comes next starts a block of its own. */
  const end = () => {
    table = undefined;
    begins = true;
  };
  for (const [i, text] of bare.entries()) {
    const marks = /^(`{3,}|~{3,})[^`]*$/.exec(text)?.[1] ?? "";
    if (fence ? marks === text && marks.startsWith(fence) : marks) {
      fence = fence ? "" : marks;
      marked = false;
      end();
      continue;
    }
    if (fence) {
      shown += " " + lines[i];
      continue;
    }
    if (!text || /^([-*_=])\1{2,}$/.test(text)) {
      end();
      continue;
    }
    const mark = lines[i].slice(0, lines[i].length - text.length);
    const own = /[-*+#]/.test(mark);
    if (own) end();
    if (divides(text)) {
      table = "body";
      continue;
    }
    const next = bare[i + 1] ?? "";
    const row =
      table === "body" ||
      framed(text) ||
      (table && text.startsWith("|")) ||
      (text.includes("|") && divides(next)) ||
      // The ends of a text that was cut within a row. `|x|` is a formula.
      (!i && closed(text) && framed(next)) ||
      (i === bare.length - 1 &&
        (begins || /[:：][*~]*$/.test(shown)) &&
        /^\|(?:\s|[^|]+$)/.test(text));
    const words = row ? cells(text) : text;
    const part = row || own;
    if (words)
      shown += (part || (marked && begins) ? joint(shown) : " ") + words;
    // A line without a mark continues the item above it.
    marked = part || (marked && !begins);
    table = row ? (table ?? "rows") : undefined;
    begins = mark.includes("#");
  }
  return shown.replace(/\s+/g, " ").trim();
}

/**
 * The daemon joins the lines of public progress. Only the dashes then tell a
 * table from other pipes: as many cells as they have stand before them, and in
 * each row that follows.
 * @param {string} line
 * @returns {string}
 */
function joinedTable(line) {
  const pipes = [...line.matchAll(/\\[^]|\|/g)].flatMap(({ 0: mark, index }) =>
    mark === "|" ? index : [],
  );
  /** @param {number} i What stands between a pipe and the next one. */
  const cell = (i) => line.slice(pipes[i] + 1, pipes[i + 1]).trim();
  for (let i = 2, count = 0; i < pipes.length; i += count + 1) {
    count = 0;
    while (i + count + 1 < pipes.length && /^:?-+:?$/.test(cell(i + count)))
      count++;
    const first = i - 1 - count;
    if (!count || first < 0 || cell(i - 1)) continue;
    let last = i + count;
    while (last + count + 1 < pipes.length && !cell(last)) last += count + 1;
    let rows =
      line.slice(pipes[first], pipes[i]) +
      line.slice(pipes[i + count], pipes[last] + 1);
    let rest = line.slice(pipes[last] + 1).trim();
    // The length limit can end the last row.
    if (rest.startsWith("|") && rest.endsWith("…")) {
      rows += rest;
      rest = "";
    }
    return [cells(rows), joinedTable(rest)].reduce(
      (shown, part) => shown + (part && joint(shown) + part),
      line.slice(0, pipes[first]).trim(),
    );
  }
  return line;
}

/**
 * One line of public progress: its emphasis, and the cells of a table. The
 * daemon joined its lines and removed its backticks, so a full parser would
 * read the name `__init__` as bold and "1." as a list.
 * The terminal draws the same cases, see tests/fixtures/emphasis.json.
 * @param {string} source
 */
export const emphasis = (source) => inline(joinedTable(source));

/**
 * The emphasis in one line of text. A marker beside Chinese punctuation counts
 * here, although CommonMark leaves it as text. A link shows only its label,
 * and `handlers[irq](data)` is no link.
 * @param {string} line
 * @returns {Node[]}
 */
export function inline(line) {
  const text = line.replace(
    /(!?)\[([^[\]]+)\]\([^()\s]*\)/gu,
    (link, image, label, at) =>
      !/[\w\]]/.test(line[at - 1] ?? "") ? label : image ? image + label : link,
  );
  // The length limit can take the closing marker away.
  const cut = text.endsWith("…");
  const found = [...text.matchAll(/\\[*~_[\]\\]|\*+|~+/gu)].map((match) => {
    const [raw] = match,
      end = match.index + raw.length,
      before = text[match.index - 1] ?? " ",
      after = text[end] ?? " ";
    // As in 2*3 and a*b.
    const operator = raw === "*" && /^[a-z\d]{2}$/i.test(before + after);
    return {
      raw,
      end,
      at: match.index,
      marks: (!operator && markers.get(raw)) || [],
      opens: /\S/.test(after),
      closes: /\S/.test(before),
    };
  });
  /** @type {Node[]} */
  const nodes = [];
  /** @type {Set<string>} */
  const on = new Set();
  let run = "",
    from = 0;
  const flush = () => {
    if (!run) return;
    /** @type {Node} */
    let node = run;
    for (const type of /** @type {const} */ (["del", "em", "strong"]))
      if (on.has(type)) node = { type, children: [node] };
    nodes.push(node);
    run = "";
  };
  found.forEach(({ raw, at, end, marks, opens, closes }, i) => {
    run += text.slice(from, at);
    from = end;
    if (raw.startsWith("\\")) {
      run += raw.slice(1);
      return;
    }
    let used = 0;
    for (const mark of marks) {
      const open = on.has(mark);
      const closed = () =>
        found.slice(i + 1).some((m) => m.closes && m.marks.includes(mark));
      if (open ? !closes : !opens || !(cut || closed())) continue;
      flush();
      if (open) on.delete(mark);
      else on.add(mark);
      used += mark === "em" ? 1 : 2;
    }
    run += raw.slice(used);
  });
  run += text.slice(from);
  flush();
  return nodes;
}

/** @param {Node[]} nodes @returns {string} The text without its formatting */
export function plainText(nodes) {
  return nodes
    .map((node) =>
      typeof node === "string"
        ? node
        : "text" in node
          ? node.text
          : "children" in node
            ? plainText(node.children)
            : "",
    )
    .join("");
}

/** A whole message as one line of text. */
export const summary = (text = "") => plainText(inline(flatten(text)));
