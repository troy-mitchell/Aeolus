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

/** @param {any[]} list @param {number} depth @returns {Node[]} */
function nodes(list, depth) {
  // Drawing recurses. Untrusted input must not choose how deep.
  if (depth > 18)
    return [{ type: "plain", text: list.map((t) => t.raw).join("") }];
  return list.flatMap((t) => node(t, depth) ?? []);
}

/** @param {any} t @param {number} depth @returns {Node | undefined} */
function node(t, depth) {
  /** @param {any[]} list */
  const inside = (list) => nodes(list, depth + 1);
  const children = () => (t.tokens ? inside(t.tokens) : [t.text ?? t.raw]);
  switch (t.type) {
    case "space":
    case "checkbox":
      // Its list item says whether a task is done.
      return;
    case "escape":
      return t.text;
    case "code":
    case "codespan":
      return { type: t.type, text: t.text };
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
        ...(/^https?:\/\//i.test(t.href) && { href: t.href }),
        children: children(),
      };
    default:
      return t.raw;
  }
}

/**
 * @param {(text: string, options: object) => any[]} lexer From marked
 * @param {string} text
 * @returns {Node[]} The text itself if the lexer fails
 */
export function markdown(lexer, text) {
  try {
    return nodes(lexer(text, { breaks: true, gfm: true }), 0);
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
 * The emphasis in one line of public progress. The daemon joined its lines
 * and removed its backticks, so a full parser would read the name `__init__`
 * as bold and "1." as a list. A marker beside Chinese punctuation counts
 * here, although CommonMark leaves it as text. A link shows only its label,
 * and `handlers[irq](data)` is no link.
 * The terminal draws the same cases, see tests/fixtures/emphasis.json.
 * @param {string} source
 * @returns {Node[]}
 */
export function emphasis(source) {
  const text = source.replace(
    /(!?)\[([^[\]]+)\]\([^()\s]*\)/gu,
    (link, image, label, at) =>
      !/[\w\]]/.test(source[at - 1] ?? "")
        ? label
        : image
          ? image + label
          : link,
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
