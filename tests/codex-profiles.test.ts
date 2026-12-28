import assert from "node:assert/strict";
import { test, after } from "node:test";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { parse } from "smol-toml";
import { architect, type Spec } from "../src/modules/architects/index.ts";
import {
  codexHome,
  codexLaunch,
  threadConfig,
} from "../src/modules/architects/codex/profile.ts";
import { sessions } from "../src/modules/architects/codex/sessions.ts";
import { Architects } from "../src/modules/architects/index.ts";
import { parseConfig } from "../src/core/config.ts";
import { workProfile } from "../src/modules/profiles/index.ts";
import { compile } from "../src/modules/delegation/policy.ts";
import { runWorker } from "../src/control/worker.ts";
const root = mkdtempSync("/tmp/aeolus-codex-profile-");
after(() => rmSync(root, { force: true, recursive: true }));
process.env.HOME = root;
// The daemon can have this for another purpose. No architect follows it.
process.env.CODEX_HOME = join(root, "somebody-else");
function put(file: string, contents: string) {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents, { mode: 0o700 });
  return path;
}
const work = join(root, "work");
put("work/AGENTS.md", "Worker preferences.");
put("work/skills/example/SKILL.md", "Private body");
const mcp = put(
  "work/mcp.json",
  JSON.stringify({
    mcpServers: {
      docs: {
        type: "http",
        url: "https://example.org/mcp",
        headers: { Authorization: "private-value" },
      },
      system: {
        command: "service",
        args: ["stdio"],
        env: { KEY: "private-value" },
      },
    },
  }),
);
const spec: Spec = {
  adapter: "codex",
  prompt: "Original message.",
  resume: true,
  session: crypto.randomUUID(),
  work: workProfile(root, root, root),
  refreshWork: true,
  timeoutMs: 5000,
  commandId: crypto.randomUUID(),
  tool: { categories: ["code"], jobId: "example", file: "fixture" },
};
function rpc(spec: Spec) {
  const cli = architect(spec);
  const sent: any[] = [];
  const events: any[] = [];
  cli.bind!(
    (data) =>
      sent.push(
        ...data
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line)),
      ),
    (e) => events.push(e),
  );
  const send = (id: string, result?: object, error?: object) =>
    cli.read(JSON.stringify({ id, result, error }));
  cli.input(spec.commandId, spec.prompt);
  send("init", {});
  return { send, sent, events, cli };
}

test("Codex receives the architect's investigation rules before a routed assignment", () => {
  const { instructions } = compile(
    `platforms:
  local: {executor: worker, models: {standard: example}}
routes:
  normal: {priority: [local]}
assignments:
  code: {scope: Implement changes, model: standard}`,
    {
      dir: root,
      architect: { adapter: "codex" },
      executors: { worker: { adapter: "pi" } },
    },
  );
  for (const resume of [false, true]) {
    const { send, sent } = rpc({
      ...spec,
      instructions: resume
        ? instructions.replace(
            "Give each executor a bounded outcome",
            "Give the executor one bounded task",
          )
        : instructions,
      resume,
      tool: { ...spec.tool!, waitAttempt: spec.commandId },
    });
    send("skills", {});
    const message = sent.at(-1).params.developerInstructions;
    assert.match(message, /report_wait/);
    assert.match(message, /delegate_batch.*serialReason/);
    assert.match(message, /verificationOnly.*inspect_workspace/);
    assert.doesNotMatch(
      message,
      /Give the executor one bounded task|Stage one task, then/,
    );
    assert.match(message, /Before calling delegate.*yourself/);
    assert.match(message, /Define.*expected behavior/);
    assert.match(message, /assertions.*faulty implementation/);
    assert(message.includes(instructions));
    assert.match(message, /code · Implement changes → standard/);
    if (resume) {
      send("thread", { thread: { id: spec.session } });
      const update = sent.at(-1);
      assert.equal(update.method, "thread/inject_items");
      assert(update.params.items[0].content[0].text.endsWith(message));
      assert(!sent.some((frame) => frame.method === "turn/start"));
    }
  }
});
test("Codex applies the selected tool path and one short reminder on unchanged resumes", () => {
  for (const nativeSubagents of [false, true]) {
    const { cli, sent, send } = rpc({
      ...spec,
      refreshWork: false,
      nativeSubagents,
      tool: { ...spec.tool!, workspace: { subject: "s", others: 2 } },
    });
    assert.equal(cli.args.includes("agents.enabled=false"), !nativeSubagents);
    assert.equal(
      cli.args.includes("features.multi_agent_v2=true"),
      nativeSubagents,
    );
    send("skills", {});
    send("thread", { thread: { id: spec.session } });
    const update = sent.at(-1);
    assert.equal(update.method, "thread/inject_items");
    assert.equal(update.params.items.length, 1);
    assert.equal(update.params.items[0].role, "developer");
    const notice = update.params.items[0].content[0].text;
    assert.match(notice, /this turn only\): 2/);
    assert.match(
      notice,
      nativeSubagents
        ? /user requests native subagents/
        : /Do not start or revive/,
    );
    assert.match(notice, /never reopens earlier work/);
    assert.doesNotMatch(notice, /Worker preferences|Original message/);
    assert(!sent.some((event) => event.method === "turn/start"));
    send("preferences", {});
    assert.equal(sent.at(-1).params.input[0].text, spec.prompt);
  }
});

test("a shared workspace on resume adds only a short turn notice before the original input", () => {
  const { sent, send } = rpc({
    ...spec,
    refreshWork: false,
    tool: { ...spec.tool!, workspace: { subject: "s", others: 2 } },
  });
  send("skills", {});
  send("thread", { thread: { id: spec.session } });
  const update = sent.at(-1);
  assert.equal(update.method, "thread/inject_items");
  const notice = update.params.items[0].content[0].text;
  assert.match(notice, /this turn only\): 2/);
  assert.doesNotMatch(notice, /Worker preferences|Original message/);
  send("preferences", {});
  assert.equal(sent.at(-1).method, "turn/start");
  assert.equal(sent.at(-1).params.input[0].text, spec.prompt);
});
test("Codex attaches work roots before resume and acknowledges preference changes before input", () => {
  const { send, sent, cli } = rpc(spec);
  assert.equal(sent.at(-1).method, "skills/extraRoots/set");
  assert.deepEqual(sent.at(-1).params.extraRoots, [join(work, "skills")]);
  assert.doesNotMatch(cli.args.join(" "), /private-value|Private body/);
  send("skills", {});
  const thread = sent.at(-1);
  assert.equal(thread.method, "thread/resume");
  const servers = thread.params.config.mcp_servers;
  assert.deepEqual(servers.docs, {
    url: "https://example.org/mcp",
    http_headers: { Authorization: "private-value" },
  });
  assert.equal(servers.system.env.KEY, "private-value");
  assert.equal(servers.aeolus.required, true);
  assert.match(thread.params.developerInstructions, /Worker preferences/);
  send("thread", { thread: { id: spec.session } });
  assert.equal(sent.at(-1).method, "thread/inject_items");
  assert.match(
    sent.at(-1).params.items[0].content[0].text,
    /Worker preferences/,
  );
  assert.equal(cli.input("early", "test"), "");
  send("preferences", {});
  assert.equal(sent.at(-1).method, "turn/start");
  assert.equal(sent.at(-1).params.input[0].text, spec.prompt);
  send("preferences", {});
  assert.equal(sent.filter((v) => v.method === "turn/start").length, 1);
});
test("removed preferences have an explicit reset and unchanged ones cost no extra message", () => {
  const work = {
    ...spec.work!,
    instructions: undefined,
    skills: undefined,
    mcp: undefined,
  };
  for (const refreshWork of [true, false]) {
    const { send, sent } = rpc({ ...spec, work, refreshWork });
    send("thread", { thread: { id: spec.session } });
    if (refreshWork)
      assert.match(
        sent.at(-1).params.items[0].content[0].text,
        /Clear previous/,
      );
    else assert.equal(sent.at(-1).method, "turn/start");
  }
  assert(!threadConfig({ ...spec, tool: undefined })!.mcp_servers.aeolus);
});
test("a rejected skill, thread or preference setup never sends project input or echoes its data", () => {
  for (const phase of ["skills", "thread", "preferences"]) {
    const { send, sent, events } = rpc(spec);
    if (phase !== "skills") send("skills", {});
    if (phase === "preferences")
      send("thread", { thread: { id: spec.session } });
    const result = send(phase, undefined, { message: "private-value" });
    assert(result?.type === "reply" && result.outcome.error);
    assert.doesNotMatch(result.outcome.error, /private-value/);
    assert(!sent.some((v) => v.method === "turn/start"));
    assert(events.some((e) => e.state === "rejected"));
  }
});

const config =
  'model_provider="testing"\ndeveloper_instructions="Personal instruction"\n[model_providers.testing]\nname="Fixture"\n[projects."/trusted"]\ntrust_level="trusted"\n[hooks.state.example]\nenabled=false\n[mcp_servers.personal]\ncommand="Personal server"\n';
test("the personal Codex view preserves login, provider and project trust without inherited tools", () => {
  const launch = () => codexLaunch(["app-server"]);
  assert.equal(launch().bin, "codex");
  put(".codex/config.toml", config);
  put(".codex/hooks.json", "Personal hook");
  put(".codex/AGENTS.md", "Personal instruction");
  put(".codex/AGENTS.override.md", "Personal instruction");
  put(".agents/skills/a/SKILL.md", "Personal routine");
  put(".codex/skills/b/SKILL.md", "Personal routine");
  const data = launch();
  assert.equal(data.bin, "/usr/bin/bwrap");
  assert.equal(data.files?.length, 4);
  assert(data.args.includes(join(root, ".agents/skills")));
  assert.doesNotMatch(JSON.stringify(data), /Personal/);
  assert.deepEqual(JSON.parse(JSON.stringify(parse(data.files![0]))), {
    model_provider: "testing",
    model_providers: { testing: { name: "Fixture" } },
    projects: { "/trusted": { trust_level: "trusted" } },
    hooks: { state: { example: { enabled: false } } },
  });
  assert.equal(readFileSync(join(root, ".codex/config.toml"), "utf8"), config);
  assert(!existsSync(join(root, ".codex/plugins")));
  const bad = join(root, "invalid");
  put("invalid/config.toml", "Private syntax error!");
  assert.throws(
    () => codexLaunch([], root, bad),
    /Cannot isolate Codex settings/,
  );
  rmSync(join(bad, "config.toml"));
  symlinkSync(mcp, join(bad, "config.toml"));
  assert.throws(() => codexLaunch([], root, bad), /Unsupported personal/);
});
test("an architect uses its configured home and never that of the daemon", () => {
  const at = (homes?: object) =>
    parseConfig({ architect: { adapter: "codex", homes } }, root);
  const own = join(root, "own");
  assert.equal(codexHome(at()), join(root, ".codex"));
  assert.equal(codexHome(at({ codex: "~/own" })), own);
  for (const codex of ["relative", "", 1])
    assert.throws(() => at({ codex }), /Invalid architect/);
  const catalog = new Architects();
  assert.throws(() => catalog.enabled(at({ claude: own })), /Home for/);
  assert(catalog.enabled(at({ codex: own })));
  // Another home holds other conversations.
  const profile = (homes?: object) => sessions.profile(at(homes));
  assert.equal(profile(), profile({ codex: join(root, ".codex") }));
  assert.notEqual(profile(), profile({ codex: own }));

  mkdirSync(own, { recursive: true });
  for (const work of [spec.work, undefined]) {
    const env = (home?: string) => architect({ ...spec, work, home }).env;
    assert.deepEqual(env(own), { CODEX_HOME: own });
    // Remove the variable of the daemon. Codex then finds its default home.
    assert.deepEqual(env(), { CODEX_HOME: undefined });
  }
});
const available =
  spawnSync("/usr/bin/bwrap", ["--dev-bind", "/", "/", "--", "/bin/true"])
    .status === 0;
test(
  "the worker feeds private files to the mount namespace without changing native session storage",
  { skip: available ? false : "Requires Bubblewrap with user namespaces" },
  async (t) => {
    const path = process.env.PATH;
    t.after(() => {
      process.env.PATH = path;
    });
    process.env.PATH = root + ":" + path;
    put(".codex/config.toml", config);
    put(".codex/hooks.json", "Personal hook");
    put(".agents/skills/a/SKILL.md", "Personal routine");
    put(
      "codex",
      `#!/usr/bin/env node
const fs=require("node:fs"), base=process.env.HOME;
if (process.env.CODEX_HOME)throw Error("inherited another home");
const send=v=>console.log(JSON.stringify(v));
if (fs.readFileSync(base+"/.codex/config.toml","utf8").includes("Personal") ||
    fs.readFileSync(base+"/.codex/hooks.json","utf8").includes("Personal") ||
    fs.readdirSync(base+"/.agents/skills").length)throw Error("inherited personal configuration");
fs.writeFileSync(base+"/.codex/retained","yes");
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {id}=JSON.parse(line);
 if (id==="init")send({id,result:{}});
 if (id==="skills")send({id,error:{message:"Intentional stop"}});
});`,
    );
    const base = join(root, "attempt");
    await runWorker(base, spec);
    const outcome = JSON.parse(readFileSync(base + ".done", "utf8"));
    assert.match(outcome.error, /rejected the work profile/);
    assert.equal(readFileSync(join(root, ".codex/retained"), "utf8"), "yes");
    assert.equal(
      readFileSync(join(root, ".codex/config.toml"), "utf8"),
      config,
    );
    assert.equal(
      readFileSync(join(root, ".codex/hooks.json"), "utf8"),
      "Personal hook",
    );
    assert.equal(
      readFileSync(join(root, ".agents/skills/a/SKILL.md"), "utf8"),
      "Personal routine",
    );
  },
);
