import { test, type TestContext } from "node:test";
import { strict as assert } from "node:assert";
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
import { architect, type Spec } from "../src/modules/architects/index.ts";
import { workProfile } from "../src/modules/profiles/index.ts";
import { calls, setup } from "./fixture.ts";

function put(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
function fixture(t: TestContext) {
  const base = mkdtempSync("/tmp/aeolus-client-");
  t.after(() => rmSync(base, { force: true, recursive: true }));
  const root = join(base, "a project 'example'");
  const cwd = join(root, "library");
  mkdirSync(cwd, { recursive: true });
  const dir = join(base, "config");
  put(join(dir, "work/AGENTS.md"), "Common work preferences");
  put(join(dir, "work/skills/example/SKILL.md"), "Private skill body");
  put(
    join(dir, "work/mcp.json"),
    JSON.stringify({
      mcpServers: {
        example: { command: "fixture", env: { TOKEN: "hidden-value" } },
      },
    }),
  );
  const spec: Spec = {
    adapter: "claude",
    commandId: crypto.randomUUID(),
    session: crypto.randomUUID(),
    state: join(base, "a worker's state"),
    prompt: "Request",
    resume: false,
    timeoutMs: 1000,
    work: workProfile(dir, cwd, root),
  };
  return { base, root, cwd, dir, spec };
}

test("Claude uses both project instruction formats and only the selected work resources on launch and resume", (t) => {
  const { spec, base, dir, root } = fixture(t);
  for (const resume of [false, true]) {
    const invocation = architect({ ...spec, resume });
    const option = (name: string) =>
      invocation.args[invocation.args.indexOf(name) + 1];
    assert.equal(option("--setting-sources"), "project,local");
    assert.equal(option("--plugin-dir"), join(dir, "work"));
    assert.equal(option("--mcp-config"), join(dir, "work/mcp.json"));
    const settings = JSON.parse(option("--settings"));
    assert.equal(
      settings.pluginConfigs["cc-plugin-agents-md@builtin"].options
        .instructionFiles,
      "claude-md-and-agents-md",
    );
    assert(settings.claudeMdExcludes.includes(join(base, ".claude/CLAUDE.md")));
    assert(!settings.claudeMdExcludes.includes(join(root, "AGENTS.md")));
    assert.equal(option("--append-system-prompt-file"), "/proc/self/fd/3");
    assert.match(invocation.files![0], /Common work preferences/);
    assert.doesNotMatch(
      invocation.args.join("\n"),
      /Private skill body|hidden-value|Common work preferences|To delegate/,
    );
  }
  const withTool = architect({
    ...spec,
    instructions: "Assignments",
    tool: { jobId: "job", file: "file", categories: ["code"], batch: {} },
  });
  const index = withTool.args.indexOf("--mcp-config");
  assert(JSON.parse(withTool.args[index + 1]).mcpServers.aeolus);
  assert.equal(withTool.args[index + 2], join(dir, "work/mcp.json"));
  assert.match(withTool.files![0], /To delegate.*delegate_batch.*serialReason/);
  assert.doesNotMatch(
    withTool.args.join("\n"),
    /To delegate|delegate_batch|serialReason|hidden-value/,
  );
});

test("Claude separates a home project from personal rules and hooks across resume", (t) => {
  const { base, dir, spec } = fixture(t);
  const previous = {
    HOME: process.env.HOME,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.HOME = base;
  const personal = join(base, ".claude");
  const custom = join(base, "custom");
  process.env.CLAUDE_CONFIG_DIR = custom;
  const preference = join(personal, "settings.json");
  put(preference, '{"private":"never-pass"}');
  put(join(personal, "settings.local.json"), "{}");
  put(join(personal, "skills/example/SKILL.md"), "Personal skill");
  put(join(custom, "CLAUDE.md"), "Personal instructions");
  put(join(base, "src/.claude/CLAUDE.md"), "Nested instructions");
  const work = workProfile(dir, base, base);
  for (const resume of [false, true]) {
    const invocation = architect({ ...spec, resume, work });
    const args = invocation.args;
    assert.equal(invocation.bin, "/usr/bin/bwrap");
    assert(args.includes(preference));
    assert(args.includes(join(personal, "settings.local.json")));
    assert(args.includes(join(personal, "skills")));
    assert(!args.includes(personal));
    assert(!args.includes(custom));
    assert.deepEqual(invocation.files?.slice(1), ["{}", "{}"]);
    assert.match(invocation.files![0], /Common work preferences/);
    assert.doesNotMatch(JSON.stringify([args, invocation.files]), /never-pass/);
    const settings = JSON.parse(args[args.indexOf("--settings") + 1]);
    assert.equal(settings.autoMemoryEnabled, false);
    for (const path of [personal, custom])
      for (const name of ["AGENTS.md", "CLAUDE.md", "rules/**"])
        assert(settings.claudeMdExcludes.includes(join(path, name)));
    for (const name of ["AGENTS.md", "CLAUDE.md", "src/.claude/CLAUDE.md"])
      assert(!settings.claudeMdExcludes.includes(join(base, name)));
    const check = (file_path: string) => {
      const command = settings.hooks.PreToolUse[0].hooks[0].command;
      const result = spawnSync("/bin/sh", ["-c", command], {
        cwd: base,
        encoding: "utf8",
        input: JSON.stringify({
          hook_event_name: "PreToolUse",
          tool_input: { file_path },
        }),
      });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    };
    assert.equal(check("custom/child.txt"), "");
    assert.match(check("src/new.ts"), /src\/\.claude\/CLAUDE\.md/);
    invocation.dispose?.();
  }
  assert.equal(readFileSync(preference, "utf8"), '{"private":"never-pass"}');
  assert.equal(architect(spec).bin, "claude");
  symlinkSync(custom, join(personal, "agents"));
  assert.throws(() => architect({ ...spec, work }), /Unsupported personal/);
});

test("Claude refreshes the current execution path after compaction without replaying a message", (t) => {
  const { spec, cwd } = fixture(t);
  for (const nativeSubagents of [true, false]) {
    const cli = architect({ ...spec, nativeSubagents, resume: true });
    const args = cli.args;
    const settings = JSON.parse(args[args.indexOf("--settings") + 1]);
    const hook = settings.hooks.SessionStart[0];
    assert.equal(hook.matcher, "compact");
    assert.equal(args.includes("--disallowedTools"), !nativeSubagents);
    assert(!args.join(" ").includes("Common work preferences"));
    const result = spawnSync("/bin/sh", ["-c", hook.hooks[0].command], {
      cwd,
      encoding: "utf8",
      input: JSON.stringify({
        hook_event_name: "SessionStart",
        source: "compact",
      }),
    });
    assert.equal(result.status, 0, result.stderr);
    const context = JSON.parse(result.stdout).hookSpecificOutput;
    assert.equal(context.hookEventName, "SessionStart");
    assert.match(context.additionalContext, /never reopens earlier work/);
    assert.match(
      context.additionalContext,
      nativeSubagents
        ? /user requests native subagents/
        : /Do not start or revive/,
    );
    assert.doesNotMatch(
      context.additionalContext,
      /Common work preferences|Request/,
    );
    cli.dispose?.();
  }
});

test("the Claude hook checks nested rules on first write, after a change and after compaction", (t) => {
  const { spec, cwd, root, base } = fixture(t);
  const invoke = architect(spec);
  const settings = JSON.parse(
    invoke.args[invoke.args.indexOf("--settings") + 1],
  );
  const check = (name: string, file?: string, kind = "file_path") => {
    const script = settings.hooks[name][0].hooks[0].command;
    const result = spawnSync("/bin/sh", ["-c", script], {
      cwd,
      encoding: "utf8",
      input:
        kind === "invalid"
          ? "invalid json"
          : JSON.stringify({
              hook_event_name: name,
              tool_input: kind === "missing" ? undefined : { [kind]: file },
            }),
    });
    assert.equal(result.status, 0, result.stderr);
    if (!result.stdout) return "";
    const action = JSON.parse(result.stdout).hookSpecificOutput;
    assert.equal(action.permissionDecision, "deny");
    return action.permissionDecisionReason as string;
  };
  put(join(root, "AGENTS.md"), "Root rules");
  put(join(cwd, "AGENTS.md"), "Current rules");
  put(join(cwd, "src/AGENTS.md"), "Inner rules");
  put(join(cwd, "src/deep/CLAUDE.md"), "Leaf rules");
  put(join(root, "tests/AGENTS.md"), "Other rules");
  const target = "src/deep/generated/new.ts";
  const read = new RegExp(settings.hooks.PostToolUse[0].matcher);
  const edit = new RegExp(settings.hooks.PreToolUse[0].matcher);
  assert(read.test("Read") && !read.test("mcp__docs__Read"));
  assert(edit.test("NotebookEdit") && !edit.test("mcp__docs__Edit"));
  assert.equal(check("SessionStart"), "");
  assert.equal(check("PostToolUse", undefined, "missing"), "");
  assert.equal(check("PostToolUse"), "");
  assert.match(check("PreToolUse", undefined, "invalid"), /Could not verify/);
  assert.match(
    check("PreToolUse", "src/notebook.ipynb", "notebook_path"),
    /src\/AGENTS.md/,
  );
  assert.equal(check("PreToolUse", "lib.ts"), "");
  assert.equal(check("PreToolUse", join(base, "outside.ts")), "");
  const denied = check("PreToolUse", target);
  assert.match(denied, /src\/AGENTS.md/);
  assert.match(denied, /deep\/CLAUDE.md/);
  assert.doesNotMatch(denied, /tests|Inner rules|Leaf rules/);
  check("PostToolUse", "src/sample.ts");
  assert.doesNotMatch(check("PreToolUse", target), /src\/AGENTS.md/);
  check("PostToolUse", "src/deep/CLAUDE.md");
  assert.equal(check("PreToolUse", target), "");
  assert.match(check("PreToolUse", "../tests/example.ts"), /tests\/AGENTS.md/);
  put(join(root, "tests/unit/AGENTS.md"), "Unit rules");
  put(join(root, "tests/unit/sample.ts"), "Sample text");
  check("PostToolUse", "../tests/unit/sample.ts");
  const sibling = "../tests/unit/example.ts";
  assert.match(check("PreToolUse", sibling), /tests\/AGENTS.md/);
  check("PostToolUse", "../tests/AGENTS.md");
  assert.doesNotMatch(check("PreToolUse", sibling), /tests\/AGENTS.md/);
  assert.match(check("PreToolUse", sibling), /unit\/AGENTS.md/);
  check("PostToolUse", join(root, "tests/unit/AGENTS.md"));
  assert.equal(check("PreToolUse", sibling), "");
  put(join(cwd, "src/AGENTS.md"), "Updated inner rules");
  assert.match(check("PreToolUse", target), /src\/AGENTS.md/);
  check("SessionStart");
  assert.match(check("PreToolUse", target), /deep\/CLAUDE.md/);
  check("PostToolUse", "src/deep/CLAUDE.md");
  const log = spec.state + ".rules";
  assert.match(readFileSync(log, "utf8"), /^([a-f0-9]{64}\n)+$/);
  invoke.dispose!();
  assert(!existsSync(log));
  invoke.dispose!();
});

test("the daemon reloads work preferences on a native resume even without delegation", async (t) => {
  const { dir, cwd, close, follow, api, until, restart } = await setup({
    modules: { delegation: { enabled: false }, quota: { enabled: false } },
  });
  t.after(close);
  put(join(dir, "config/console/AGENTS.md"), "Console only");
  const large = "First preference" + " example".repeat(16400);
  put(join(dir, "config/work/AGENTS.md"), large);
  put(join(dir, "config/work/skills/example/SKILL.md"), "Skill instruction");
  const first = await follow("inspect");
  await until((s) => s.runs[0]?.status === "completed");
  put(join(dir, "config/work/AGENTS.md"), "Revised preference");
  await restart();
  await api("subjects/" + first.subjectId + "/send", { text: "continue" });
  await until((s) => s.runs[1]?.status === "completed");
  const [a, b] = calls(cwd);
  assert.equal(a.session_id, b.session_id);
  assert(b.args.includes("--resume"));
  assert(a.system.includes(large));
  assert.match(b.system, /Revised preference/);
  assert.doesNotMatch(
    [...a.args, ...b.args].join(" "),
    /First preference|Revised preference/,
  );
  assert.doesNotMatch(
    b.system,
    /First preference|Console only|Skill instruction|To delegate/,
  );
  assert.equal(b.input, "continue");
});
