import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs, {
  mkdtempSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  linkSync,
  renameSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionScope } from "../src/contracts/session.ts";
const root = mkdtempSync(join(tmpdir(), "aeolus-clients-"));
after(() => rmSync(root, { recursive: true, force: true }));
const cwd = join(root, "sample_app");
const privateHome = join(root, "state");
const cli = join(root, "bin");
const profile = join(root, ".claude");
const store = join(root, ".codex");
for (const dir of [cwd, privateHome, cli, profile, store]) mkdirSync(dir);
Object.assign(process.env, {
  AEOLUS_HOME: privateHome,
  HOME: root,
  CLAUDE_CONFIG_DIR: profile,
  // The daemon can have this for another purpose.
  CODEX_HOME: join(root, "somebody-else"),
  PATH: cli,
  PRIVATE_MODEL_TOKEN: "hidden",
});
const { sessions: claude, visible: claudeVisible } =
  await import("../src/modules/architects/claude/sessions.ts");
const { terminal, locatePanes, lookupEnv } =
  await import("../src/modules/architects/terminal.ts");
const { writers } = await import("../src/modules/architects/codex/writers.ts");
const { sessions: codex, visible: codexVisible } =
  await import("../src/modules/architects/codex/sessions.ts");
const { identity, content } =
  await import("../src/modules/architects/history.ts");
const { loadModels } = await import("../src/core/models.ts");
const scope: SessionScope = {
  cwd,
  signal: new AbortController().signal,
  cfg: {
    dir: root,
    architect: { adapter: "claude" },
    executors: {},
    models: loadModels(root, {
      fast: {
        model: "fixture",
        baseUrl: "http://127.0.0.1:1",
        apiKeyEnv: "PRIVATE_MODEL_TOKEN",
      },
    }),
  },
};
const directory = join(profile, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
function stub(name: string, script: string) {
  writeFileSync(
    join(cli, name),
    "#!" +
      process.execPath +
      '\nconst fs=require("node:fs"); if(process.env.PRIVATE_MODEL_TOKEN)process.exit(9);\n' +
      script,
    { mode: 0o700 },
  );
}
function message(id: string, role: string, text: unknown, extra: object = {}) {
  return JSON.stringify({
    type: role,
    sessionId: id,
    cwd,
    message: { role, content: text },
    ...extra,
  });
}
test("Claude discovery checks exact paths and busy IDs and limits evidence to visible text", async () => {
  assert.equal(claude.profile().length, 64);
  assert.deepEqual(await claude.find(scope), []);
  assert.deepEqual(await claude.find(scope, "../fake"), []);
  mkdirSync(directory, { recursive: true });
  const id = crypto.randomUUID();
  const busy = crypto.randomUUID();
  const native = join(directory, id + ".jsonl");
  const record = [
    "malformed",
    message(id, "user", "Goal"),
    message(id, "assistant", [
      { type: "thinking", text: "hidden" },
      { type: "text", text: "Public" },
    ]),
    message(id, "user", [{ type: "tool_result", content: "hidden" }]),
    message(id, "user", "secret", { isMeta: true }),
    message(id, "assistant", "secret", { isSidechain: true }),
    message(id, "user", "secret", { isCompactSummary: true }),
    message(busy, "user", "secret"),
    message(id, "user", "secret", { cwd: cwd + "-other" }),
    JSON.stringify({
      type: "custom-title",
      sessionId: id,
      customTitle: "Clean name",
    }),
  ].join("\n");
  writeFileSync(native, record);
  writeFileSync(
    join(directory, busy + ".jsonl"),
    message(busy, "user", "Other"),
  );
  writeFileSync(join(directory, crypto.randomUUID() + ".jsonl"), "garbage");
  writeFileSync(join(directory, "junk.jsonl"), "");
  writeFileSync(join(directory, "index.json"), "[]");
  symlinkSync(native, join(directory, crypto.randomUUID() + ".jsonl"));
  stub(
    "claude",
    `if(JSON.stringify(process.argv.slice(2))!==JSON.stringify(["agents","--json","--cwd",${JSON.stringify(cwd)}]))process.exit(2);
 console.log(JSON.stringify([{sessionId:"${busy}",status:"busy"}]))`,
  );
  const listed = await claude.find(scope);
  assert.equal(listed.length, 2);
  const occupied = listed.find((s) => s.id === busy)!;
  assert.equal(occupied.activity?.status, "busy");
  assert.equal(occupied.activity?.terminal, undefined);
  assert.equal(occupied.messages, undefined);
  const found = listed.filter((s) => !s.activity);
  assert.equal(found.length, 1);
  assert.equal(found[0].title, "Clean name");
  assert.equal(found[0].messages, undefined);
  const [full] = await claude.find(scope, id);
  assert.equal(full.revision, found[0].revision);
  assert.deepEqual(full.messages, [
    { role: "user", text: "Goal" },
    { role: "assistant", text: "Public" },
  ]);
  const large =
    message(id, "user", "First") +
    "\n" +
    "x".repeat(800000) +
    "\n" +
    message(id, "assistant", "Recent");
  writeFileSync(native, large);
  const [newer] = await claude.find(scope, id);
  assert.notEqual(newer.revision, found[0].revision);
  assert.equal(newer.messages!.at(-1)!.text, "Recent");
  writeFileSync(native, large.slice(0, 75000));
  assert.equal((await claude.find(scope, id))[0].title, "First");
  await assert.rejects(claude.find(scope, busy), /busy/);
  await assert.rejects(
    claude.removal!.remove(scope, busy, occupied.revision),
    /busy/,
  );
  await assert.rejects(
    claude.removal!.remove(scope, id, full.revision),
    /changed/,
  );
  assert(existsSync(native));
  const [selected] = await claude.find(scope, id);
  const sidecar = join(directory, id);
  mkdirSync(sidecar);
  await claude.removal!.remove(scope, id, selected.revision);
  assert(!existsSync(native));
  assert(!existsSync(sidecar));
  assert(existsSync(join(directory, busy + ".jsonl")));
  assert(existsSync(join(directory, "index.json")));
  stub("claude", 'console.log("[{}]")');
  await assert.rejects(claude.find(scope), /active/);
  await assert.rejects(claude.find({ ...scope, signal: AbortSignal.abort() }));
  const elsewhere = join(root, "elsewhere");
  renameSync(directory, elsewhere);
  symlinkSync(elsewhere, directory);
  assert.deepEqual(await claude.find(scope), []);
  assert.deepEqual(
    claudeVisible(message(id, "user", "hidden", { cwd: "/another" }), cwd, id)
      .messages,
    [],
  );
});
test("the local file identity survives append and changes on replacement", () => {
  const file = join(root, "transcript");
  writeFileSync(file, "first");
  const before = identity(root, file)!;
  fs.appendFileSync(file, " second");
  const grown = identity(root, file)!;
  assert.equal(grown.backing.id, before.backing.id);
  assert(grown.backing.size > before.backing.size);
  assert.notEqual(grown.revision, before.revision);
  renameSync(file, file + ".old");
  writeFileSync(file, "first second");
  assert.notEqual(identity(root, file)!.backing.id, before.backing.id);
});

test("an open interactive client supplies its own label and a verified terminal until it exits", async (t) => {
  const work = join(root, "open");
  const dir = join(profile, "projects", work.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(dir);
  const id = crypto.randomUUID();
  const other = crypto.randomUUID();
  const current = { ...scope, cwd: work };
  const path = join(dir, id + ".jsonl");
  writeFileSync(path, message(id, "user", "Private goal", { cwd: work }));
  writeFileSync(
    join(dir, other + ".jsonl"),
    message(other, "user", "Other project"),
  );
  const client = {
    sessionId: id,
    cwd: work,
    kind: "interactive",
    status: "idle",
    name: "Review\nchanges",
    pid: process.pid,
  };
  const clients = [client, { ...client, sessionId: other, cwd }];
  stub(
    "claude",
    "console.log(JSON.stringify(" + JSON.stringify(clients) + "))",
  );
  const proc = "/proc/" + process.pid;
  const readlink = fs.readlinkSync;
  let tty = "/dev/pts/42";
  const spy = t.mock.method(fs, "readlinkSync", (p: string) =>
    p === proc + "/cwd" ? work : p === proc + "/fd/0" ? tty : readlink(p),
  );
  syncBuiltinESMExports();
  try {
    assert.equal(terminal(0, work), undefined);
    assert.equal(terminal(-1, work), undefined);
    assert.equal(terminal(0.5, work), undefined);
    assert.equal(terminal(Number.MAX_SAFE_INTEGER, work), undefined);
    assert.equal(terminal(process.pid, cwd), undefined);
    const first = await claude.find(current);
    assert.equal(first.length, 1);
    assert.equal(first[0].title, "Review changes");
    assert.deepEqual(first[0].activity, { status: "open", terminal: tty });
    assert(!JSON.stringify(first).includes("Private goal"));
    await assert.rejects(claude.find(current, id), /still open/);
    stub(
      "tmux",
      'if(!process.argv.includes("-f")||!process.argv.some(a=>a.includes("/dev/pts/42")))process.exit(1);console.log("/dev/pts/42\\tsample:2.1")',
    );
    assert.equal(
      (await claude.find(current))[0].activity!.terminal,
      "sample:2.1",
    );
    stub("tmux", 'console.log("/dev/pts/42\\tsample:4.3")');
    await assert.rejects(claude.find(current, id), {
      activity: { status: "open", terminal: "sample:4.3" },
    });
    stub(
      "tmux",
      'console.log("/dev/pts/42\\tone:2.1\\n/dev/pts/42\\ttwo:1.2\\n/dev/pts/43\\tother:1.1")',
    );
    assert.equal((await claude.find(current))[0].activity!.terminal, tty);
    stub("tmux", 'console.log("/dev/pts/42\\tbad\\x1b:0.0")');
    assert.equal((await claude.find(current))[0].activity!.terminal, tty);
    await assert.rejects(locatePanes(first, process.env, AbortSignal.abort()), {
      name: "AbortError",
    });
    tty = "pipe:[123]";
    assert.equal(terminal(process.pid, work), undefined);
    stub("claude", 'console.log("[]")');
    const [closed] = await claude.find(current, id);
    assert.equal(closed.activity, undefined);
    assert.equal(closed.revision, first[0].revision);
    assert.equal(closed.messages![0].text, "Private goal");
  } finally {
    spy.mock.restore();
    syncBuiltinESMExports();
  }
});
test("Codex checks verified rollout files once and distinguishes missing tools from failed checks", async () => {
  const env = lookupEnv(scope.cfg);
  const paths = [join(store, "first file"), join(store, "second")];
  assert.equal((await writers(paths, env, scope.signal)).size, 0);
  stub("lsof", "process.exit(2)");
  try {
    assert.equal((await writers([], env, scope.signal)).size, 0);
    await assert.rejects(writers(paths, env, scope.signal), /Could not check/);
    await assert.rejects(writers(paths, env, AbortSignal.abort()), {
      name: "AbortError",
    });
    stub("lsof", "process.exit(1)");
    assert.equal((await writers(paths, env, scope.signal)).size, 0);
    stub(
      "lsof",
      [
        'const paths=process.argv.slice(process.argv.indexOf("--")+1);',
        'require("node:assert/strict").deepEqual(paths,' +
          JSON.stringify(paths) +
          ");",
        'console.log("p100\\nf3\\naw\\nn"+paths[0]+"\\nf4\\nau\\nn"+paths[1]);',
        'console.log("p200\\nf7\\nau\\nn"+paths[1]);',
      ].join("\n"),
    );
    const result = await writers(paths, env, scope.signal);
    assert.equal(result.get(paths[0]), 100);
    assert.equal(result.get(paths[1]), 0);
  } finally {
    rmSync(join(cli, "lsof"));
  }
});
test("lookups and quota start Codex in the configured home of the architect", async () => {
  const own = join(root, "own");
  const seen = join(root, "seen");
  stub(
    "codex",
    `fs.appendFileSync(${JSON.stringify(seen)},process.env.CODEX_HOME+"\\n");
  console.log(JSON.stringify({id:"init",error:{code:401}}));`,
  );
  const cfg = {
    ...scope.cfg,
    architect: { adapter: "codex", homes: { codex: own } },
  };
  const { readCodex } =
    await import("../src/modules/architects/codex/quota.ts");
  assert.equal((await readCodex(cfg)).setupRequired, true);
  await assert.rejects(codex.find({ ...scope, cfg }));
  assert.equal(readFileSync(seen, "utf8"), (own + "\n").repeat(2));
});
test("Codex discovery is exact, metadata-only and verifies turns of the selected thread", async () => {
  const id = crypto.randomUUID();
  const dir = join(store, "sessions");
  mkdirSync(dir);
  const path = join(dir, "rollout-" + id + ".jsonl");
  writeFileSync(path, "history");
  const thread = {
    id,
    path,
    cwd,
    source: "cli",
    status: { type: "notLoaded" },
    preview: "Sample",
  };
  const turns = [
    {
      status: "completed",
      items: [
        { type: "agentMessage", phase: "commentary", text: "intermediate" },
        { type: "userMessage", content: [{ type: "text", text: "Goal" }] },
        { type: "reasoning", text: "hidden" },
        { type: "agentMessage", text: "Answer" },
      ],
    },
  ];
  const log = join(root, "calls");
  function client(
    data: unknown,
    history: unknown,
    init = true,
    deletion: unknown = {},
  ) {
    stub(
      "codex",
      `if(process.env.CODEX_HOME)process.exit(4);
  require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
   const {id,method,params}=JSON.parse(line);
   if(!id)return;
   if(method!=="initialize") fs.appendFileSync(${JSON.stringify(log)},line+"\\n");
   const result=method==="initialize"?${init ? "{}" : "null"}:method==="thread/list"?
   ${JSON.stringify(data)}:method==="thread/delete"?${JSON.stringify(deletion)}:${JSON.stringify(history)};
   console.log(JSON.stringify({method:"notice"}));
   console.log(JSON.stringify({id:"unrelated"}));
   console.log(JSON.stringify({id,result}));
  })`,
    );
  }
  const other = crypto.randomUUID();
  client(
    {
      data: [
        thread,
        ...[
          { cwd: cwd + "/nested" },
          { ephemeral: true },
          { parentThreadId: other },
          { attachedToThreadId: other },
          { source: "subAgent" },
          { status: { type: "systemError" } },
          { id: "bad" },
          { path: null },
          { path: path + ".invalid" },
          { id: other, path: join(dir, "none-" + other + ".jsonl") },
        ].map((o) => ({ ...thread, ...o })),
      ],
    },
    { data: turns },
  );
  assert.equal(codex.profile().length, 64);
  assert.deepEqual(await codex.find(scope, "invalid"), []);
  const list = await codex.find(scope);
  assert.equal(list.length, 1);
  assert.equal(list[0].messages, undefined);
  assert.equal(list[0].title, "Sample");
  const [full] = await codex.find(scope, id);
  assert.deepEqual(full.messages, [
    { role: "user", text: "Goal" },
    { role: "assistant", text: "Answer" },
  ]);
  const requests = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
  assert.deepEqual(
    requests.map((r) => r.method),
    ["thread/list", "thread/list", "thread/turns/list"],
  );
  assert.equal(requests[0].params.cwd, cwd);
  assert.equal(requests[0].params.useStateDbOnly, true);
  assert.equal(requests[0].params.currentAccountOnly, true);
  assert.deepEqual(requests[1].params.includedThreadIds, [id]);
  assert.equal(requests[2].params.threadId, id);
  // A separate App Server can see an unfinished external turn as
  // interrupted and its thread as notLoaded. The other process still writes.
  const record = JSON.stringify(path);
  stub(
    "lsof",
    'if(JSON.stringify(process.argv.slice(process.argv.indexOf("--")+1))!==JSON.stringify([' +
      record +
      ']))process.exit(2);console.log("p123\\nf4\\nau\\nn"+' +
      record +
      ");process.exitCode=1",
  );
  const [held] = await codex.find(scope);
  assert.equal(held.activity?.status, "open");
  assert.equal(held.messages, undefined);
  await assert.rejects(codex.find(scope, id), /open/);
  await assert.rejects(codex.removal!.remove(scope, id, held.revision), /open/);
  stub(
    "lsof",
    'console.log("p123\\nf4\\nar\\nn"+' +
      record +
      '+"\\nf5\\naw\\nn/another/file")',
  );
  assert.equal((await codex.find(scope))[0].activity, undefined);
  rmSync(join(cli, "lsof"));
  const running = { ...thread, status: { type: "active" } };
  client({ data: [running] }, { data: turns });
  const [occupied] = await codex.find(scope);
  assert.equal(occupied.activity?.status, "busy");
  assert.equal(occupied.messages, undefined);
  await assert.rejects(codex.find(scope, id), /busy/);
  await assert.rejects(
    codex.removal!.remove(scope, id, occupied.revision),
    /busy/,
  );
  assert.equal(
    readFileSync(log, "utf8").match(/thread\/turns\/list/g)?.length,
    1,
  );
  client({ data: [{ ...thread, status: { type: "idle" } }] }, { data: turns });
  assert.equal((await codex.find(scope))[0].activity, undefined);
  await assert.rejects(codex.removal!.remove(scope, id, "old"), /changed/);
  await codex.removal!.remove(scope, id, full.revision);
  const writes = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((e) => e.method === "thread/delete");
  assert.deepEqual(
    writes.map((e) => e.params),
    [{ threadId: id }],
  );
  client({ data: [thread] }, { data: turns }, true, "unexpected");
  await assert.rejects(
    codex.removal!.remove(scope, id, full.revision),
    /Unconfirmed/,
  );
  client({ data: [thread] }, { data: [{ status: "inProgress" }] });
  await assert.rejects(codex.removal!.remove(scope, id, full.revision), /busy/);
  await assert.rejects(codex.find(scope, id), /busy/);
  client({ data: [thread] }, { data: [] });
  assert.deepEqual(await codex.find(scope, id), []);
  client({}, {});
  await assert.rejects(codex.find(scope), /list/);
  client({}, {}, false);
  await assert.rejects(codex.find(scope), /failed/);
  await assert.rejects(
    codex.find({ ...scope, signal: AbortSignal.abort() }),
    /failed/,
  );
  assert.deepEqual(
    codexVisible([
      { status: "completed", items: [{ type: "agentMessage", text: " " }] },
      null,
    ]),
    [],
  );
  assert.equal(codexVisible([]), undefined);
  assert.equal(codexVisible(undefined), undefined);
});
test("a session that a lookup leaves out is not taken for a deleted one", async () => {
  const work = join(root, "unread");
  const dir = join(profile, "projects", work.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(dir);
  stub("claude", 'console.log("[]")');
  const [empty, linked, missing] = Array.from({ length: 3 }, () =>
    crypto.randomUUID(),
  );
  writeFileSync(join(dir, empty + ".jsonl"), "");
  symlinkSync(join(root, "nowhere"), join(dir, linked + ".jsonl"));
  const archive = join(store, "archived_sessions");
  const day = join(store, "sessions", "2026", "01", "02");
  mkdirSync(archive);
  mkdirSync(day, { recursive: true });
  const [archived, dated] = [crypto.randomUUID(), crypto.randomUUID()];
  writeFileSync(join(archive, `rollout-${archived}.jsonl`), "");
  writeFileSync(join(day, `rollout-2026-01-02-${dated}.jsonl`), "");
  for (const id of [empty, linked, missing])
    assert.deepEqual(await claude.find({ ...scope, cwd: work }, id), []);
  const session = ["session", "session"];
  const none = [undefined, undefined];
  const inClaude = (id: string) => claude.removal!.remains(work, id);
  const inCodex = (id: string) => codex.removal!.remains(work, id);
  assert.deepEqual([empty, linked].map(inClaude), session);
  assert.deepEqual([missing, "../" + empty].map(inClaude), none);
  // The client can resume it from here, and long paths have another name.
  assert.equal(claude.removal!.remains(work + "-other", empty), "session");
  assert.deepEqual([archived, dated].map(inCodex), session);
  assert.deepEqual([missing, "rollout"].map(inCodex), none);
  rmSync(archive, { recursive: true });
  assert.equal(inCodex(archived), undefined);
});
// Every documented place with the data of one session, and what only looks
// like it. See the application data of the client's documentation.
function claudeData(work: string) {
  const dir = join(profile, "projects", work.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(dir, { recursive: true });
  const id = crypto.randomUUID();
  const put = (path: string, text: string = id) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
    return path;
  };
  const transcript = put(
    join(dir, id + ".jsonl"),
    message(id, "user", "Goal", { cwd: work }),
  );
  const beside = [
    `${id}/subagents/agent-1.jsonl`,
    `${id}/subagents/workflows/run/agent-2.jsonl`,
    `${id}/tool-results/large.txt`,
    `${id}/mcp-tasks/one.json`,
    `${id}.orphaned-20260101-ab.jsonl`,
    `${id}.jsonl.superseded-20260101`,
  ].map((name) => put(join(dir, name)));
  const elsewhere = [
    `dev-mods/${id}/clock/mod.js`,
    `file-history/${id}/ab@v1`,
    `image-cache/${id}/1.png`,
    `session-env/${id}/hook.sh`,
    `tasks/${id}/1.json`,
    `uploads/${id}/photo.png`,
    `debug/${id}.txt`,
  ].map((name) => put(join(profile, name)));
  return { id, dir, put, transcript, rest: [...beside, ...elsewhere] };
}
function tree(path: string): string[] {
  return readdirSync(path, { withFileTypes: true })
    .flatMap((entry) => {
      const child = join(path, entry.name);
      return entry.isDirectory() ? [child + "/", ...tree(child)] : [child];
    })
    .sort();
}

test("Claude removes everything that belongs to one session and nothing else", async () => {
  const work = join(root, "whole");
  stub("claude", 'console.log("[]")');
  const shared = claudeData(work);
  const { id, dir, put } = shared;
  // Shared files, other projects and names that only begin with the ID.
  put(join(profile, "history.jsonl"), id);
  put(join(profile, "plans", id + ".md"));
  put(join(profile, "debug", id + ".txt.old"));
  put(join(profile, "tasks", id + "-shared", "1.json"));
  put(join(dir, id + ".orphaned-1.txt"));
  put(join(dir, id + "-notes.jsonl"));
  put(join(dir, "memory", "MEMORY.md"));
  claudeData(work);
  const before = tree(profile);
  const current = { ...scope, cwd: work };
  const [item] = await claude.find(current, id);
  const { removal } = claude;
  await assert.rejects(removal!.remove(current, id), /changed or busy/);
  assert.deepEqual(tree(profile), before);
  await removal!.remove(current, id, item.revision);
  const gone = [shared.transcript, ...shared.rest];
  const after = tree(profile);
  assert(gone.every((path) => !after.includes(path)));
  const own = (path: string) =>
    path.split("/").includes(id) || gone.includes(path);
  assert.deepEqual(
    after,
    before.filter((path) => !own(path)),
  );
  assert.equal(removal!.remains(work, id), undefined);
});

test("Claude removes what is left of a session without a transcript", async () => {
  const work = join(root, "aged");
  stub("claude", 'console.log("[]")');
  const current = { ...scope, cwd: work };
  const c = claudeData(work);
  rmSync(c.transcript);
  // Each place alone is noticed.
  const places = new Set(
    c.rest.map((path) => path.replace(new RegExp(`(/${c.id})/.*`), "$1")),
  );
  assert.equal(places.size, 10);
  const last = [...places].at(-1);
  for (const path of places) {
    assert.equal(claude.removal!.remains(work, c.id), "data", path);
    if (path !== last) rmSync(path, { recursive: true });
  }
  assert.deepEqual(await claude.find(current, c.id), []);
  await assert.rejects(
    claude.removal!.remove(current, c.id, "revision"),
    /changed or busy/,
  );
  // Without a project directory a lookup does not ask for open clients.
  rmSync(c.dir, { recursive: true });
  stub("claude", `console.log('[{"sessionId":"${c.id}"}]')`);
  await assert.rejects(
    claude.removal!.remove(current, c.id),
    /changed or busy/,
  );
  assert.equal(claude.removal!.remains(work, c.id), "data");
  stub("claude", 'console.log("[]")');
  await claude.removal!.remove(current, c.id);
  assert.equal(claude.removal!.remains(work, c.id), undefined);
  await assert.rejects(claude.removal!.remove(current, c.id), /busy/);
  await assert.rejects(claude.removal!.remove(current, "../x"), /busy/);
});

test("Claude refuses linked session data before the first change", async (t) => {
  const work = join(root, "linked-data");
  stub("claude", 'console.log("[]")');
  const current = { ...scope, cwd: work };
  const c = claudeData(work);
  const foreign = c.put(join(root, "foreign", "file"), "keep");
  const inside = join(profile, "file-history", c.id, "link");
  const cases: Record<string, [string, () => void]> = {
    "a link inside": [inside, () => symlinkSync(foreign, inside)],
    "a hard link inside": [inside, () => linkSync(foreign, inside)],
    "a linked directory": [
      join(profile, "uploads", c.id),
      () => symlinkSync(join(root, "foreign"), join(profile, "uploads", c.id)),
    ],
    "a linked folder": [
      join(profile, "tasks"),
      () => {
        mkdirSync(join(root, "moved", c.id), { recursive: true });
        symlinkSync(join(root, "moved"), join(profile, "tasks"));
      },
    ],
  };
  for (const [name, [path, plant]] of Object.entries(cases)) {
    const aside = join(root, "aside");
    if (existsSync(path)) renameSync(path, aside);
    plant();
    const before = tree(root);
    const [item] = await claude.find(current, c.id);
    await assert.rejects(
      claude.removal!.remove(current, c.id, item.revision),
      /Unsafe/,
      name,
    );
    assert.deepEqual(tree(root), before, name);
    fs.unlinkSync(path);
    if (existsSync(aside)) renameSync(aside, path);
  }
  // A file that the client adds during the deletion keeps its directory.
  const late = join(c.dir, c.id, "tool-results", "late.txt");
  const unlink = fs.unlinkSync;
  const spy = t.mock.method(fs, "unlinkSync", (path: string) => {
    unlink(path);
    if (path === c.transcript) writeFileSync(late, "late");
  });
  syncBuiltinESMExports();
  try {
    const [item] = await claude.find(current, c.id);
    await assert.rejects(claude.removal!.remove(current, c.id, item.revision), {
      code: "ENOTEMPTY",
    });
  } finally {
    spy.mock.restore();
    syncBuiltinESMExports();
  }
  assert(existsSync(late));
  assert(!existsSync(c.transcript));
  assert.equal(claude.removal!.remains(work, c.id), "data");
  assert.equal(readFileSync(foreign, "utf8"), "keep");
});
test("Claude rejects a path changing between enumeration, open and the final read", async (t) => {
  const work = join(root, "race-project");
  const dir = join(profile, "projects", work.replace(/[^a-zA-Z0-9]/g, "-"));
  symlinkSync(dir, dir);
  await assert.rejects(claude.find({ ...scope, cwd: work }), { code: "ELOOP" });
  rmSync(dir);
  mkdirSync(dir);
  stub("claude", 'console.log("[]")');
  const id = crypto.randomUUID();
  const path = join(dir, id + ".jsonl");
  const raw = message(id, "user", "Original", { cwd: work });
  writeFileSync(path, raw);
  const { open } = await import("node:fs/promises");
  const handle = await open(path);
  const proto = Object.getPrototypeOf(handle);
  await handle.close();
  for (const method of ["stat", "read"]) {
    writeFileSync(path, raw);
    const original = proto[method];
    const spy = t.mock.method(
      proto,
      method,
      function (this: unknown, ...args: unknown[]) {
        writeFileSync(path, raw + "\n" + raw);
        return Reflect.apply(original, this, args);
      },
    );
    try {
      assert.deepEqual(await claude.find({ ...scope, cwd: work }, id), []);
      assert(spy.mock.callCount() > 0);
    } finally {
      spy.mock.restore();
    }
  }
  const secret = process.env.PRIVATE_MODEL_TOKEN;
  delete process.env.PRIVATE_MODEL_TOKEN;
  try {
    assert.equal(
      (
        await claude.find({
          ...scope,
          cwd: work,
          cfg: { ...scope.cfg, models: undefined },
        })
      ).length,
      1,
    );
  } finally {
    process.env.PRIVATE_MODEL_TOKEN = secret;
  }
});

test("the final transcript identity check catches replacement after inspection", async (t) => {
  const work = join(root, "delete-race");
  const dir = join(profile, "projects", work.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(dir);
  const id = crypto.randomUUID();
  const path = join(dir, id + ".jsonl");
  writeFileSync(path, message(id, "user", "Sample", { cwd: work }));
  stub("claude", 'console.log("[]")');
  const [before] = await claude.find({ ...scope, cwd: work }, id);
  t.mock.method(claude, "find", async () => {
    writeFileSync(path, "Replaced");
    return [before];
  });
  await assert.rejects(
    claude.removal!.remove({ ...scope, cwd: work }, id, before.revision),
    /transcript changed/,
  );
  assert.equal(readFileSync(path, "utf8"), "Replaced");
});
test("only regular files owned by the current user inside a canonical store qualify", () => {
  const path = join(root, "outside");
  writeFileSync(path, "Test");
  assert.equal(identity(cwd, path), undefined);
  assert.equal(identity(cwd, cwd), undefined);
  assert.equal(identity("store", "store/file"), undefined);
  const alias = join(cwd, "alias");
  linkSync(path, alias);
  assert.equal(identity(cwd, alias), undefined);
  assert.equal(content(null), "");
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CODEX_HOME;
  assert.equal(claude.profile().length, 64);
  assert.equal(codex.profile().length, 64);
});
