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

const adapter = "claude";
const requests: string[] = [];
const actions: { name: string; args: object; native: true }[] = [];
const server = createServer(async (req, res) => {
  if (req.method !== "POST" || req.url?.split("?")[0] !== "/v1/messages")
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
  const target = join(cwd, "src/lib/new.txt");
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
  const first = await follow("Check the project.");
  const done = await until(
    (s) =>
      s.runs[0] &&
      ["failed", "completed", "uncertain"].includes(s.runs[0].status),
  );
  assert.equal(done.runs[0].status, "completed", done.runs[0].result);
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
  assert(!existsSync(join(dir, "personal-hook")));
  for (const marker of [
    "Root project preference.",
    "Work preference one.",
    "shared-example",
    "project-example",
  ])
    assert(requests[0].includes(marker), "Missing " + marker);
  put("config/work/AGENTS.md", "Work preference two.");
  await api("subjects/" + first.subjectId + "/send", { text: "Continue." });
  const resumed = await until((s) => s.runs[1]?.status === "completed");
  assert.equal(resumed.runs[0].session, resumed.runs[1].session);
  assert(requests.at(-1)!.includes("Work preference two."));
  for (const req of requests)
    assert.doesNotMatch(
      req,
      /Personal preference|Ancestor preference|Console preference|personal-example|console-example|Private skill body|Unrelated preference/,
    );
  console.log(
    "PASS",
    adapter,
    "work and project profiles, nested instructions, hooks and resume",
    requests.length,
  );
} finally {
  await close();
  server.closeAllConnections();
  server.close();
}
