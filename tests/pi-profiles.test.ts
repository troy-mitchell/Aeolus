import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Run } from "../src/core/db.ts";
import { workProfile } from "../src/modules/profiles/index.ts";
import { executors } from "../src/modules/executors/index.ts";
import { pi } from "../src/modules/executors/pi/index.ts";
import instructions from "../src/modules/executors/pi/instructions.ts";
import { projectArgs } from "../src/modules/executors/pi/profile.ts";

function fixture(t: TestContext) {
  const home = mkdtempSync("/tmp/aeolus-pi-");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const agent = join(home, "executors/pi/example");
  const root = join(home, "checkout"),
    cwd = join(root, "src");
  const config = join(home, "config");
  const run = { executor: "example", executorSession: "fixture" } as Run;
  function put(path: string, contents = "") {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents, { mode: 0o700 });
    return path;
  }
  put(
    join(agent, "settings.json"),
    JSON.stringify({ defaultProvider: "private", defaultModel: "example" }),
  );
  put(join(root, "AGENTS.md"), "Repository instructions");
  put(join(cwd, "CLAUDE.md"), "Scoped notes");
  put(join(home, "AGENTS.md"), "Unrelated personal notes");
  put(join(home, ".agents/skills/user/SKILL.md"), "Personal skill");
  put(join(config, "console/AGENTS.md"), "Personal console");
  put(join(config, "work/AGENTS.md"), "Shared work");
  put(join(config, "work/skills/tool/SKILL.md"), "Shared skill body");
  const work = () => workProfile(config, cwd, root);
  function launch() {
    return pi.launch({ adapter: "pi" }, run, home, work());
  }
  return { home, agent, root, cwd, config, work, put, run, launch };
}

test("verification levels describe actual coverage on first launch, resume and the check tool", async (t) => {
  const { evidenceSchema } =
    await import("../src/modules/executors/pi/evidence.ts");
  const field = evidenceSchema.properties.level;
  assert.deepEqual(field.enum, [
    "documentation",
    "focused",
    "integration",
    "risk",
    "full",
  ]);
  const { run, launch } = fixture(t);
  for (const resume of [false, true]) {
    run.executorResume = resume;
    const instructions = launch().args.join(" ");
    const spec = field.description;
    assert.equal(typeof spec, "string");
    assert(instructions.includes(spec));
    assert.match(
      spec,
      /documentation.*links.*focused.*module.*integration.*consumers.*risk.*fault.*full.*regression/,
    );
  }
});

test("Pi gets the executor's testing duties on assignment and revision without architect instructions", (t) => {
  const { run, launch } = fixture(t);
  for (const resume of [false, true]) {
    run.executorResume = resume;
    const { args } = launch();
    const prompts = args.filter(
      (_, i) => args[i - 1] === "--append-system-prompt",
    );
    const checks = prompts.filter((p) => p.includes("For verification only"));
    assert.equal(checks.length, 1);
    const guidance = checks[0];
    assert.match(guidance, /aeolus_check.*independent work.*never detach/i);
    assert.match(guidance, /compareOnly.*original counts.*explicitly required/);
    assert.match(guidance, /Batch independent read-only/);
    assert.match(
      guidance,
      /Before building or retrying.*output filesystem.*automatic backups.*concurrent/,
    );
    assert.match(guidance, /incomplete results.*recheck space before retrying/);
    assert.match(
      prompts.join(" "),
      /aeolus_instructions.*native read.*Bash.*compaction/,
    );
    assert.match(guidance, /implement and run.*tests/i);
    assert.match(guidance, /verification only.*no source or test edits/);
    assert.match(guidance, /fail before.*pass after.*safe/i);
    assert.match(guidance, /never weaken.*skip/i);
    assert.match(guidance, /commands.*failures.*skips.*gaps/i);
    assert.match(
      guidance,
      /focused checks.*project requirements.*full regression/,
    );
    assert.match(guidance, /revision.*configuration.*test counts/);
    assert.match(guidance, /Stop at the agreed deliverable.*architect review/);
    assert.match(guidance, /Limit fault injection.*Confirm restoration/);
    assert.match(
      guidance,
      /restored contents.*timestamps.*rebuild.*affected targets.*verify.*recompiled/i,
    );
    assert.match(guidance, /Zero selected tests/);
    assert.match(
      guidance,
      /incremental builds.*foreground commands.*exit status/,
    );
    assert.match(
      guidance,
      /completion event.*inspect the remote supervisor.*fixed sleeps/,
    );
    assert.match(guidance, /host and command separately.*marker polling/);
    assert.match(guidance, /AEOLUS_SCRATCH.*disposable local files/);
    assert.match(guidance, /timing required by tests.*surviving work/);
    assert.doesNotMatch(
      prompts.join(" "),
      /Before calling delegate|Delegation rules/,
    );
  }
});

test("Pi reads the selected project chain and work directory without ambient discovery", (t) => {
  const { home, root, cwd, config, put, run, launch, work } = fixture(t);
  put(join(cwd, "AGENTS.override.md"), "Override");
  put(join(cwd, "AGENTS.md"), "Default");
  symlinkSync("AGENTS.md", join(root, "CLAUDE.md"));
  const source = put(join(cwd, ".pi/extensions/one.ts"));
  put(join(cwd, ".pi/extensions/one.d.ts"));
  put(join(cwd, ".pi/extensions/.hidden.js"));
  put(join(cwd, ".pi/extensions/empty/unused.txt"));
  put(
    join(root, ".pi/extensions/package/package.json"),
    '{"pi":{"extensions":["./main.ts"]}}',
  );
  put(join(root, ".pi/extensions/indexed/index.js"));
  put(join(root, ".pi/skills/one/SKILL.md"));
  put(join(cwd, ".agents/skills/two/SKILL.md"));
  const result = launch();
  assert.equal(result.command, "pi");
  assert(pi.workProfile);
  const args = result.args;
  assert(args.includes("private/example"));
  assert(
    args.includes("--no-skills") &&
      args.includes("--no-extensions") &&
      args.includes("--no-context-files"),
  );
  assert(args.includes("--no-mcp") && args.includes("--no-approve"));
  assert(args.includes(source));
  assert(args.includes(join(root, ".pi/extensions/package")));
  assert(args.includes(join(root, ".pi/extensions/indexed")));
  assert.equal(args.filter((v) => v === join(root, "AGENTS.md")).length, 1);
  assert(!args.includes(join(root, "CLAUDE.md")));
  assert(args.includes(join(cwd, "AGENTS.override.md")));
  assert(!args.includes(join(cwd, "AGENTS.md")));
  assert(args.includes(join(cwd, "CLAUDE.md")));
  assert(!args.includes(join(home, "AGENTS.md")));
  assert(!args.includes(join(home, ".agents/skills")));
  const skills = args.filter((_, index) => args[index - 1] === "--skill");
  assert.deepEqual(skills, [
    join(cwd, ".agents/skills"),
    join(root, ".pi/skills"),
    join(config, "work/skills"),
  ]);
  assert(args.includes(join(config, "work/AGENTS.md")));
  assert.doesNotMatch(
    args.join(" "),
    /console|Personal|Shared work|Shared skill body|one.d.ts|\.hidden.js|empty|delegate/,
  );
  assert.throws(
    () => projectArgs({ ...work(), root: join(home, "other") }),
    /Invalid Pi project root/,
  );
  run.executorResume = true;
  const resume = launch();
  assert(resume.args.includes("--session"));
  assert(resume.args.includes("fixture"));
  const command = { command: "/bin/true", args: [] };
  const exec = executors.get(command);
  assert(!exec.workProfile);
  assert.deepEqual(exec.launch(command, run, home, work()), command);
});

test("Pi requires successful reads of applicable nested instructions before edits", async (t) => {
  const { root, cwd, put } = fixture(t);
  const handlers = new Map<
    string,
    Parameters<Parameters<typeof instructions>[0]["on"]>[1]
  >();
  let discover!: Parameters<
    Parameters<typeof instructions>[0]["registerTool"]
  >[0];
  instructions({
    registerTool(tool) {
      discover = tool;
    },
    registerFlag(name) {
      assert.equal(name, "aeolus-root");
    },
    getFlag() {
      return root;
    },
    on(name, callback) {
      handlers.set(name, callback);
    },
  });
  function event(
    phase: string,
    toolName: string,
    path?: string,
    isError = false,
  ) {
    return handlers.get(phase)!(
      { toolName, input: { path }, isError },
      { cwd },
    ) as { block: true; reason: string } | undefined;
  }
  const target = "lib/sub/new.ts";
  const write = () => event("tool_call", "write", target);
  assert.equal(write(), undefined);
  put(join(cwd, "lib/AGENTS.md"), "Module");
  put(join(cwd, "lib/sub/CLAUDE.md"), "Details");
  put(join(cwd, "unrelated/AGENTS.md"), "Separate");
  assert.equal(discover.name, "aeolus_instructions");
  const check = async () =>
    JSON.parse(
      (
        await discover.execute(
          "id",
          { paths: [target, "lib/new/a.ts", target] },
          undefined,
          undefined,
          { cwd },
        )
      ).content[0].text,
    );
  assert.deepEqual(await check(), [
    join(cwd, "lib/AGENTS.md"),
    join(cwd, "lib/sub/CLAUDE.md"),
  ]);
  event("tool_result", "bash", "lib/AGENTS.md");
  assert.match(write()!.reason, /native read.*Bash/);
  assert(write()!.block);
  assert.match(write()!.reason, /lib\/AGENTS.md/);
  assert.doesNotMatch(write()!.reason, /unrelated/);
  event("tool_result", "read", "lib/AGENTS.md", true);
  assert.match(write()!.reason, /lib\/AGENTS.md/);
  event("tool_result", "read", "lib/AGENTS.md");
  assert.doesNotMatch(write()!.reason, /lib\/AGENTS.md/);
  event("tool_result", "read", join(cwd, "lib/sub/CLAUDE.md"));
  assert.equal(write(), undefined);
  assert.deepEqual(await check(), []);
  put(join(cwd, "lib/AGENTS.md"), "New version");
  assert.match(event("tool_call", "edit", target)!.reason, /lib\/AGENTS.md/);
  put(join(cwd, "lib/AGENTS.override.md"), "Override");
  assert.match(write()!.reason, /lib\/AGENTS.override.md/);
  assert.doesNotMatch(write()!.reason, /lib\/AGENTS.md/);
  event("tool_result", "read", "lib/AGENTS.override.md");
  assert.equal(write(), undefined);
  event("session_compact", "compact");
  assert.match(write()!.reason, /sub\/CLAUDE.md/);
  assert.deepEqual(await check(), [
    join(cwd, "lib/AGENTS.override.md"),
    join(cwd, "lib/sub/CLAUDE.md"),
  ]);
  assert.equal(event("tool_call", "bash", target), undefined);
  assert.equal(event("tool_call", "write"), undefined);
  assert.equal(event("tool_result", "edit", target), undefined);
});

const namespaces =
  spawnSync("/usr/bin/bwrap", [
    "--dev-bind",
    "/",
    "/",
    "--overlay-src",
    "/etc",
    "--tmp-overlay",
    "/etc",
    "--",
    "/bin/true",
  ]).status === 0;
test(
  "the Pi MCP view restores private configuration and keeps the revision session writable",
  { skip: namespaces ? false : "Bubblewrap with temporary overlays required" },
  (t) => {
    const { home, cwd, agent, config, put, launch } = fixture(t);
    const mcp = JSON.stringify({
      mcpServers: {
        manuals: { command: "example", env: { KEY: "private-value" } },
      },
    });
    put(join(config, "work/mcp.json"), mcp);
    put(join(agent, "auth.json"), "fixture");
    put(
      join(home, "pi"),
      `#!/usr/bin/env node
const fs=require("node:fs");
const dir=process.argv[process.argv.indexOf("--agent-dir")+1];
fs.writeFileSync(dir+"/sessions/result",fs.readFileSync(dir+"/mcp.json"));
if(!fs.readFileSync(dir+"/auth.json","utf8").includes("fixture"))process.exit(1);
`,
    );
    const path = join(agent, "mcp.json");
    for (const original of [undefined, "Old local servers"]) {
      if (original) put(path, original);
      const cmd = launch();
      assert.equal(cmd.command, "/usr/bin/bwrap");
      assert(
        cmd.args.includes("builtin:mcp") && !cmd.args.includes("--no-mcp"),
      );
      assert.doesNotMatch(cmd.args.join(" "), /private-value|aeolus__delegate/);
      const result = spawnSync(cmd.command, cmd.args, {
        cwd,
        encoding: "utf8",
        env: { PATH: home + ":" + process.env.PATH, HOME: home },
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(join(agent, "sessions/result"), "utf8"), mcp);
      assert.equal(
        existsSync(path) ? readFileSync(path, "utf8") : undefined,
        original,
      );
      assert.equal(readFileSync(join(agent, "auth.json"), "utf8"), "fixture");
    }
  },
);
