import { test } from "node:test";
import assert from "node:assert/strict";
import { mask, redact } from "../src/contracts/redact.ts";
import { ThinkingText } from "../src/modules/mainstage/thinking.ts";
import {
  development,
  harmless,
  labelled,
  places,
  tokens,
} from "./redact-cases.ts";

// Characters that nobody sees and that can stand inside a credential.
const noise = [
  "\u200b",
  "\u034f",
  "\u202e",
  "\u001b[31m",
  "\u001b[1 q",
  "\u001b(B",
];
const plain = (text: string) =>
  noise
    .reduce((rest, item) => rest.replaceAll(item, ""), text)
    .replace(/\r\n?/g, "\n")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n\s*/g, "\n")
    .replace(/(?<![*\w])\*\*(?=\S)([^*\n]+)(?<=\S)\*\*(?![*\w])/g, "$1")
    .trim();

// Everything that is shown has to stand in the masked complete text, in the
// same order. A single character of a credential does not.
function checker(full: string) {
  const parts = plain(redact(full)).split(mask);
  return (shown: string, context: string) => {
    assert(shown.length <= 400, context);
    let part = 0,
      from = 0;
    for (const piece of shown.replace(/^\*+/, "").split(mask)) {
      const text = piece.trim();
      if (!text) continue;
      for (; ; part++, from = 0) {
        if (part === parts.length)
          assert.fail(
            `${context}\nshown: ${JSON.stringify(shown)}\nfull: ${JSON.stringify(full.slice(-600))}`,
          );
        const at = parts[part].indexOf(text, from);
        if (at < 0) continue;
        from = at + text.length;
        break;
      }
    }
  };
}
// Reads after every character, so each beginning of the text is covered.
function stream(full: string, before = "") {
  const check = checker(before + full);
  const text = new ThinkingText();
  text.add(before);
  let last = "";
  for (let at = 0; at < full.length; at++) {
    text.add(full[at]);
    last = text.read();
    check(last, `after ${at + 1} characters`);
  }
  const done = text.read(true);
  check(done, "complete");
  return { last, done };
}

test("no beginning of a text shows a part of a credential", () => {
  for (const [text, shown] of labelled) {
    for (const before of ["", "Earlier line\n", "- "])
      stream(text + "\nnext line and more", before);
    const { done } = stream(text);
    if (!text.includes("BEGIN")) assert.equal(done, plain(shown));
  }
  // Only its end tells that these lines are a key.
  const armor = (kind: string, ...lines: string[]) =>
    [`-----BEGIN ${kind}-----`, ...lines, `-----END ${kind}-----`].join("\n");
  for (const text of [
    armor("PGP PRIVATE KEY BLOCK", "Comment: two words", "", "short", "=ab1c"),
    armor("RSA PRIVATE KEY", "0123456789abcdef0123456789abcdef", "a b c d"),
  ])
    stream(`${text}\nnext line and more`);
  for (const token of tokens)
    for (const [, write] of places) stream(write(token) + " and\nmore");
});

test("harmless text arrives complete, and all but its last words at once", () => {
  for (const text of [...development, ...harmless]) {
    if (text.includes("BEGIN PRIVATE KEY")) continue;
    const { done } = stream(text);
    const full = plain(text);
    assert.equal(done, full.length <= 400 ? full : done);
  }
  const text = new ThinkingText();
  text.add("The user asks for the build of the kernel tree at /srv/linux");
  assert.equal(
    text.read(),
    "The user asks for the build of the kernel tree at",
  );
  text.add(", so");
  text.add(" a new subject fits\n");
  assert.equal(
    text.read(),
    "The user asks for the build of the kernel tree at /srv/linux, so a new subject",
  );
  assert.match(text.read(true), /fits$/);
  const chinese = new ThinkingText();
  chinese.add("用户想知道内核目录在哪里，这是一个新的问题，需要新建会");
  assert.match(chinese.read(), /需要新建会$/);
});

test("a credential stays hidden with invisible characters in it", () => {
  let next = 0;
  for (const text of [
    ...labelled.map(([full]) => full),
    ...tokens.map((token) => `key ${token} and more`),
  ]) {
    const item = noise[next++ % noise.length];
    const every = 1 + (next % 7);
    const { done } = stream(
      Array.from(text, (char, at) => (at % every ? char : item + char)).join(
        "",
      ),
    );
    assert.doesNotMatch(done, /[\p{Cf}\u001b\u034f]/u);
  }
});

test("terminal sequences and invisible characters are left out", () => {
  const text = new ThinkingText();
  const full =
    "\u001b]0;a title\u0007\u001b[1;31mRed\u001b[0m \u202etext\u202c,\u200b a\u0000\u0008 " +
    "\u001b]8;;https://a.example\u001b\\link\u001b]8;;\u001b\\\r\nnext line\ud83d 😀";
  for (const char of full.split("")) text.add(char);
  assert.equal(text.read(true), "Red text, a link\nnext line 😀");
  const heading = new ThinkingText();
  heading.add("**Checking the project**\n\nIt has `**kwargs` and 2 ** 3 **");
  assert.equal(
    heading.read(true),
    "Checking the project\nIt has `**kwargs` and 2 ** 3 **",
  );
});

// The window drops old text while the end of the shown text can still be near
// it: spaces, line breaks and invisible characters fill the rest.
test("a credential stays hidden when the window loses its label", () => {
  const words = "the user wants a build ".repeat(400);
  const cut = (text: string, lost: number, filler: string, before = words) => {
    const full =
      before.slice(0, 4096 - lost) +
      (before === words ? " " : "\n") +
      text +
      filler.repeat(Math.ceil(4400 / filler.length)) +
      "end of it";
    const check = checker(full);
    const thinking = new ThinkingText();
    thinking.add(full.slice(0, 8192));
    for (let at = 8192; at < full.length; at += at < 8194 ? 1 : 199) {
      thinking.add(full.slice(at, at < 8194 ? at + 1 : at + 199));
      check(thinking.read(), `${JSON.stringify(text)} without ${lost}`);
    }
    check(thinking.read(true), `${JSON.stringify(text)} complete`);
  };
  const lines = words.replaceAll("build ", "build\n");
  for (const [text, lost, filler, before] of [
    ["podman login -p 'two words' ghcr.io", 10, " "],
    ['["docker", "login", "-u", "me", "-p", "hunter2S"]', 9, " "],
    ['password = "hunter2"', 6, " ", lines],
    ["db.password = Sup3rS3cret!", 12, " "],
    ['{"password":\n  "correct horse battery"}', 13, " "],
  ] as [string, number, string, string?][])
    for (let near = -2; near < 3; near++)
      cut(text, lost + near, filler, before);
  const fillers = [" ", "\n", "\u200b", "\u001b[31m"];
  [...labelled.map(([text]) => text), ...tokens].forEach((text, at) => {
    if (text.includes("PRIVATE KEY")) return;
    cut(
      text,
      (at * 7) % (text.length + 1),
      fillers[at % fillers.length],
      at % 3 ? words : lines,
    );
  });
});

test("a long value stays hidden far behind its label", () => {
  const row =
    "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj";
  for (const [before, unit, after] of [
    [
      "-----BEGIN RSA PRIVATE KEY-----\n",
      `${row}\n`,
      "-----END RSA PRIVATE KEY-----",
    ],
    [
      "-----BEGIN RSA PRIVATE KEY-----\\n",
      `${row}\\n`,
      "-----END RSA PRIVATE KEY-----",
    ],
    ["Private-Lines: 300\n", `${row}\n`, ""],
    ["Cookie: a=1", "; name=opaque-value", ""],
    ['password: "', "correct horse battery ", '"'],
    ['{"client_secret": "', "correct horse battery ", '"}'],
    ["password=", "abcdefgh", ""],
  ]) {
    const thinking = new ThinkingText();
    thinking.add(`Some words\n${before}`);
    for (let at = 0; at < 20_000; at += unit.length) {
      thinking.add(unit);
      assert.doesNotMatch(
        thinking.read(),
        /MIIE|VJTU|opaque|correct|horse|abcd/,
        `${before} after ${at}`,
      );
    }
    thinking.add(`${after}\nAnother line\nThe next line and more`);
    assert.match(thinking.read(), /next line and$/, before);
    assert.doesNotMatch(thinking.read(true), /MIIE|opaque|horse|abcd/);
  }
});

test("an endless stream keeps a bounded window and a current end", () => {
  for (const unit of [
    "The user asks for a build of the tree. ",
    "用户想要构建内核，",
    "a line\n",
    "a",
    " ",
    "\u200b",
    "\u001b[",
    "**a",
    '--password "',
    "-----BEGIN RSA PRIVATE KEY-----\n",
  ]) {
    const thinking = new ThinkingText();
    thinking.add(unit.repeat(Math.ceil(1_000_000 / unit.length)));
    assert(thinking["window"].length <= 8192, unit);
    for (let i = 0; i < 1000; i++) {
      thinking.add(unit);
      assert(thinking["window"].length <= 8192, unit);
    }
    if (/^(?:The|用)/.test(unit)) {
      thinking.add("the end is here, now");
      assert.match(thinking.read(), /the end is here,$/);
      assert(thinking.read().length > 300);
    }
  }
});
