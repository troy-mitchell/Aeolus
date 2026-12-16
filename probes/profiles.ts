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
import { dirname, join } from "node:path";
import { createServer } from "node:http";
import { setup } from "../tests/fixture.ts";
import { reply } from "./replies.ts";

const adapter = process.argv[2] ?? "claude";
assert(adapter === "claude" || adapter === "codex");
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
    architect: { adapter },
    timeoutMs: 14000,
    modules: { quota: { enabled: false }, mainstage: { enabled: false } },
  },
  {
    PATH: process.env.PATH,
    LANG: "C.UTF-8",
    ANTHROPIC_BASE_URL: url,
    ANTHROPIC_API_KEY: "fixture",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  },
);
const { dir, cwd, follow, api, until, close } = instance;
function put(path: string, text: string) {
  const file = join(dir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}
function skill(path: string, name: string) {
  put(
    path + "/skills/" + name + "/SKILL.md",
    "---\nname: " +
      name +
      "\ndescription: Example " +
      name +
      " routine\n---\nPrivate skill body.",
  );
}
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
  put("config/work/AGENTS.md", "Work preference one.");
  put("config/console/AGENTS.md", "Console preference.");
  skill("config/work", "shared-example");
  skill("config/console", "console-example");
  put("AGENTS.md", "Ancestor preference.");
  put("project/AGENTS.md", "Root project preference.");
  put("project/.git/HEAD", "ref: refs/heads/main\n");
  put(
    "config/work/mcp.json",
    JSON.stringify({
      mcpServers: {
        manuals: {
          command: process.execPath,
          args: [join(dir, "service.mjs")],
          env: { SERVICE_FILE: join(dir, "manuals-started") },
        },
      },
    }),
  );
  put(
    "service.mjs",
    `import {writeFileSync} from "node:fs";import {createInterface} from "node:readline";
    createInterface({input:process.stdin}).on("line",line=>{
      const {id,method,params}=JSON.parse(line);
      if(id===undefined)return;
      if(method==="tools/list")writeFileSync(process.env.SERVICE_FILE,"ready");
      const result=method==="initialize"?{protocolVersion:params.protocolVersion,serverInfo:{name:"manuals",version:"1"},capabilities:{tools:{}}}:method==="tools/list"?{tools:[{name:"lookup",description:"Read the manual",inputSchema:{type:"object",properties:{}}}]}:{};
      console.log(JSON.stringify({id,jsonrpc:"2.0",result}));
    });`,
  );
  const target = join(cwd, "src/lib/new.txt");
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
    put(".claude/CLAUDE.md", "Personal preference.");
    put(".claude/settings.json", hook("personal-hook"));
    put("project/.claude/settings.json", hook("project-hook"));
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
    actions.push(
      write,
      {
        name: "Read",
        args: { file_path: join(cwd, "src/lib/sample.txt") },
        native: true,
      },
      write,
    );
  }
  const first = await follow("Check the project.");
  const done = await until(
    (s) =>
      s.runs[0] &&
      ["failed", "completed", "uncertain"].includes(s.runs[0].status),
  );
  assert.equal(done.runs[0].status, "completed", done.runs[0].result);
  if (adapter === "claude") {
    assert.equal(requests.length, 4);
    assert(requests[0].includes("Claude project preference."));
    assert(!requests[0].includes("Library preference."));
    assert(requests[1].includes("Use Read to review"));
    assert(
      requests[2].includes("Library preference.") &&
        requests[2].includes("Source preference."),
    );
    assert.equal(readFileSync(target, "utf8"), "Reviewed.");
    assert(
      existsSync(join(dir, "project-hook")) &&
        existsSync(join(dir, "local-hook")),
    );
  } else {
    assert.equal(requests.length, 1);
    assert(!existsSync(join(dir, "personal-started")));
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
  for (const marker of [
    "Root project preference.",
    "Work preference one.",
    "shared-example",
    "project-example",
  ])
    assert(requests[0].includes(marker), "Missing " + marker);
  put("config/work/AGENTS.md", "Work preference two.");
  skill("config/work", "additional-example");
  put("project/AGENTS.md", "Replacement preference.");
  await api("subjects/" + first.subjectId + "/send", { text: "Continue." });
  const resumed = await until((s) =>
    ["failed", "completed", "uncertain"].includes(s.runs[1]?.status),
  );
  assert.equal(resumed.runs[1].status, "completed", resumed.runs[1].result);
  assert.equal(resumed.runs[0].session, resumed.runs[1].session);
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
    "work and project profiles, shared MCP and resume",
    requests.length,
  );
} finally {
  await close();
  server.closeAllConnections();
  server.close();
}
