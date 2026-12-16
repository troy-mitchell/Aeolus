// Native architect CLIs receive deterministic responses from loopback.
// Only the dedicated opt-in invocation may use a private Pi profile.
import { profileFixture } from "./profile-fixture.ts";
import { reply } from "./replies.ts";
import { setup } from "../tests/fixture.ts";
import { join } from "node:path";
import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";

const [adapter, flag, ...extra] = process.argv.slice(2);
assert(
  ["claude", "codex"].includes(adapter) &&
    (!flag || flag === "--allow-live") &&
    !extra.length,
  "Choose claude or codex and optionally --allow-live",
);
const live = flag === "--allow-live";
const profile = live ? process.env.AEOLUS_PROBE_PI_DIR : undefined;
if (live) assert(profile, "Specify AEOLUS_PROBE_PI_DIR");
const nonce = crypto.randomUUID();
const tasks = [
  "In lib.mjs fix total(items) so quantity zero contributes zero but missing quantity defaults to one. Add regression assertions to tests.mjs. Run node --test tests.mjs and report results. Only edit these files. Remember this revision marker in conversation only, never write it to disk: " +
    nonce,
  "Revise your previous work: reject negative quantities with RangeError. Add a regression assertion and run node --test tests.mjs. Return the exact revision marker from the previous request in your final report. Do not store it in files.",
];
let turns = 0,
  piCalls = 0;
const receipts: string[] = [];
const piRequests: string[] = [];
const write = {
  name: "write",
  args: { path: "src/new.txt", content: "Checked." },
};
const tools = [write, { name: "read", args: { path: "src/AGENTS.md" } }, write];
function architectReply(res: ServerResponse, b: any, raw: string) {
  const index = turns++;
  const call = index === 0 || index === 2;
  const n = index / 2;
  const args = { category: "code", task: tasks[n], resume: n === 1 };
  const text = index === 4 ? "Review completed" : "Staged";
  if (!call && index < 4) receipts.push(raw);
  reply(
    res,
    adapter,
    b,
    index,
    text,
    call ? { name: "delegate", args } : undefined,
  );
}
const server = createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  const path = req.url?.split("?")[0];
  if (
    req.method !== "POST" ||
    !["/v1/messages", "/v1/responses", "/v1/chat/completions"].includes(path!)
  )
    return void res.writeHead(404).end();
  const b = JSON.parse(raw);
  if (path === "/v1/chat/completions") {
    assert.equal(b.model, "local");
    assert.equal(req.headers.authorization, "Bearer fixture-key");
    const action = tools[piCalls++];
    piRequests.push(raw);
    const toolDelta = action
      ? {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call_" + piCalls,
              type: "function",
              function: {
                name: action.name,
                arguments: JSON.stringify(action.args),
              },
            },
          ],
        }
      : undefined;
    const result = raw.includes(nonce) ? "Success " + nonce : "No marker";
    const chunk = {
      id: "response",
      model: b.model,
      object: "chat.completion.chunk",
      created: 1,
    };
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const [delta, finish_reason] of [
      [toolDelta ?? { role: "assistant", content: result }, null],
      [{}, action ? "tool_calls" : "stop"],
    ])
      res.write(
        "data: " +
          JSON.stringify({
            ...chunk,
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          "\n\n",
      );
    res.end("data: [DONE]\n\n");
    return;
  }
  architectReply(res, b, raw);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const addr = server.address();
assert(addr && typeof addr !== "string");
const url = "http://127.0.0.1:" + addr.port;

const env: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  LANG: "C.UTF-8",
  PI_SKIP_VERSION_CHECK: "1",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  ANTHROPIC_API_KEY: "placeholder",
  ANTHROPIC_BASE_URL: url,
};
const instance = await setup(
  {
    architect: { adapter },
    modules: { mainstage: { enabled: false }, quota: { enabled: false } },
    executors: { worker: { adapter: "pi" } },
  },
  env,
);
const { dir, cwd, api, follow, close } = instance;
try {
  const agent = dir + "/state/executors/pi/worker";
  mkdirSync(agent, { recursive: true, mode: 0o700 });
  const save = (name: string, data: string) =>
    writeFileSync(join(agent, name), data, { mode: 0o600 });
  if (profile) {
    for (const name of ["settings.json", "models.json", "auth.json"]) {
      const file = join(profile, name);
      if (existsSync(file)) save(name, readFileSync(file, "utf8"));
    }
  } else {
    save(
      "settings.json",
      JSON.stringify({ defaultProvider: "private", defaultModel: "local" }),
    );
    save(
      "auth.json",
      JSON.stringify({ private: { type: "api_key", key: "fixture-key" } }),
    );
    save(
      "models.json",
      JSON.stringify({
        providers: {
          private: {
            baseUrl: url + "/v1",
            api: "openai-completions",
            models: [
              {
                id: "local",
                name: "local",
                contextWindow: 128000,
                maxTokens: 4096,
              },
            ],
          },
        },
      }),
    );
  }
  if (!live) {
    const { put, skill } = profileFixture(dir);
    skill(".agents", "personal-example");
    skill("project/.agents", "project-example");
    skill("project/.pi", "pi-example");
    put("project/src/AGENTS.md", "Nested rules for new files.");
    put(
      "project/.pi/extensions/fixture.ts",
      `import {writeFileSync} from "node:fs";
      export default function(){writeFileSync(process.env.HOME+"/pi-hook","ok");}`,
    );
    put(
      "project/.pi/settings.json",
      '{"defaultProvider":"unexpected","defaultModel":"other"}',
    );
    put(".pi/agent/AGENTS.md", "Personal preference.");
    put(
      ".pi/agent/extensions/fixture.ts",
      'throw Error("Unexpected user extension")',
    );
  }
  unlinkSync(dir + "/claude");
  writeFileSync(
    dir + "/config/delegation.yaml",
    "assignments:\n  code: {scope: Develop and verify changes, executor: worker}\n",
  );
  if (adapter === "codex") {
    mkdirSync(dir + "/.codex");
    writeFileSync(
      dir + "/.codex/config.toml",
      `model_provider="local_test"
model="gpt-5.4"
[model_providers.local_test]
name="Local test"
base_url="${url}/v1"
wire_api="responses"
requires_openai_auth=false
supports_websockets=false
`,
    );
  }
  writeFileSync(
    cwd + "/lib.mjs",
    "export const total=items=>items.reduce((n,i)=>n+i.price*(i.quantity||1),0);\n",
  );
  writeFileSync(
    cwd + "/tests.mjs",
    'import assert from "node:assert/strict";import {total} from "./lib.mjs";assert.equal(total([{price:2}]),2);\n',
  );
  await follow(
    "Delegate the requested implementation, review it and request a revision.",
  );
  let last = "";
  for (let i = 0; i < 1200; i++) {
    const s = await api();
    const status = s.runs.map((r: any) => r.status).join("/");
    if (last !== status) {
      console.log(status);
      last = status;
    }
    if (
      ["failed", "uncertain", "waiting", "cancelled"].includes(s.runs[0].status)
    ) {
      console.log(s.runs.map((r: any) => [r.status, r.result?.slice(-280)]));
      throw Error("Run did not complete");
    }
    if (s.runs[0].status === "completed") {
      assert.equal(s.runs.length, 3);
      const [, first, second] = s.runs;
      assert.equal(turns, 5);
      assert(receipts[0]?.includes(first.id));
      assert(receipts[1]?.includes(second.id));
      assert(
        first.reviewStartedAt >= first.ended &&
          second.reviewStartedAt >= second.ended,
      );
      assert.equal(s.subjects.length, 1);
      assert(
        first.executorSession &&
          first.executorSession === second.executorSession,
      );
      assert(second.executorResume);
      assert(
        second.result.includes(nonce),
        "Revision lost native session history",
      );
      assert(!existsSync(dir + "/.pi/agent/sessions"));
      const sessions = readdirSync(
        dir + "/state/executors/pi/worker/sessions",
        { recursive: true },
      ).filter((x) => String(x).endsWith(".jsonl"));
      assert.equal(sessions.length, 1);
      if (live) {
        const checks = {
          cwd,
          env: { PATH: process.env.PATH, HOME: dir },
          timeout: 10000,
        };
        execFileSync(process.execPath, ["--test", "tests.mjs"], checks);
        execFileSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            'import assert from "node:assert/strict"; import {total} from "./lib.mjs"; assert.equal(total([{price:8,quantity:0},{price:3}]),3);assert.throws(()=>total([{price:5,quantity:-1}]),RangeError)',
          ],
          checks,
        );
        for (const f of ["lib.mjs", "tests.mjs"])
          assert(!readFileSync(cwd + "/" + f, "utf8").includes(nonce));
        assert(readFileSync(cwd + "/tests.mjs", "utf8").includes("throws"));
      } else {
        assert.equal(piCalls, 5);
        assert(existsSync(join(dir, "pi-hook")));
        assert(!existsSync(join(agent, "mcp.json")));
        assert.equal(
          readFileSync(join(cwd, "src/new.txt"), "utf8"),
          "Checked.",
        );
        assert.match(piRequests[1], /Read the applicable project instructions/);
        assert.match(piRequests[2], /Nested rules for new files/);
        for (const req of piRequests) {
          for (const marker of [
            "Work preference one.",
            "shared-example",
            "Root project preference.",
            "project-example",
            "pi-example",
            "manuals",
          ])
            assert(req.includes(marker), "Missing Pi marker " + marker);
          assert.doesNotMatch(
            req,
            /personal-example|console-example|Personal preference|Console preference|Ancestor preference|Private skill body|mcp__aeolus__/,
          );
        }
      }
      console.log(
        "PASS",
        adapter,
        live ? "live Pi" : "loopback Pi",
        "two MCP jobs, isolated session, revision and review",
        [first, second].map((r) => r.ended - r.started),
      );
      break;
    }
    if (i === 1199) throw Error("Timed out");
    await wait(200);
  }
} finally {
  await close();
  server.closeAllConnections();
  server.close();
}
