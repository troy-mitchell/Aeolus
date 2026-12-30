import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lexer } from "marked";
// @ts-expect-error Shared modules run directly without a compilation step.
import * as shared from "../client/markdown.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { card } from "../client/card.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { inbox } from "../client/decision.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { stopping } from "../client/job.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { sidebar } from "../client/navigation.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { reason } from "../client/run.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { search } from "../client/search.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { transcript } from "../client/transcript.js";

const { emphasis, flatten, markdown, plainText, summary } = shared;

type Node = string | { type: string; [key: string]: any };
const parse = (text: string): Node[] => markdown(lexer, text);
const text = (nodes: Node[]): string =>
  nodes
    .map((node) =>
      typeof node === "string"
        ? node
        : (node.text ??
          text(node.children ?? node.items ?? node.rows?.flat(2) ?? [])),
    )
    .join("");
const all = (nodes: Node[]): Exclude<Node, string>[] =>
  nodes.flatMap((node) =>
    typeof node === "string"
      ? []
      : [
          node,
          ...all([
            ...(node.children ?? []),
            ...(node.items?.flatMap((item: any) => item.children) ?? []),
            ...(node.rows?.flat(2) ?? []),
          ]),
        ],
  );
const find = (source: string, type: string) =>
  all(parse(source)).filter((node) => node.type === type);

test("a reply becomes a tree of blocks and inline text", () => {
  assert.deepEqual(
    parse("# Title\n\nA **b *c*** `d`\ne\n\n---\n\n```ts\nx < 1\n```"),
    [
      {
        type: "heading",
        depth: 1,
        children: [{ type: "span", children: ["Title"] }],
      },
      {
        type: "paragraph",
        children: [
          { type: "span", children: ["A "] },
          {
            type: "strong",
            children: [
              { type: "span", children: ["b "] },
              { type: "em", children: [{ type: "span", children: ["c"] }] },
            ],
          },
          { type: "span", children: [" "] },
          { type: "codespan", text: "d" },
          { type: "br" },
          { type: "span", children: ["e"] },
        ],
      },
      { type: "hr" },
      { type: "code", text: "x < 1" },
    ],
  );
  const [table] = find(
    "| a | b |\n|---|---|\n| 1 | **2** |\n| 3 | 4 |",
    "table",
  );
  assert.deepEqual(
    table.rows.map((row: Node[][]) => row.map(text)),
    [
      ["a", "b"],
      ["1", "2"],
      ["3", "4"],
    ],
  );
  assert.equal(text(find("> quoted ~~old~~", "blockquote")), "quoted old");
});

// CommonMark leaves many of these markers as text.
test("a reply is emphasized beside Chinese punctuation as in the terminal", () => {
  const cases = JSON.parse(
    readFileSync(new URL("fixtures/replies.json", import.meta.url), "utf8"),
  );
  assert(cases.length > 10);
  const names = ["strong", "em", "del", "code"];
  for (const { source, parts } of cases) {
    const shown: [string, string][] = [];
    const add = (nodes: Node[], on: string[]) => {
      for (const node of nodes) {
        if (typeof node !== "string" && node.type !== "codespan") {
          add(node.children, [...on, node.type]);
          continue;
        }
        const [text, marks] =
          typeof node === "string" ? [node, on] : [node.text, [...on, "code"]];
        const style = names.filter((name) => marks.includes(name)).join(" ");
        if (shown.at(-1)?.[1] === style) shown.at(-1)![0] += text;
        else shown.push([text, style]);
      }
    };
    add(parse(source), []);
    assert.deepEqual(shown, parts, source);
  }
  // Code and addresses stay as written.
  const code = "字**“x”**字";
  assert.deepEqual(parse("```\n" + code + "\n```"), [
    { type: "code", text: code },
  ]);
  const [link] = find("[**“看”**这里](https://a.b/字**“c”**字)", "link");
  assert.equal(link.href, "https://a.b/字**“c”**字");
  assert.equal(text([link]), "“看”这里");
});

test("HTML and images stay text and only web links have an address", () => {
  const html =
    '<img src="http://x/a.png" onerror=run()>\n\nA <b>b</b> ![i](http://x/b.png)';
  assert.equal(
    text(parse(html)).replaceAll("\n", ""),
    html.replaceAll("\n", ""),
  );
  const known =
    /^(paragraph|heading|blockquote|list|code|plain|table|hr|strong|em|del|span|link|codespan|br)$/;
  for (const node of all(parse(html))) assert.match(node.type, known);
  const targets = [
    "javascript:run()",
    "JavaScript:run()",
    "data:text/html,x",
    "file:///etc/passwd",
    "aeolus://x",
    "/v1/snapshot",
    "//host/x",
    "mailto:a@b.c",
  ];
  for (const target of targets) {
    const links = find(`[name](${target})`, "link");
    assert.equal(links.length, 1, target);
    assert(!("href" in links[0]), target);
    assert.equal(text(links), "name");
  }
  assert.deepEqual(
    find("[a](https://a.b/c) <HTTP://d.e> www.f.g", "link").map((l) => l.href),
    ["https://a.b/c", "HTTP://d.e", "http://www.f.g"],
  );
});

// The browser used to show the backslash, "☑ [x] done" and "1. third".
test("escapes, tasks and list numbers read as written", () => {
  assert.equal(text(parse("2 \\* 3 \\<b\\>")), "2 * 3 <b>");
  for (const gap of ["\n", "\n\n"]) {
    const [tasks] = find(
      ["- [x] done", "- [ ] open", "- plain"].join(gap),
      "list",
    );
    assert.deepEqual(
      tasks.items.map((item: any) => [item.checked, text(item.children)]),
      [
        [true, "done"],
        [false, "open"],
        [undefined, "plain"],
      ],
    );
  }
  const lists = find("3. third\n4. fourth\n\n- bullet", "list");
  assert.deepEqual(
    lists.map((list) => [list.ordered, list.start, list.items.length]),
    [
      [true, 3, 2],
      [false, 1, 1],
    ],
  );
});

test("nesting ends at a fixed depth and keeps the text", () => {
  const depth = (nodes: Node[]): number =>
    1 +
    Math.max(
      0,
      ...nodes.map((node) =>
        typeof node === "string" ? 0 : depth(node.children ?? []),
      ),
    );
  const quotes = (count: number) => parse(">".repeat(count) + " deep");
  assert.equal(depth(quotes(300)), depth(quotes(40)));
  assert(depth(quotes(40)) > depth(quotes(10)));
  assert.match(text(quotes(300)), /deep/);
});

test("a lexer that fails leaves the plain text", () => {
  const fail = () => {
    throw Error("broken");
  };
  assert.deepEqual(markdown(fail, "**a**"), [{ type: "plain", text: "**a**" }]);
});

// These tests must read a reply like the app.
test("the app uses the same marked version", () => {
  const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
  const version = read("package.json").devDependencies.marked;
  assert.match(version, /^\d/);
  assert.equal(read("app/package.json").dependencies.marked, version);
});

test("one line of public progress keeps its emphasis and nothing else", () => {
  type Part = [text: string, marks: string];
  const parts = (nodes: Node[], marks: string[] = []): Part[] =>
    nodes.flatMap((node) =>
      typeof node === "string"
        ? [[node, marks.join(" ")] satisfies Part]
        : parts(node.children, [...marks, node.type]),
    );
  // The terminal reads the same file.
  const cases: { source: string; parts: Part[] }[] = JSON.parse(
    readFileSync(new URL("fixtures/emphasis.json", import.meta.url), "utf8"),
  );
  assert(cases.length > 30);
  for (const { source, parts: expected } of cases) {
    assert.deepEqual(parts(emphasis(source)), expected, source);
    assert.equal(
      plainText(emphasis(source)),
      expected.map(([text]) => text).join(""),
    );
  }
});

test("a message in one line has no marks of tables, lists or headings", () => {
  // The terminal reads the same file. `own` still has its emphasis, for what
  // the user wrote.
  const cases: { source: string; line: string; own?: string }[] = JSON.parse(
    readFileSync(new URL("fixtures/summaries.json", import.meta.url), "utf8"),
  );
  assert(cases.length > 40);
  for (const { source, line, own = line } of cases) {
    assert.equal(flatten(source), own, source);
    assert.equal(summary(source), line, source);
  }
  assert.equal(summary(), "");
});

test("every place with one line of a message shows it without the marks", () => {
  const table = "## 结果\n\n| 测试 | **原因** |\n|---|---|\n| a\\|b | `ls` |";
  const line = "结果 · 测试 · 原因 · a|b · `ls`";
  const own = line.replace("原因", "**原因**");
  const run = {
    id: "r",
    subject: "p",
    attempt: "a",
    status: "running",
  };
  const state: any = {
    mainstage: true,
    features: {},
    profiles: [],
    subjects: [
      {
        id: "p",
        title: "Parser",
        cwd: "/work/parser",
        last: { at: 1, text: table },
      },
    ],
    runs: [run],
    inbox: [{ id: "e", subject: "p", kind: "unread", text: table }],
    inputs: [],
    exchanges: [],
    entries: [
      { id: "ask", subject: "p", run: "r", role: "You", text: table },
      { id: "e", subject: "p", run: "r", role: "Architect", text: table },
    ],
    timeline: [{ target: 0, entries: [0, 1] }],
  };
  const talk = transcript();
  const rows = () => talk.view({ ...state }, "main").rows;
  assert.deepEqual(
    rows().map((row: any) => row.excerpt ?? row.text),
    [own, line],
  );
  assert.equal(inbox(state)[0].rows[0].text, line);
  const notices = sidebar({ ...state, runs: [] }, "chat", "main")
    .flatMap((group: any) => group.rows)
    .map((row: any) => row.text);
  // The item of the inbox, and the last turn below the title of its project.
  assert.deepEqual(notices, [line, line]);
  assert.equal(stopping("Parser", false, table).text, own);
  const found = search(state, "测试").groups.at(-1).rows[0].text;
  assert.equal(found.before + found.match + found.after, line);
  const quiet = { id: "q", subject: "p", attempt: "a", text: table };
  const step = card(state, { ...run, quietReview: quiet }).lines[1];
  assert.equal(step.text, "Quiet · " + own);
  // A failure shows only the first line that says something.
  const failed = (result: string) =>
    reason(state, { ...run, status: "failed", result });
  assert.equal(failed("```\nExit code 1\n```"), "Exit code 1");
  assert.equal(
    failed("---\n" + table.slice(table.indexOf("|"))),
    "测试 · **原因**",
  );
  assert.equal(failed("***\n"), undefined);
  // The open message has all of it.
  talk.toggle(rows()[0].turn.key);
  assert.equal(rows()[1].excerpt, undefined);
  assert.equal(state.entries[1].text, table);
});

test("hostile pipes and backslashes take no time", () => {
  const started = performance.now();
  for (const part of ["\\", "|", "| ", "\\|", "|-", "> ", "- ", "`"])
    for (const end of ["", "|---|", "\n|---|---|", "…"]) {
      const text = "|" + part.repeat(20000) + end;
      summary(text);
      plainText(emphasis(text.replaceAll("\n", " ")));
    }
  assert(performance.now() - started < 5000);
});
