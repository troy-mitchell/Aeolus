import assert from "node:assert/strict";
import { test } from "node:test";
import { mask, redact } from "../src/contracts/redact.ts";
import {
  development,
  harmless,
  labelled,
  places,
  tokens,
} from "./redact-cases.ts";

test("text without a credential stays as it is", () => {
  for (const text of [...development, ...harmless])
    assert.equal(redact(text), text);
  // The same text as one block, as a report has it.
  const block = [...development, ...harmless].join("\n");
  assert.deepEqual(redact(block).split("\n"), block.split("\n"));
});

test("a known token is masked wherever it stands", () => {
  for (const token of tokens)
    for (const [name, write] of places) {
      if (name === "in a link" && token.startsWith("1//")) continue;
      // A mask takes the place of emphasis around the token alone.
      const shown = write(mask).replace(`**${mask}**`, mask);
      assert.equal(redact(write(token)), shown, `${token} ${name}`);
    }
});

test("a labelled credential is masked and its surroundings stay", () => {
  for (const [text, shown] of labelled) assert.equal(redact(text), shown);
});

test("a labelled credential is masked in Markdown", () => {
  for (const [text, shown] of labelled) {
    if (text.includes("\n")) continue;
    for (const write of [
      (value: string) => `先运行 \`${value}\`，再看结果`,
      (value: string) => `- \`${value}\``,
      (value: string) => `1. ${value}`,
      (value: string) => `> ${value}`,
    ])
      assert.equal(redact(write(text)), write(shown));
  }
  const cut = labelled.find(([text]) => text.endsWith("MIIabc"))!;
  for (const [text, shown] of [
    ["```\n" + cut[0] + "\n```\nnow", "```\n***\n```\nnow"],
    ["**password**: hunter2 now", "**password**: *** now"],
    ["`password`: `hunter2` now", "`password`: `***` now"],
    ['{"password": "*** and more', '{"password": "*** and more'],
    ["**TOKEN=" + tokens[0] + "** now", "**TOKEN=***** now"],
    ["a **" + tokens[0].slice(0, 9) + "**" + tokens[0].slice(9), "a **" + mask],
  ])
    assert.equal(redact(text), shown);
});

test("characters that nobody sees cannot split a token", () => {
  const token = tokens.find((value) => value.startsWith("ghp_"))!;
  const [head, tail] = [token.slice(0, 9), token.slice(9)];
  for (const split of [
    "\u200b",
    "\u2060",
    "\ufeff",
    "\u00ad",
    "\u034f",
    "\ufe0f",
    "\u{e0041}",
    "\ud800",
    "\u0000",
    "\u001b",
    "\u0085",
    "\u001b[31m",
    "\u009b0m",
    "\u001b(B",
    "\n",
    "\t",
    "\r\n",
  ])
    assert.equal(redact(`a ${head}${split}${tail} b`), `a ${mask} b`);
  const escaped = token.replace("_", "\\_");
  assert.equal(redact(`a ${escaped} b`), `a ${mask} b`);
  // Colors stay, and a whole token never takes the next line with it.
  assert.equal(
    redact(`\u001b[32m${token}\u001b[0m\nbutton1 stays here`),
    `\u001b[32m${mask}\u001b[0m\nbutton1 stays here`,
  );
  // Two harmless words do not become a token either.
  const words = "use fc-list\nconfiguration and npm_\nregistrations";
  assert.equal(redact(words), words);
});

test("a credential that is cut off never shows its rest", () => {
  for (const token of tokens) {
    const text = `Use ${token} now`;
    for (let end = 0; end <= text.length; end++) {
      // Text is masked before it is cut, so the cut text is a beginning of it.
      const shown = redact(text).slice(0, end);
      assert.ok(`Use ${mask} now`.startsWith(shown));
    }
  }
});

// A small generator, so that a failure repeats with the same input.
function generator(seed: number) {
  return (size: number) => {
    seed = (seed * 48271) % 0x7fffffff;
    return seed % size;
  };
}

test("repeating the mask changes nothing", () => {
  const rows = [
    ...development,
    ...harmless,
    ...tokens,
    ...labelled.map(([text]) => text),
  ];
  for (const row of rows) assert.equal(redact(redact(row)), redact(row));
  const next = generator(7);
  const joints = [
    " ",
    "",
    "\n",
    "\t",
    "`",
    "**",
    "=",
    ": ",
    "，",
    "&",
    "\u200b",
  ];
  for (let i = 0; i < 4000; i++) {
    let text = "";
    for (let parts = 2 + next(3); parts; parts--) {
      const row = rows[next(rows.length)];
      const from = next(4) ? 0 : next(row.length);
      text += row.slice(from, next(4) ? undefined : from + next(40));
      text += joints[next(joints.length)];
    }
    const once = redact(text);
    assert.equal(redact(once), once, JSON.stringify(text));
  }
});

test("hostile text takes bounded time", () => {
  const units = [
    "a",
    "A",
    "0",
    " ",
    "\t",
    "\\",
    "-",
    "_",
    ".",
    "*",
    "`",
    "~",
    "[",
    "(",
    '"',
    "'",
    "?",
    "&",
    "=",
    ":",
    "/",
    "//",
    "://",
    "://a",
    "sk-",
    "-sk-",
    "ghp_",
    "eyJ",
    "1//0",
    "a.",
    "a=",
    "a: ",
    '"a"',
    '"a":',
    '\\"',
    "KEY",
    "key",
    "token",
    "password",
    "password=",
    "password: ",
    "password = ",
    "api key.",
    "--password '",
    '--password "',
    "--token ",
    "docker login ",
    "Authorization: ",
    "Authorization:",
    "Cookie: a=",
    "x-api-key:",
    "Cookie: a=1; ",
    "Bearer ",
    "redis://:",
    "redis://u:",
    "postgresql://h/",
    "//a",
    "//a:",
    "@",
    "?a=",
    "&a=",
    "a=b&",
    "?token=",
    "https://a.logic.azure.com/workflows/",
    "\u001b[",
    "\u001b",
    "\u200b",
    "-----BEGIN PRIVATE KEY-----",
    "-----END PRIVATE KEY-----",
    "-----BEGIN ",
    "PRIVATE KEY",
    "-----BEGIN PRIVATE KEY-----\n" + row(4),
    row(4),
    row(1),
    "LS0tLS1CRUdJTi",
    "\\n",
    "\n",
    "M",
    "MTIzNDU2Nzg5MDEyMzQ1Njc4.",
    "mfa.",
    "host=a password=${'",
    "host=a;password=",
    "AccountKey=",
    "SharedAccessSignature=a&",
    "$(cat ",
    "${",
    "{{ ",
    "密",
    "，",
    "sk-a.sk-",
    "SG.",
    "tvly-a-",
  ];
  function row(size: number) {
    return "MIIEvQIBADANBgkq".repeat(size) + "\n";
  }
  const run = (text: string, limit: number) => {
    const start = performance.now();
    redact(text);
    const spent = performance.now() - start;
    assert.ok(
      spent < limit,
      `${JSON.stringify(text.slice(0, 40))} ${text.length}: ${spent} ms`,
    );
  };
  // Quadratic work would take minutes at the second size.
  for (const unit of units) {
    const long = unit.repeat(Math.ceil(8192 / unit.length));
    run(long, 1000);
    run(`password=${long} end`, 1000);
    run(`https://a.example/?token=${long}@`, 1000);
    run(unit.repeat(Math.ceil(65536 / unit.length)), 5000);
  }
});
