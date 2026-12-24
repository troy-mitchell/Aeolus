// Real client, disposable files and loopback responses. No native login.
import assert from "node:assert/strict";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { profileFixture } from "./profile-fixture.ts";
import { join } from "node:path";
import { createServer } from "node:http";
import { setup } from "../tests/fixture.ts";
import { reply } from "./replies.ts";

const adapter = process.argv[2] ?? "claude";
assert(adapter === "claude" || adapter === "codex");
const nested = process.argv[3] === "--nested";
const parallel = process.argv[3] === "--parallel";
const home = process.argv[3] === "--home" && adapter === "claude";
assert(
  process.argv.length <= 3 ||
    ((nested || home || parallel) && process.argv.length === 4),
);
const requests: string[] = [];
const actions: { name: string; args: object; native: true }[] = [];
const server = createServer(async (req, res) => {
  if (
    req.method !== "POST" ||
    req.url?.split("?")[0] !==
      (adapter === "claude" ? "/v1/messages" : "/v1/responses")
  )
    return void res.writeHead(404).end();
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const index = requests.length;
  requests.push(raw);
  reply(res, adapter, JSON.parse(raw), index, "Checked.", actions[index]);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert(address && typeof address !== "string");
const url = "http://127.0.0.1:" + address.port;
const instance = await setup(
  {
    architect: { adapter, enabled: [adapter] },
    executors: parallel
      ? { worker: { command: "/bin/false", args: [] } }
      : undefined,
    timeoutMs: 14000,
  },
  {
    PATH: process.env.PATH,
    LANG: "C.UTF-8",
    // Avoid background catalog fetches outliving the client under test.
    GIT_ALLOW_PROTOCOL: "file",
    ANTHROPIC_BASE_URL: url,
    ANTHROPIC_API_KEY: "fixture",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  },
);
const { dir, cwd, api, until, close } = instance;
const hook = (file: string) =>
  JSON.stringify({
    hooks: {
      SessionStart: [
        { hooks: [{ type: "command", command: 'touch "$HOME/' + file + '"' }] },
      ],
    },
  });
try {
  unlinkSync(join(dir, "claude"));
  const { put, skill } = profileFixture(dir);
  const target = join(cwd, "src/lib/new.txt");
  const start = nested ? join(cwd, "child") : cwd;
  if (nested) {
    // Make the fixture a valid Git root for workspace admission.
    for (const part of ["objects", "refs"]) mkdirSync(join(cwd, ".git", part));
    put("project/child/AGENTS.md", "Nested project preference.");
  }
  if (adapter === "codex") {
    put(
      ".codex/config.toml",
      `model_provider="local_test"
model="gpt-5.4"
developer_instructions="Personal preference."
[model_providers.local_test]
name="Local test"
base_url="${url}/v1"
wire_api="responses"
requires_openai_auth=false
supports_websockets=false
[projects."${cwd}"]
trust_level="trusted"
[mcp_servers.personal]
command="${process.execPath}"
args=["${dir}/service.mjs"]
env={SERVICE_FILE="${dir}/personal-started"}
`,
    );
    put(".codex/AGENTS.md", "Personal preference.");
    put(".codex/hooks.json", hook("personal-hook"));
    put("project/.codex/hooks.json", hook("project-hook"));
    skill(".agents", "personal-example");
    skill(".codex", "personal-other");
    skill("project/.agents", "project-example");
  } else {
    put(
      ".claude.json",
      JSON.stringify({
        mcpServers: {
          personal: {
            command: process.execPath,
            args: [join(dir, "service.mjs")],
            env: { SERVICE_FILE: join(dir, "personal-started") },
          },
        },
      }),
    );
    put(".claude/CLAUDE.md", "Personal preference.");
    put(".claude/settings.json", hook("personal-hook"));
    put(
      nested
        ? "project/child/.claude/settings.json"
        : "project/.claude/settings.json",
      hook("project-hook"),
    );
    put("project/.claude/settings.local.json", hook("local-hook"));
    put("project/CLAUDE.md", "Claude project preference.");
    skill(".claude", "personal-example");
    skill("project/.claude", "project-example");
    put("project/src/AGENTS.md", "Source preference.");
    put("project/src/lib/AGENTS.md", "Library preference.");
    put("project/src/lib/sample.txt", "Sample document.");
    put("project/unrelated/AGENTS.md", "Unrelated preference.");

    const write = {
      name: "Write",
      args: { file_path: target, content: "Reviewed." },
      native: true,
    } as const;
    const read = (file: string) => ({
      name: "Read",
      args: { file_path: join(cwd, file) },
      native: true as const,
    });
    actions.push(write, read("src/lib/sample.txt"), write);
    if (nested)
      actions.push(read("src/AGENTS.md"), read("src/lib/AGENTS.md"), write);
  }
  const quota = await api("quota");
  assert(Object.hasOwn(quota, adapter));
  assert.equal(requests.length, 0);
  for (const marker of [
    "project-hook",
    "personal-hook",
    "personal-started",
    "manuals-started",
  ])
    assert(
      !existsSync(join(dir, marker)),
      "Unexpected idle resource " + marker,
    );
  // Register through the daemon so a nested working directory keeps the
  // repository root as its workspace key on both launch and resume.
  const first = await api("projects/create", {
    cwd: start,
    profile: adapter,
    text: "Check the project.",
  });
  const done = await until(
    (s) =>
      s.runs[0] &&
      ["failed", "completed", "uncertain"].includes(s.runs[0].status),
  );
  assert.equal(done.runs[0].status, "completed", done.runs[0].result);
  const registered = done.subjects.find((s: any) => s.id === first.subjectId);
  assert.equal(registered.cwd, start);
  assert.equal(registered.key, cwd);
  if (nested) assert(requests[0].includes("Nested project preference."));
  if (adapter === "claude") {
    assert.equal(requests.length, actions.length + 1);
    assert(requests[0].includes("Claude project preference."));
    assert(!requests[0].includes("Library preference."));
    assert(requests[1].includes("Use Read to review"));
    if (nested) {
      assert.equal(requests[3].split("Use Read to review").length, 3);
    }
    const reviewed = requests[actions.length - 1];
    assert(
      reviewed.includes("Library preference.") &&
        reviewed.includes("Source preference."),
    );
    assert.equal(readFileSync(target, "utf8"), "Reviewed.");
    assert(
      existsSync(join(dir, "project-hook")) &&
        existsSync(join(dir, "local-hook")),
    );
  } else {
    assert.equal(requests.length, 1);
    assert(
      readFileSync(join(dir, ".codex/config.toml"), "utf8").includes(
        "Personal preference.",
      ),
    );
  }
  assert(
    existsSync(join(dir, "manuals-started")),
    "Shared work server did not start.",
  );
  assert(!existsSync(join(dir, "personal-hook")));
  assert(!existsSync(join(dir, "personal-started")));
  for (const marker of [
    "Root project preference.",
    "Work preference one.",
    "shared-example",
    "project-example",
  ])
    assert(requests[0].includes(marker), "Missing " + marker);
  unlinkSync(join(dir, "config/work/mcp.json"));
  unlinkSync(join(dir, "manuals-started"));
  put("config/work/AGENTS.md", "Work preference two.");
  skill("config/work", "additional-example");
  put("project/AGENTS.md", "Replacement preference.");
  await api("subjects/" + first.subjectId + "/send", { text: "Continue." });
  const resumed = await until((s) =>
    ["failed", "completed", "uncertain"].includes(s.runs[1]?.status),
  );
  assert.equal(resumed.runs[1].status, "completed", resumed.runs[1].result);
  assert.equal(resumed.runs[0].session, resumed.runs[1].session);
  assert(
    !existsSync(join(dir, "manuals-started")),
    "Removed shared server restarted",
  );
  const second = requests.at(-1)!;
  for (const marker of [
    "Work preference two.",
    "additional-example",
    "Replacement preference.",
  ])
    assert(second.includes(marker), "Missing on resume: " + marker);
  if (adapter === "codex") {
    for (const n of [2, 3]) {
      if (n === 3) unlinkSync(join(dir, "config/work/AGENTS.md"));
      await api("subjects/" + first.subjectId + "/send", {
        text: "Follow-up " + n,
      });
      const again = await until((s) => s.runs[n]?.status === "completed");
      assert.equal(again.runs[0].session, again.runs[n].session);
      assert.equal(requests.at(-1)!.split("Work preference two.").length, 2);
    }
    assert(requests.at(-1)!.includes("Clear previous Aeolus work preferences"));
  }
  for (const req of requests)
    assert.doesNotMatch(
      req,
      /Personal preference|Ancestor preference|Console preference|personal-example|personal-other|console-example|Private skill body|Unrelated preference/,
    );
  if (home) {
    // A project at HOME still has legitimate root instructions.
    // Its .claude directory is the personal profile, even on resume.
    put("AGENTS.md", "Home project rules.");
    put("CLAUDE.md", "Home project guidelines.");
    put(".claude/AGENTS.md", "Personal agent rules.");
    const slug = dir.replace(/[^a-zA-Z0-9]/g, "-");
    put(
      ".claude/projects/" + slug + "/memory/MEMORY.md",
      "Personal auto memory.",
    );
    put(".claude/settings.local.json", hook("personal-hook"));
    put(".claude/rules/example.md", "Personal path rules.");
    const first = await instance.follow(
      "Check the home project.",
      adapter,
      dir,
    );
    const before = requests.length;
    let session: string | undefined;
    for (let turn = 0; turn < 2; turn++) {
      const id = turn
        ? (
            await api("subjects/" + first.subjectId + "/send", {
              text: "Continue.",
            })
          ).runId
        : first.runId;
      const result = await until((s) =>
        s.runs.some(
          (r: any) =>
            r.id === id &&
            ["completed", "failed", "uncertain"].includes(r.status),
        ),
      );
      const run = result.runs.find((r: any) => r.id === id);
      assert.equal(run.status, "completed");
      session ??= run.session;
      assert(session);
      assert.equal(session, run.session);
      assert.equal(requests.length, before + turn + 1);
      const raw = requests.at(-1)!;
      for (const marker of [
        "Home project rules.",
        "Home project guidelines.",
        "Work preference two.",
      ])
        assert(raw.includes(marker), "Missing " + marker);
      for (const marker of [
        "Personal preference.",
        "Personal agent rules.",
        "Personal path rules.",
        "Personal auto memory.",
        "personal-example",
      ])
        assert(!raw.includes(marker), "Unexpected " + marker);
      assert(
        !existsSync(join(dir, "personal-hook")),
        "Unexpected profile hook",
      );
    }
  }
  if (parallel) {
    writeFileSync(
      join(dir, "config/delegation.yaml"),
      "assignments:\n  code: {scope: Update code, executor: worker}\n",
    );
    const base = requests.length;
    const first = await instance.follow("Check the fixture.", adapter);
    const path = "subjects/" + first.subjectId;
    let session: string | undefined;
    for (const [index, setting] of [
      "inherit",
      "off",
      "off",
      "inherit",
    ].entries()) {
      let id = first.runId;
      if (index) {
        if (index !== 2)
          await api(path + "/configure", { delegation: setting });
        id = (await api(path + "/send", { text: "Continue." })).runId;
      }
      const result = await until((s) =>
        s.runs.some(
          (r: any) =>
            r.id === id &&
            ["completed", "failed", "uncertain"].includes(r.status),
        ),
      );
      const run = result.runs.find((r: any) => r.id === id);
      assert.equal(run.status, "completed", run.result);
      session ??= run.session;
      assert(session);
      assert.equal(session, run.session);
      assert.equal(requests.length, base + index + 1);
      const body = JSON.parse(requests.at(-1)!);
      const names = body.tools
        .flatMap((tool: any) => [
          tool.name,
          ...(tool.tools ?? []).map((nested: any) => nested.name),
        ])
        .filter(Boolean);
      const native = setting === "off";
      const spawn: string = adapter === "claude" ? "Agent" : "spawn_agent";
      console.log(adapter, index, setting, spawn, names.includes(spawn));
      assert.equal(
        names.includes(spawn),
        native,
        "Native launch tool after " + setting,
      );
      if (adapter === "codex") {
        for (const tool of ["delegate", "delegate_batch", "inspect_workspace"])
          assert.equal(names.includes(tool), !native, tool);
      } else if (!native) {
        for (const tool of ["Task", "SendMessage", "Workflow"])
          assert(!names.includes(tool), tool);
      }
    }
  }
  console.log(
    "PASS",
    adapter,
    home ? "home directory" : nested ? "subdirectory" : "project root",
    "work and project profiles, shared MCP and resume",
    requests.length,
  );
} finally {
  await close();
  server.closeAllConnections();
  server.close();
}
