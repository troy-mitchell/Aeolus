import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import {
  activityLimits,
  emptyActivity,
  parseActivity,
  summary,
  type ActivityRecord,
} from "../src/contracts/activity.ts";
import { displayNote, validNote } from "../src/contracts/progress.ts";
import { excerpt } from "../src/contracts/work.ts";
import { apply, track } from "../src/modules/supervision/activity.ts";
import { activityWriter } from "../src/modules/supervision/writer.ts";
import { nativeAgents } from "../src/modules/architects/subagents.ts";
import { setup } from "./fixture.ts";

test("progress accepts only bounded plain public fields and canonical operations", () => {
  const parse = (note: unknown, kind = "architect.note") =>
    parseActivity(JSON.stringify({ v: 1, at: 10, seq: 1, kind, note }));
  for (const text of [
    "",
    " ",
    "raw \x1b[32m",
    "bad\u202e",
    "bad\ud800",
    "see ../src/input",
    "use /tmp/file",
    "git fetch https://example.com",
    "TOKEN=abcd",
    "Bearer xyz",
    "hello --password secret",
    '{"report":"opaque"}',
    "dev@example.com",
    "<tag>",
    "`git status`",
    "abc".repeat(5000),
  ]) {
    assert.equal(displayNote("progress", text), undefined);
    assert.equal(parse({ kind: "summary", text }), undefined);
  }
  for (const note of [
    null,
    undefined,
    false,
    [],
    {},
    { kind: "thinking", text: "hidden" },
    { kind: "progress", text: "line", raw: "hidden" },
    { kind: "progress", text: 1 },
    { kind: "title", text: "title" },
    { kind: "action", text: "git diff" },
    { kind: "action", slot: 1, text: "git diff hidden" },
    { kind: "plan", slot: 1, text: "child" },
    ...[null, 0, 65, 1.5, "3"].map((slot) => ({
      kind: "title",
      text: "build",
      slot,
    })),
  ])
    assert(!parse(note));
  assert(!parse({ kind: "progress", text: "update" }, "message.completed"));
  // A relative name is useful in public prose. Its absolute location is not.
  assert.deepEqual(displayNote("progress", "Reviewing `private-path` now", 1), {
    kind: "progress",
    slot: 1,
    text: "Reviewing private-path now",
  });
  assert.deepEqual(
    displayNote("progress", "Reviewing `/private/path` now", 1),
    {
      kind: "progress",
      slot: 1,
      text: "Reviewing … now",
    },
  );
  assert.equal(displayNote("progress", "Review ```secret```"), undefined);
  assert.equal(displayNote("progress", "Review `unclosed"), undefined);
  assert.equal(displayNote("progress", "`x=data` `more data`"), undefined);
  const command = displayNote("action", "git diff private-file", 1);
  assert.deepEqual(command, { kind: "action", slot: 1, text: "git diff …" });
  assert(parse(command));
  for (const [kind, slot, limit] of [
    ["title", 64, 80],
    ["summary", 2, 120],
    ["progress", undefined, 200],
  ] as const) {
    const note = displayNote(kind, "🧭".repeat(400), slot)!;
    assert.equal([...note.text].length, limit);
    assert(note.text.endsWith("…"));
    assert(validNote(note) && parse(note));
    assert(!parse({ ...note, text: note.text + "x" }));
  }
});

const line = (text: string, slot?: number) => {
  const note = displayNote("progress", text, slot);
  // Every published line must survive the daemon's check unchanged.
  if (note) assert(validNote(note), JSON.stringify([text, note.text]));
  return note?.text;
};

test("public updates name files, branches, functions and options", () => {
  for (const name of [
    "ui/",
    "web/app.js",
    "./web/app.js",
    "src/core/db.ts:12",
    "src/core/db.ts:12:5",
    ".github/workflows/ci.yml",
    "tests/architect-progress.test.ts",
    "docs/指南.md",
    "docs/指南/web.md",
    "feature/web-device-access",
    "Android/iOS",
    "and/or",
    "读/写",
    "3/4",
    "Vue.js/React",
    "observe()",
    "Store.put",
    "Store.put()",
    "r.inputClosed",
    "process.env",
    "package.json",
    ".gitignore",
    "01-intro.md",
    "--json",
    "--no-verify",
    "v0.1.6",
    "0.1.6-rc.1",
    "b177c06",
    "a1b2c3d4e5f6",
    "ab/" + "xyz/".repeat(19) + "a",
  ]) {
    assert.equal(line("Check `" + name + "` now"), "Check " + name + " now");
    // Chinese text often leaves no space around a name.
    assert.equal(line("修改`" + name + "`，继续"), "修改" + name + "，继续");
    assert.equal(line("Check " + name + " now"), "Check " + name + " now");
    assert.equal(line("Check " + name + "."), "Check " + name + ".");
  }
  for (const [text, shown] of [
    ["以及 `ui/` 目录", "以及 ui/ 目录"],
    [
      "修改 `observe()` 和 `feature/web-device-access`",
      "修改 observe() 和 feature/web-device-access",
    ],
    ["接着看 web/app.js 的已读逻辑。", "接着看 web/app.js 的已读逻辑。"],
    ["支持 Android/iOS 两端。", "支持 Android/iOS 两端。"],
    ["加上 --json 参数。", "加上 --json 参数。"],
    ["加上 -s 参数", "加上 -s 参数"],
    ["加上 `-s` 和 `--json` 参数", "加上 -s 和 --json 参数"],
    ["use --json and web/app.js", "use --json and web/app.js"],
    // Without backticks "-s and" would read as an option with its value.
    ["`-s` and `--json`", "… and --json"],
    ["Use `--json` v2", "Use … v2"],
    // A secret label only covers the span directly after it.
    ["修改 token 校验 `verify` 的实现", "修改 token 校验 verify 的实现"],
    ["The token `src/token.ts` reads", "The token src/token.ts reads"],
    ["密码由 `check()` 校验", "密码由 check() 校验"],
    ["密码 `check()` 校验", "密码 check() 校验"],
    ["先改web/app.js和src/db.ts。", "先改web/app.js和src/db.ts。"],
    [
      "Move `put()` from `src/db.ts` with `git mv a b` to `/srv/x`",
      "Move put() from src/db.ts with … to …",
    ],
    [
      "Compare `read`/`write` (see web/a.js).",
      "Compare read/write (see web/a.js).",
    ],
    ["`tool`", "tool"],
  ])
    assert.equal(line(text), shown);
});

test("public updates withhold commands, locations, hosts, values and credentials", () => {
  // Outside inline code some samples are several words or ordinary prose.
  const spans = [
    "git status",
    " tool ",
    "db.ts:12",
    "localhost:3000",
    "10.0.0.1",
    "example.com",
    "@types/node",
    "MODE=fast",
    "'x'",
    '"x"',
    "$HOME",
    "a?b",
    "src/*.ts",
    "<tag>",
    "{x}",
    "a\u200bb",
    "\x1b[31mred",
    ".env",
    ".env.local",
    "id_rsa",
    "id_ed25519.pub",
    "server.pem",
    "server.key",
    "x.token",
    "credentials.json",
    ".credentials.json",
    "secrets.yml",
    "-phunter2",
    "--password",
    "--api-key",
    "etc／passwd",
    "etc∕passwd",
    "etc⁄passwd",
    "%2e%2e",
    "ABCDEFGH1JKLMNOP",
    "key-AbC1dEf2GhI3jKl4MnO5",
    "a1b2c3d4e5f60",
    "文档/a/b.md",
    "ab/" + "x".repeat(39) + "." + "y".repeat(38),
  ];
  // Outside inline code only the unsafe word is replaced.
  const words = [
    "a/../b",
    "a/..",
    "..a/../../b",
    "$HOME/x/y",
    "%2e%2e/x",
    "a//b/c",
    "a\\b",
    "a/b?q=1",
    "config/.env",
    "config/.env.local",
    ".ssh/id_rsa",
    "tls/server.key",
    "tls/server.pem:3",
    "config/credentials.json",
    "deploy/secrets/x",
    "github.com/team/repo",
    "git.example/team/repo",
    "10.0.0.0/8",
    "host:22/x/y",
    "node_modules/@types/node",
    "-I/usr/include",
    "--out=dist/x",
    "runs/a1b2c3d4e5f6a7b8",
    "AbCdEfGhIjKl/1MnOpQrStUv/WxYzAbCdEf",
    "ab/" + "xyz/".repeat(19) + "ab",
  ];
  // These still hide the whole line outside inline code.
  const lines = [
    "/x",
    "/etc/passwd",
    "~/x",
    "~user/x",
    "../x",
    "../../etc/passwd",
    "C:\\x",
    "\\\\host\\share",
    "https://x.example/a",
    "file:///etc/passwd",
    "www.example.com",
    "dev@example.com",
    "token/ghp_abcdefgh1234",
    "sk-abcdefgh1234",
    "x".repeat(32),
    "x/" + "a-".repeat(16),
    "--password",
    "--auth-token",
  ];
  assert.equal(line("A " + "`" + "x".repeat(81) + "` b"), "A … b");
  for (const value of [...spans, ...words, ...lines]) {
    assert.equal(line("Check `" + value + "` now"), "Check … now", value);
    assert.equal(line("修改`" + value + "`的内容"), "修改…的内容", value);
    assert.equal(line("`" + value + "`"), undefined, value);
  }
  for (const value of words) {
    assert.equal(line("Check " + value + " now"), "Check … now", value);
    assert.equal(line("Check " + value + ", now"), "Check …, now", value);
    assert.equal(line(value), undefined, value);
  }
  for (const value of lines)
    assert.equal(line("Check " + value + " now"), undefined, value);
  for (const text of [
    // Other scripts and punctuation end a word. The path stays absolute.
    "看/etc/passwd的内容",
    "见（/home/user/x）。",
    "打开~/x/y吧",
    "`echo x`/etc/passwd",
    // Joining names must not create an address or a secret.
    "`https`://`x.example`",
    "`sk`-`abcdefgh1234`",
    "`token`: abcdefgh",
    "`src`/ and `x`@`y`",
    // A quoted value belongs to the option before it.
    'git commit -m "a private message"',
    'Run --title="a private title"',
    "hello --password secret",
  ])
    assert.equal(line(text), undefined, text);
});

test("public updates withhold values next to a secret label or an option", () => {
  for (const label of [
    ..."password passwd passphrase passcode secret token credential".split(" "),
    ..."credentials 密码 口令 令牌 密钥 凭据 凭证 验证码".split(" "),
    ...["API key", "access key", "private_key", "accessToken"],
  ])
    for (const joint of ["", " ", " is ", " was “", "是 ", " 为", "叫：", ", "])
      assert.equal(
        line("Use " + label + joint + "`hunter2` now"),
        "Use " + label + joint + "… now",
      );
  for (const [text, shown] of [
    ["密码是 `hunter2`", "密码是 …"],
    ["密码 `hunter2`", "密码 …"],
    ["密码：`hunter2`", "密码：…"],
    ["the token `a8f3k2l9`", "the token …"],
    ["`token` is `a8f3k2l9`", "token is …"],
    // The shared redaction also covers an English label with a colon.
    ["password: `hunter2`", undefined],
    ["Use `--password` `hunter`", "Use … …"],
    ["`-p` `hunter2`", "-p …"],
    ["Run -p `hunter2`", "Run -p …"],
    ["Run --port `v3000`", "Run --port …"],
    ["mysql -p hunter2 -u root", undefined],
    ["curl -u user:pass host", undefined],
    ["Run -p $PASS", undefined],
    ["Run --user me:pass", undefined],
    ["Run --user me@host", undefined],
    ["Run --port 3000", undefined],
  ] as const)
    assert.equal(line(text), shown, text);
});

test("a message of several lines keeps its emphasis and loses its block markers", () => {
  for (const [text, shown] of [
    [
      "先回答。\n\n**“整段”是什么**：一张纸条",
      "先回答。 **“整段”是什么**：一张纸条",
    ],
    ["## 计划\n先看 `src/db.ts`", "**计划** 先看 src/db.ts"],
    ["### The **plan** \r\nRead", "The **plan** Read"],
    ["## `src/db.ts`\nRead", "**src/db.ts** Read"],
    ["Next:\n- one\n  * two\n+ three", "Next: • one • two • three"],
    ["1. one\n2. two", "1. one 2. two"],
    ["Done\n\n---\n\nNext\n***\nEnd", "Done Next End"],
    // A single line may be an older note, which must read back unchanged.
    ["## Plan", "## Plan"],
    ["- one - two", "- one - two"],
    // A prompt at the start still hides a command.
    ["# rm -r data\nDone", undefined],
    ["$ make\nDone", undefined],
  ] as const) {
    assert.equal(line(text), shown, JSON.stringify(text));
    if (shown) assert.equal(line(shown), shown);
  }
});

test("emphasis and links do not separate a secret from its label or option", () => {
  for (const [text, shown] of [
    ["**密码**：`hunter2`", "**密码**：…"],
    ["密码是 **`hunter2`**", "密码是 **…**"],
    ["the *token* `a8f3k2l9`", "the *token* …"],
    ["~~token~~ `a8f3k2l9`", "~~token~~ …"],
    ["## Token\n`a8f3k2l9` works", "**Token** … works"],
    ["**password**: hunter2", undefined],
    ["The [password](a.md): hunter2", undefined],
    ["Run **--token** abc", undefined],
    ["Run **`-p`** `hunter2`", undefined],
    ["Run *-p* hunter2", undefined],
    ["Run **--port** 3000", undefined],
    ["See **/etc/hosts**", undefined],
    ["See **~/x**", undefined],
    // Other names keep their emphasis.
    ["Run **`--json`** on **`src/db.ts`**", "Run **--json** on **src/db.ts**"],
    ["见 **docs/web.md**", "见 **docs/web.md**"],
    ["2 * 3 ~5", "2 * 3 ~5"],
  ] as const)
    assert.equal(line(text), shown, text);
});

test("a published line reads back unchanged and older notes stay valid", () => {
  // The rule before names were allowed. Its notes can still be in the
  // activity file of a worker that outlived the daemon's upgrade.
  const before = (value: string) => {
    const text = value
      .replace(/`[^`\r\n]+`/gu, "…")
      .replace(/\s+/gu, " ")
      .trim();
    return !text ||
      text.length > 200 ||
      value.includes("``") ||
      /^…(?:\s*…)*$/u.test(text) ||
      /[\p{Cc}\p{Cf}\p{Cs}]/u.test(text) ||
      /[<>{}`]|^\[|^[$>#] |-----BEGIN|(?:\w+:\/\/|www\.)|(?:^|[\s("'=])[~.]*[\\/]|[a-z]:\\|[\w.-][/\\][\w.-]|(?:^|\s)--?\w|[\w+.-]+@[\w.-]+|[a-zA-Z0-9_+=-]{32,}/iu.test(
        text,
      ) ||
      excerpt(text, 8192) !== text
      ? undefined
      : text;
  };
  const parts = [
    ..." \t`/\\.:-~@=\"'()[],，。…",
    ..."  ``//..--",
    "看",
    "文/.env",
    "a",
    "web/app.js",
    "src/db.ts:12",
    "observe()",
    "--json",
    "-s",
    "token",
    "token:",
    "--password",
    ".env",
    "..",
    "../",
    "/etc",
    "~/x",
    "id_rsa",
    " ghp_abcdefgh1234 ",
    "www",
    "https",
    "10.0.0.1",
    "x".repeat(20),
    "b1".repeat(6),
    "🧭",
    " and ",
    " 3000 ",
    " `-s`",
    " `--json` ",
    " -p hunter2 ",
    " -p `hunter2`",
    " --port 3000",
    " --port `v3000`",
    "密码是 `a8f3k2l9`",
    " the token `a8f3k2l9` ",
    "**",
    " **",
    "** ",
    "*",
    "~~",
    "\n",
    "\n- ",
    "\n## ",
  ];
  // Park and Miller's generator keeps a failure reproducible.
  let seed = 7;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  let shown = 0,
    older = 0,
    withdrawn = 0,
    cut = 0,
    labels = 0;
  for (let i = 0; i < 20000; i++) {
    let text = "";
    for (let n = 1 + next(i % 8 ? 9 : 90); n > 0; n--)
      text += parts[next(parts.length)];
    for (const slot of [undefined, 1]) {
      const result = line(text, slot);
      if (!result) continue;
      shown++;
      if (result.endsWith("…")) cut++;
      assert([...result].length <= (slot ? 120 : 200));
      assert.doesNotMatch(result, /ghp_|`|(?:^|\s)~?\/\w/, text);
      assert.doesNotMatch(
        result,
        /(?:^|\s)(?:-\w[\w-]* \w|--\w[\w-]* \w*[\d:@])/,
        text,
      );
      // Clients draw the line without these.
      assert.doesNotMatch(
        result.replace(/\*+|~~/gu, ""),
        /ghp_|(?:^|\s)(?:~?\/\w|-\w[\w-]* \w|--\w[\w-]* \w*[\d:@])/,
        text,
      );
      // A stray backtick can turn the value into prose, as before.
      if (/(?:密码是|token) …/.test(result)) labels++;
      if (
        !/`/.test(text.replace(/`(?:-s|--json|hunter2|v3000|a8f3k2l9)`/g, ""))
      )
        assert.doesNotMatch(result, /a8f3k2l9/, text);
    }
    const old = before(text);
    if (!old) continue;
    older++;
    // Only a marker that separates an option or a label from its secret
    // withdraws an older note.
    const now = line(old);
    if (now === undefined && old !== old.replace(/\*+|~~/gu, "")) withdrawn++;
    else assert.equal(now, old, JSON.stringify(text));
  }
  const seen = [shown, older, withdrawn, cut, labels];
  assert(shown > 1000 && older > 1000 && cut > 100 && labels > 100, `${seen}`);
  assert(withdrawn < older / 20, `${seen}`);
});

test("a name that crosses the length limit is omitted whole", () => {
  // The start of the last two reads as a private key and as a secret option.
  for (const name of ["docs/reader.md", "tls/server.keys/x", "--token-file"])
    for (const code of ["`", ""])
      for (let room = 1; room <= name.length + 3; room++) {
        const lead = "检".repeat(119 - room) + " ";
        assert.equal(
          line(lead + code + name + code + " 完成", 1),
          room <= name.length
            ? lead.trim() + "…"
            : lead + name + (room === name.length + 3 ? " 完成" : "…"),
        );
      }
  // The ellipsis must not turn a bare label into a redacted value.
  assert.equal(line("检".repeat(112) + " token: , then more", 1), undefined);
});

test("Claude and Codex workers publish names and withhold locations and commands", async (t) => {
  const said =
    "接着看 `web/app.js` 的 `observe()`，跳过 `cat private.txt`，支持 Android/iOS";
  const shown = "接着看 web/app.js 的 observe()，跳过 …，支持 Android/iOS";
  const hidden = "Open /private/place first";
  for (const adapter of ["claude", "codex"]) {
    const f = await setup({
      architect: { adapter },
      modules: { quota: { enabled: false } },
    });
    t.after(f.close);
    const codex = readFileSync("tests/fixtures/codex.cjs", "utf8").replace(
      "else finish();",
      `else {
      for (const text of ${JSON.stringify([said, hidden])})
        notify("item/completed", {
          item: { type: "agentMessage", phase: "commentary", id: text, text },
        });
      finish();
    }`,
    );
    const claude = String.raw`
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
  const {uuid,session_id}=JSON.parse(line);
  const send=x=>console.log(JSON.stringify({...x,session_id}));
  send({type:"command_lifecycle",command_uuid:uuid,state:"started"});
  const texts=${JSON.stringify([said, hidden])}.map(text=>({type:"text",text}));
  send({type:"assistant",message:{content:[...texts,{type:"tool_use",name:"Read",id:"r",input:{file_path:"/private/place"}}]}});
  send({type:"user",message:{content:[{type:"tool_result",tool_use_id:"r",content:"private"}]}});
  send({type:"result",result:"Done",user_message_uuids:[uuid],usage:{input_tokens:1}});
  send({type:"command_lifecycle",command_uuid:uuid,state:"completed"});
});`;
    writeFileSync(
      f.dir + "/" + adapter,
      "#!/usr/bin/env node\n" + (adapter === "codex" ? codex : claude),
      { mode: 0o700 },
    );
    const { runId } = await f.follow("Inspect");
    await f.until((s) => s.runs[0]?.status === "completed");
    const read = () => f.api("runs/" + runId + "/activity");
    const view = await read();
    assert.deepEqual(
      view.notes.map((n: any) => [n.kind, n.text]),
      [["progress", shown]],
      adapter,
    );
    assert(!view.summary.gap);
    assert.doesNotMatch(JSON.stringify(view), /private/);
    await f.restart();
    assert.deepEqual(await read(), view);
  }
});

test("notes preserve request, progress, quiet claims and the original tool tail", () => {
  const a = emptyActivity();
  const send = (record: Omit<ActivityRecord, "seq" | "at" | "v">) =>
    apply(a, { v: 1, seq: a.seq + 1, at: 10 + a.seq, ...record }, 1, 5000);
  send({ kind: "request.started" });
  a.review = { step: 0, through: 1, since: 10 };
  const update = {
    kind: "architect.note",
    note: displayNote("progress", "Testing input"),
  } as const;
  assert.deepEqual(send(update), { transition: false, progress: false });
  send(update);
  assert.equal(a.notes?.length, 1);
  assert.equal(a.review.through, a.seq);
  assert.equal(a.lastActivityAt, 10);
  assert.equal(a.lastProgressAt, undefined);
  assert.equal(summary(a).requestStartedAt, 10);
  send({ kind: "request.usage", tokens: { context: 1 } });
  assert.equal(a.timing?.modelMs, 3);
  for (let i = 0; i < 54; i++)
    send({ kind: "architect.note", note: displayNote("plan", "Check " + i) });
  assert.equal(Number(a.notes?.length), activityLimits.tail);
  assert(a.notesTruncated);
  assert(!a.gap);
  assert.deepEqual(a.tail, []);
  const view = summary(a);
  assert.equal(view.latest?.kind, "plan");
  assert.equal(view.latest?.seq, a.seq);
  const stale = a.seq;
  apply(a, { v: 1, seq: stale, at: 500, ...update }, 1, 5000);
  assert.equal(summary(a).latest?.kind, "plan");
});

test("a child ending during a tool does not imply the parent read the result", () => {
  const a = emptyActivity();
  const send = (record: Omit<ActivityRecord, "seq" | "at" | "v">) =>
    apply(a, { v: 1, seq: a.seq + 1, at: 40, ...record }, 1, 40);
  send({
    kind: "architect.note",
    note: displayNote("title", "Before the slot", 2),
  });
  send({ kind: "tool.started", tool: "read", operation: "open" });
  for (const slot of [2, 1])
    send({ kind: "subagent.update", subagent: { slot, status: "running" } });
  send({ kind: "subagent.update", subagent: { slot: 2, status: "completed" } });
  send({
    kind: "subagent.update",
    subagent: { slot: 2, status: "completed", tokens: 30 },
  });
  send({
    kind: "architect.note",
    note: displayNote("summary", "Late text", 2),
  });
  send({
    kind: "tool.ended",
    tool: "read",
    operation: "open",
    outcome: "succeeded",
  });
  assert.deepEqual(
    a.notes?.map((n) => n.kind),
    ["child", "child", "child"],
  );
  send({ kind: "tool.started", tool: "edit", operation: "next" });
  assert.equal(a.notes?.at(-1)?.kind, "continued");
  assert.equal(a.subagents?.items[0].status, "running");
  assert.equal(a.subagents?.items[1].summary, undefined);
  assert.equal(a.subagents?.items[1].title, undefined);
  assert.equal(a.completed, 1);
  assert.equal(a.open.length, 1);
});

test("successive live child turns withdraw transient captions even if the last end is missing", () => {
  const a = emptyActivity();
  const agents = nativeAgents((event) => {
    assert.equal(event.type, "activity");
    if (event.type !== "activity") return;
    const frame = parseActivity(
      JSON.stringify({ v: 1, seq: a.seq + 1, at: 12, ...event.event }),
    );
    assert(frame);
    apply(a, frame, 1, 30);
  });
  agents.start("child");
  agents.note("child", "title", "Review work");
  agents.update("child", { resumed: true, step: "command", tokens: 24 }, true);
  for (const mode of [true, "new-run"] as const) {
    agents.note("child", "progress", "Checking output");
    agents.note("child", "summary", "Checking reports");
    agents.note("child", "action", "cargo test");
    const row = () => a.subagents!.items[0];
    assert(row().summary && row().progress && row().action);
    // The next run has an identical state and step, with no intervening
    // completion. A heartbeat must not revive the superseded captions.
    agents.update(
      "child",
      { resumed: true, step: "command", status: "running" },
      mode,
    );
    agents.update("child", { tools: 1 });
    assert.equal(row().title, "Review work");
    assert.equal(row().summary, undefined);
    assert.equal(row().progress, undefined);
    assert.equal(row().action, undefined);
    assert.equal(row().tokens, mode === true ? 24 : undefined);
  }
  assert(!a.gap);
  assert.equal(a.lastProgressAt, undefined);
  assert.equal(a.notes?.length, 1);
});

test("child labels survive restart but ephemeral captions expire at settlement and restart", (t) => {
  const dir = mkdtempSync("/tmp/aeolus-progress-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = dir + "/attempt.activity";
  const writer = activityWriter(() => file);
  t.after(() => writer.close());
  const agents = nativeAgents((event) => {
    assert(event.type === "activity");
    writer.emit(event.event);
  });
  agents.start("id1");
  agents.start("id2");
  agents.note("id1", "title", "Run tests");
  agents.note("id1", "title", "Duplicate");
  agents.note("id1", "summary", "Compiling");
  agents.note("id1", "progress", "Running build");
  agents.note("id1", "action", "cargo test secret");
  agents.note("id2", "title", "Check the build");
  agents.note("id2", "title", "/private/key");
  agents.note("other", "summary", "Unrelated");
  agents.update("id1", { tokens: 50 });
  const now = Date.now() + 1;
  const first = track(
    file,
    undefined,
    1,
    now,
    false,
    false,
    "architect",
  )!.activity;
  const row = summary(first).subagents!.items[0];
  assert.equal(row.title, "Run tests");
  assert.equal(row.summary?.text, "Compiling");
  assert.equal(row.action, "cargo test …");
  assert.equal(row.progress?.text, "Running build");
  assert.equal(row.tokens, 50);
  assert.equal(first.subagents!.items[1].title, "Check the build");
  agents.update("id1", { status: "completed" });
  agents.note("id1", "summary", "Late text");
  agents.update("id1", { status: "running", resumed: true }, "new-run");
  const copy = JSON.parse(JSON.stringify(first));
  const second = track(
    file,
    copy,
    1,
    now + 1001,
    false,
    false,
    "architect",
  )!.activity;
  const resumed = summary(second).subagents!.items[0];
  assert.equal(resumed.title, "Run tests");
  assert.equal(resumed.status, "running");
  for (const key of ["tokens", "summary", "progress", "action"] as const)
    assert.equal(resumed[key], undefined);
  agents.note("id1", "summary", "Finishing");
  const end = track(
    file,
    second,
    1,
    now + 1002,
    true,
    false,
    "architect",
  )!.activity;
  assert.equal(end.subagents!.items[0].status, "unknown");
  assert.equal(end.subagents!.items[0].summary, undefined);
  assert.equal(row.status, "running");
  assert.doesNotMatch(
    readFileSync(file, "utf8"),
    /private|secret|Unrelated|Late text/,
  );
  const child = track(
    file,
    undefined,
    1,
    now,
    true,
    false,
    "executor",
  )!.activity;
  assert(child.gap && !child.subagents && !child.notes);
});
