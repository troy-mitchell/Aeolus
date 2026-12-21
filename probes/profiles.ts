// Real client, disposable files and loopback responses. No native login.
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { profileFixture } from "./profile-fixture.ts";
import { join } from "node:path";
import { createServer } from "node:http";
import { setup } from "../tests/fixture.ts";
import { reply } from "./replies.ts";

const adapter = process.argv[2] ?? "claude";
assert(adapter === "claude" || adapter === "codex");
const nested = process.argv[3] === "--nested";
assert(process.argv.length <= 3 || (nested && process.argv.length === 4));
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
    timeoutMs: 14000,
    modules: { mainstage: { enabled: false } },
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
  console.log(
    "PASS",
    adapter,
    nested ? "subdirectory" : "project root",
    "work and project profiles, shared MCP and resume",
    requests.length,
  );
} finally {
  await close();
  server.closeAllConnections();
  server.close();
}
