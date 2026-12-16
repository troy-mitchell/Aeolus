// Resume a random ID with an empty profile and count any attempted inference.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
import { architect } from "../src/modules/architects/index.ts";
import { withPrivateInputs } from "../src/core/launch.ts";

const home = mkdtempSync(join(tmpdir(), "aeolus-missing-"));
let calls = 0;
const server = createServer((_, res) => {
  calls++;
  res.writeHead(400).end();
});
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const url = "http://127.0.0.1:" + address.port;
  writeFileSync(
    join(home, "config.toml"),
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
  for (const adapter of ["claude", "codex"]) {
    const session = crypto.randomUUID();
    const commandId = crypto.randomUUID();
    const prompt = "Check the missing conversation";
    const client = architect({
      session,
      adapter,
      timeoutMs: 10000,
      resume: true,
      commandId,
      prompt,
    });
    const child = withPrivateInputs(
      home,
      client.files,
      (fds) =>
        spawn(client.bin, client.args, {
          stdio: ["pipe", "pipe", "pipe", ...fds],
          cwd: home,
          timeout: 12000,
          killSignal: "SIGKILL",
          env: {
            HOME: home,
            PATH: process.env.PATH,
            CLAUDE_CONFIG_DIR: home,
            ANTHROPIC_BASE_URL: url,
            ANTHROPIC_API_KEY: "probe",
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
            CODEX_HOME: home,
          },
        }) as ChildProcessWithoutNullStreams,
    );
    child.stderr.resume();
    child.stdin.on("error", () => {});
    const events: any[] = [];
    const send = (data: string) => child.stdin.write(data);
    client.bind?.(send, () => {});
    createInterface({ input: child.stdout }).on("line", (line) => {
      events.push(JSON.parse(line));
      if (client.read(line)?.type === "reply") child.stdin.end();
    });
    send(client.input(commandId, prompt));
    const [code] = await once(child, "close");
    assert.equal(code, adapter === "claude" ? 1 : 0);
    assert.equal(calls, 0);
    assert(
      !events.some(
        (e) => e.type === "command_lifecycle" || e.method === "turn/started",
      ),
    );
    if (adapter === "claude") {
      const result = events.find((e) => e.type === "result");
      assert.equal(result.session_id, session);
      assert.equal(result.subtype, "error_during_execution");
      assert.equal(result.is_error, true);
      assert.equal(result.num_turns, 0);
      assert.deepEqual(result.errors, [
        "No conversation found with session ID: " + session,
      ]);
    } else {
      assert.deepEqual(events.find((e) => e.id === "thread").error, {
        code: -32600,
        message: "no rollout found for thread id " + session,
      });
    }
    console.log(adapter, "rejected missing session before inference");
  }
} finally {
  server.close();
  server.closeAllConnections();
  rmSync(home, { recursive: true, force: true });
}
