// A stand-in for the native App Server. It notes every request and answers a
// task as the file `mode` says. Nothing leaves this computer.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const program = String.raw`
const fs = require("node:fs"), path = require("node:path");
const root = __dirname, home = process.env.CODEX_HOME;
const args = process.argv.slice(2);
const note = (x) => fs.appendFileSync(root + "/calls", JSON.stringify({ home, ...x }) + "\n");
if (args.includes("login")) {
  const status = args.at(-1) === "status";
  const input = args.includes("--with-api-key") ? fs.readFileSync(0, "utf8") : undefined;
  note({ login: args, input });
  if (!status) fs.writeFileSync(home + "/auth.json", "{}", { mode: 0o600 });
  process.exit(status && fs.existsSync(root + "/signed-out") ? 1 : 0);
}
const mode = JSON.parse(fs.readFileSync(root + "/mode", "utf8"));
const send = (x) => process.stdout.write(JSON.stringify(x) + "\n");
const turn = "turn-1";
let thread;
const event = (method, params) => send({ method, params: { threadId: thread, turnId: turn, ...params } });
const item = (id, type, more) => {
  event("item/started", { item: { id, type, ...more } });
  event("item/completed", { item: { id, type, status: "completed", ...more } });
};
const answer = {
  "skills/list": () => ({ data: [{ skills: [
    { path: root + "/personal/SKILL.md", scope: "user" },
    { path: root + "/work/skills/shared/SKILL.md", scope: "user" },
    { path: root + "/repo/SKILL.md", scope: "repo" },
  ] }] }),
  "thread/start": () => {
    // Codex keeps trust decisions in the settings of its home.
    fs.appendFileSync(home + "/config.toml", '\n[projects."/work"]\ntrust_level = "trusted"\n');
    thread = require("node:crypto").randomUUID();
    return { thread: { id: thread } };
  },
  "thread/resume": (p) => ({ thread: { id: (thread = mode.otherThread ?? p.threadId) } }),
  "turn/start": () => ({ turn: { id: turn } }),
  "account/read": () => ({ account: mode.account ?? null }),
  "account/rateLimits/read": () => mode.limits,
};
function work() {
  if (mode.leave) process.exit(1);
  if (mode.command) {
    event("item/started", { item: { id: "c", type: "commandExecution", command: "PRIVATE COMMAND" } });
    event("item/commandExecution/outputDelta", { itemId: "c", delta: "PRIVATE OUTPUT" });
    event("item/completed", { item: { id: "c", type: "commandExecution", status: "failed", exitCode: 1 } });
  }
  if (mode.limited) send({ method: "account/rateLimits/updated", params: { rateLimits: mode.limited } });
  for (const error of mode.errors ?? []) event("error", { error, willRetry: true });
  if (mode.hang) return event("item/started", { item: { id: "c", type: "commandExecution" } });
  if (mode.text !== undefined) {
    item("m1", "agentMessage", { phase: "commentary", text: "PRIVATE THOUGHT" });
    if (mode.text) item("m2", "agentMessage", { phase: "final_answer", text: mode.text });
    event("thread/tokenUsage/updated", { tokenUsage: { last: { totalTokens: 9, inputTokens: 7, cachedInputTokens: 3, outputTokens: 2, reasoningOutputTokens: 1 } } });
  }
  event("turn/completed", { turn: { id: turn, status: mode.failed ? "failed" : "completed", error: mode.failed } });
}
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  note({ method, params, args });
  if (id === undefined) return;
  if (mode.refuse === method) return send({ id, error: { code: -32600, message: "PRIVATE" } });
  send({ id, result: answer[method]?.(params) ?? {} });
  if (method === "turn/start") work();
}).on("close", () => process.exit(0));
`;

export type Mode = {
  text?: string;
  command?: true;
  hang?: true;
  leave?: true;
  errors?: object[];
  failed?: object;
  limited?: object;
  refuse?: string;
  otherThread?: string;
  account?: object;
  limits?: object;
};

export const settings = `model_provider = "own" # mine
notify = ["/bin/false"]
cli_auth_credentials_store = "keyring"
model_instructions_file = "rules.md"

[features]
plugins = true
web_search = true

[mcp_servers.personal]
command = "/bin/false"

[model_providers.own]
name = "own"
base_url = "http://127.0.0.1:1/v1"
requires_openai_auth = true
`;

/** A private home of the user, the stand-in on PATH and a shared profile. */
export function codexFixture(
  root = mkdtempSync(join(tmpdir(), "aeolus-codex-")),
) {
  const put = (file: string, text: string, mode = 0o600) => {
    mkdirSync(join(root, file, ".."), { recursive: true, mode: 0o700 });
    writeFileSync(join(root, file), text, { mode });
  };
  put("codex", "#!" + process.execPath + "\n" + program, 0o700);
  put("home/config.toml", settings);
  put("home/auth.json", "{}");
  put("work/AGENTS.md", "PREFERENCES");
  put("work/skills/shared/SKILL.md", "Shared");
  put("personal/SKILL.md", "Personal");
  put(
    "work/mcp.json",
    JSON.stringify({
      mcpServers: { docs: { command: "docs", env: { KEY: "PRIVATE KEY" } } },
    }),
  );
  return {
    root,
    home: join(root, "home"),
    state: join(root, "state"),
    put,
    mode: (mode: Mode) => put("mode", JSON.stringify(mode)),
    /** The requests since the last call of this function. */
    calls() {
      let text = "";
      try {
        text = readFileSync(join(root, "calls"), "utf8");
      } catch {
        // None yet.
      }
      rmSync(join(root, "calls"), { force: true });
      return text
        .split("\n")
        .filter(Boolean)
        .map((line): any => JSON.parse(line));
    },
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}
