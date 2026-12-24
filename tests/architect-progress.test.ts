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
// @ts-expect-error Daemon tests do not check the types of the client.
import { emphasis, plainText } from "../client/markdown.js";
// @ts-expect-error
import { milestone } from "../client/progress.js";
import { displayNote, readNote } from "../src/contracts/progress.ts";
import { mask, redact } from "../src/contracts/redact.ts";
import { apply, track } from "../src/modules/supervision/activity.ts";
import { activityWriter } from "../src/modules/supervision/writer.ts";
import { nativeAgents } from "../src/modules/architects/subagents.ts";
import { setup } from "./fixture.ts";
import {
  development,
  harmless,
  labelled,
  places,
  tokens,
} from "./redact-cases.ts";

test("a note has a known kind, one line and a bounded length", () => {
  const parse = (note: unknown, kind = "architect.note") =>
    parseActivity(JSON.stringify({ v: 1, at: 10, seq: 1, kind, note }));
  for (const text of [
    "",
    " ",
    "raw \x1b[32m",
    "bad\u202e",
    "bad\ud800",
    "two\nlines",
    "two\u2028lines",
    "x".repeat(201),
  ])
    assert.equal(parse({ kind: "summary", text }), undefined);
  for (const text of [
    "",
    " ",
    "\u202e",
    "…",
    "***",
    "`***`, ***",
    "x".repeat(8193),
  ])
    assert.equal(displayNote("progress", text), undefined);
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
    { kind: "action", slot: 1, text: "git diff\nhidden" },
    { kind: "action", slot: 1, text: "x".repeat(121) },
    { kind: "plan", slot: 1, text: "child" },
    ...[null, 0, 65, 1.5, "3"].map((slot) => ({
      kind: "title",
      text: "build",
      slot,
    })),
  ])
    assert(!parse(note));
  assert(!parse({ kind: "progress", text: "update" }, "message.completed"));
  const command = displayNote("action", "git diff src/*.ts\nprivate", 1);
  assert.deepEqual(command, {
    kind: "action",
    slot: 1,
    text: "git diff src/*.ts …",
  });
  assert.deepEqual(parse(command)?.note, command);
  for (const [kind, slot, limit] of [
    ["title", 64, 80],
    ["summary", 2, 120],
    ["progress", undefined, 200],
  ] as const) {
    const note = displayNote(kind, "🧭".repeat(400), slot)!;
    assert.equal([...note.text].length, limit);
    assert(note.text.endsWith("…"));
    assert.deepEqual(parse(note)?.note, note);
    assert(!parse({ ...note, text: note.text + "x" }));
  }
});

const line = (text: string, slot?: number) => {
  const note = displayNote("progress", text, slot);
  // The daemon reads every published line back without a change.
  if (note) assert.deepEqual(readNote(note), note, JSON.stringify(text));
  return note?.text;
};
// What a person sees in the terminal, the browser and the app.
const seen = (text: string) => plainText(emphasis(line(text) ?? ""));
const bare = (text: string) => text.replaceAll("\x60", "");

test("public updates show development text as it is", () => {
  for (const text of [...development, ...harmless]) {
    // Without its backticks, the word after this header reads as its value.
    if (text.startsWith("Send the `Authorization: Bearer`")) continue;
    assert.equal(seen(text), bare(text));
    const stars = text.match(/\*+/g) ?? [];
    if (stars.length < 2) assert.equal(line(text), bare(text));
  }
  for (const name of [
    "spacemit,bifurcation-gpios",
    "pcie@ca400000",
    "&pcie0",
    "#gpio-cells",
    "CONFIG_PCIE_SPACEMIT=y",
    "0xd4280000",
    "dev->bus->number",
    "struct pci_dev *pdev",
    "<linux/gpio.h>",
    "/var/log/dmesg",
    "/dev/ttyUSB0",
    "~/linux/arch/riscv",
    "../out/riscv",
    "https://docs.kernel.org/PCI/index.html",
    "developer@example.org",
    "make -j32 ARCH=riscv",
    "dmesg | grep pcie",
    "1da177e4c3f41524e886b7f1b8a0c1fc7321cac2",
    "foo(a, b)",
    "irq[0]",
    "Vec<u32>",
    "a && b",
    "{status: 1}",
    "web/app.js:12:5",
    "docs/指南.md",
    "feature/web-device-access",
    "--no-verify",
    "Store.put()",
    ".gitignore",
  ]) {
    for (const code of ["`" + name + "`", "``" + name + "``", name]) {
      assert.equal(line(`Check ${code} now`), `Check ${name} now`);
      // Chinese text often leaves no space around a name.
      assert.equal(line(`修改${code}，继续`), `修改${name}，继续`);
    }
    // A longer line pairs its stars, so code keeps them behind an escape.
    assert.equal(
      seen(`**Two** of \`${name}\`, \`${name}\` and \`a * b\``),
      `Two of ${name}, ${name} and a * b`,
    );
  }
  for (const code of [
    "ops[i](dev)",
    "a ~~ b ~~ c",
    "\\*x\\* \\[y\\]",
    "**argv",
  ])
    assert.equal(seen(`Read \`${code}\` **now**`), `Read ${code} now`);
});

test("public updates mask credentials and keep the text around them", () => {
  for (const token of tokens)
    for (const [name, write] of places) {
      if (name === "in a link" && token.startsWith("1//")) continue;
      const shown = bare(write(mask).replace(`**${mask}**`, mask));
      assert.equal(
        line(write(token)),
        name === "alone" ? undefined : shown,
        `${token} ${name}`,
      );
      // Two of them do not read as emphasis.
      if (name === "in a code span")
        assert.equal(
          seen(write(token) + ", " + write(token)),
          shown + ", " + shown,
        );
    }
  for (const [text, shown] of labelled) {
    const flat = shown.replace(/\s+/g, " ").trim();
    // A code block or a code span is one line of the message.
    for (const [write, want] of [
      [text, flat],
      ["先运行 `" + text + "`，再看", "先运行 " + flat + "，再看"],
      ["Then:\n```sh\n" + text + "\n```\ndone", "Then: " + flat + " done"],
    ])
      assert.equal(line(write), want === mask ? undefined : want);
  }
  for (const [text, shown] of [
    ["**password**: `hunter2` now", "password: *** now"],
    [
      "The [password](a.md): x\npassword: hunter2",
      "The password: x password: ***",
    ],
    ["Run **--token** S3cretPassw0rd", "Run --token ***"],
    ["\u200bpass\u200bword: hunter2 now", "password: *** now"],
    ["`API_TOKEN=abc123`\n`API_TOKEN=def456`", "API_TOKEN=*** API_TOKEN=***"],
    // Joined lines and code without its backticks are one text.
    ["Set `API_TOKEN` = `abcdef`", "Set API_TOKEN = ***"],
    [
      "(`API`_TOKEN=abcdef) (`API`_TOKEN=xyz)",
      "(API_TOKEN=***) (API_TOKEN=***)",
    ],
  ])
    assert.equal(seen(text), shown);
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
    // A code block stays, as one line. Its own markers are no Markdown.
    [
      "Run:\n```sh\n# build\n- make -j32\n```\nThen **boot**",
      "Run: # build - make -j32 Then **boot**",
    ],
    ["~~~\n```\nint *a;\n~~~\nb", "int *a; b"],
    ["Cut off:\n```c\nreturn `x`;", "Cut off: return x;"],
    ["```\n```", undefined],
    ["Review ```x = 1``` and `unclosed", "Review x = 1 and unclosed"],
    ["`one\ntwo`", "one two"],
    ["$ make\nDone", "$ make Done"],
    // Characters that nobody can see do not hide the message.
    ["Boot \x1b[32mok\x1b[0m\u202e 👩\u200d💻\ud800", "Boot ok 👩💻"],
    ["one\u2028two\u0007", "one two"],
  ] as const) {
    assert.equal(line(text), shown, JSON.stringify(text));
    if (shown) assert.equal(line(shown), shown);
  }
});

test("a published line reads back unchanged, whatever it is made of", () => {
  const rows = [
    ...development,
    ...harmless,
    ...tokens,
    ...labelled.map(([text]) => text),
  ];
  const joints = [
    ..." \t\n`*~\\=:，&…",
    ...["", "**", "``", "```\n", "\n```\n", "\n- ", "\n## ", "](a)", " [x"],
    ...["\u200b", "\x1b[31m", "\ud800", "\ufdd0"],
  ];
  // Park and Miller's generator keeps a failure reproducible.
  let seed = 7;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  let shown = 0,
    cut = 0,
    masked = 0;
  for (let i = 0; i < 6000; i++) {
    let text = "";
    for (let n = 1 + next(5); n > 0; n--) {
      const row = rows[next(rows.length)];
      const from = next(4) ? 0 : next(row.length);
      text += row.slice(from, next(3) ? undefined : from + next(40));
      text += joints[next(joints.length)] + joints[next(joints.length)];
    }
    for (const slot of [undefined, 1]) {
      const result = line(text, slot);
      if (!result) continue;
      shown++;
      if (result.endsWith("…")) cut++;
      if (/(?:\\?\*){3}/.test(result)) masked++;
      assert.equal(line(result, slot), result, JSON.stringify(text));
      assert.equal(redact(result), result, JSON.stringify(text));
      assert([...result].length <= (slot ? 120 : 200));
      assert.doesNotMatch(result, /[\p{Cc}\p{Cf}\p{Cs}\ufdd0`]/u);
    }
  }
  assert(
    shown > 10000 && cut > 1000 && masked > 1000,
    `${[shown, cut, masked]}`,
  );
});

test("the length limit shows no part of a credential", () => {
  const token = tokens.find((value) => value.startsWith("ghp_"))!;
  for (const secret of [
    token,
    "`API_TOKEN=" + token + "`",
    "https://user:hunter2x@example.org/a",
  ]) {
    const shown = bare(redact(secret));
    for (let room = 1; room < shown.length + 4; room++) {
      const lead = "检".repeat(119 - room) + " ";
      const result = line(lead + secret + " 完成", 1)!;
      assert([...result].length <= 120);
      assert.doesNotMatch(result, /ghp|q7Z|hunter/);
      const kept = plainText(emphasis(result)).replace(/…$/, "").trimEnd();
      assert((lead + shown + " 完成").startsWith(kept), result);
    }
  }
  assert.match(line("检".repeat(110) + " 0xd4280000 done", 1)!, /0xd42800…$/);
});

test("notes of an older worker stay valid and get the mask of today", (t) => {
  const dir = mkdtempSync("/tmp/aeolus-notes-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = dir + "/attempt.activity";
  const notes = [
    // Lines of the filter that knew names, and of the one before it.
    "Move put() from src/db.ts with … to …",
    "Run **--json** on **src/db.ts** …",
    "## Plan",
    "… and --json",
    "密码是 …",
    "x",
    // Earlier filters let these through.
    ["Use hf_abcdefghijk now", "Use *** now"],
    ["mem0_abcdefghijk", mask],
    // Nobody but a broken worker writes these.
    ["API_TOKEN=abcd", "API_TOKEN=***"],
  ].map((row) => (typeof row === "string" ? [row, row] : row));
  writeFileSync(
    file,
    notes
      .map(
        ([text], i) =>
          JSON.stringify({
            v: 1,
            seq: i + 1,
            at: 10,
            kind: "architect.note",
            note: { kind: "progress", text },
          }) + "\n",
      )
      .join(""),
  );
  const { activity } = track(
    file,
    undefined,
    1,
    20,
    false,
    false,
    "architect",
  )!;
  assert.deepEqual(
    activity.notes?.map((note) => "text" in note && note.text),
    notes.map(([, shown]) => shown),
  );
  // The command of a subagent, in the short form of an older worker too.
  for (const [text, shown] of [
    ["git diff …", "git diff …"],
    ["Bash", "Bash"],
    ["bash -c 'API_TOKEN=abcd ls'", "API_TOKEN=*** ls"],
    [mask, ""],
  ])
    assert.deepEqual(readNote({ kind: "action", slot: 1, text }), {
      kind: "action",
      slot: 1,
      text: shown,
    });
  assert.equal(activity.gap, undefined);
});

test("Claude and Codex workers publish names and commands without a credential", async (t) => {
  const token = tokens.find((value) => value.startsWith("ghp_"))!;
  const said = [
    "接着看 `spacemit,bifurcation-gpios` 和 `struct pci_dev *pdev`，日志在 `/var/log/dmesg`",
    "Run:\n```sh\nAPI_TOKEN=" + token + " make -j32 ARCH=riscv\n```",
  ];
  const shown = [
    "接着看 spacemit,bifurcation-gpios 和 struct pci_dev *pdev，日志在 /var/log/dmesg",
    "Run: API_TOKEN=*** make -j32 ARCH=riscv",
  ];
  for (const adapter of ["claude", "codex"]) {
    const f = await setup({
      architect: { adapter },
      modules: { quota: { enabled: false } },
    });
    t.after(f.close);
    const codex = readFileSync("tests/fixtures/codex.cjs", "utf8").replace(
      "else finish();",
      `else {
      for (const text of ${JSON.stringify(said)})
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
  const texts=${JSON.stringify(said)}.map(text=>({type:"text",text}));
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
      shown.map((text) => ["progress", text]),
      adapter,
    );
    assert(!view.summary.gap);
    assert.equal(milestone(view.summary.latest).text, "Progress · " + shown[1]);
    // The arguments and the result of a tool are never a source.
    assert.doesNotMatch(JSON.stringify(view), /private/);
    assert(!JSON.stringify(view).includes(token));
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
  agents.note("id1", "action", "cargo test parser\nsecret");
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
  assert.equal(row.action, "cargo test parser …");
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
