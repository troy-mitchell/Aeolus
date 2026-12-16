// Run only the installed Pi binary with disposable settings and a loopback provider.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const dir = mkdtempSync(join(tmpdir(), "aeolus-pi-route-"));
const requests: string[] = [];
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const { model, tools } = JSON.parse(body);
  assert(!tools?.length);
  requests.push(model);
  if (model === "busy" || model === "limited") {
    res.writeHead(model === "busy" ? 503 : 429, {
      "content-type": "application/json",
      "retry-after": "3",
    });
    res.end(JSON.stringify({ error: { message: "Synthetic error" } }));
    return;
  }
  if (model === "disconnect") return req.socket.destroy();
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const [delta, finish_reason] of [
    [{ role: "assistant", content: "OK" }, null],
    [{}, "stop"],
  ])
    res.write(
      "data: " +
        JSON.stringify({
          id: "answer",
          model,
          object: "chat.completion.chunk",
          created: 1,
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        "\n\n",
    );
  res.end("data: [DONE]\n\n");
});
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const models = ["first", "second", "busy", "limited", "disconnect"];
  const save = (file: string, data: unknown) =>
    writeFileSync(join(dir, file), JSON.stringify(data), { mode: 0o600 });
  save("settings.json", {
    defaultProvider: "stub",
    defaultModel: "first",
    retry: { enabled: false, provider: { maxRetries: 0 } },
  });
  save("models.json", {
    providers: {
      stub: {
        baseUrl: "http://127.0.0.1:" + address.port + "/v1",
        api: "openai-completions",
        models: models.map((id) => ({
          id,
          name: id,
          contextWindow: 32000,
          maxTokens: 128,
        })),
      },
    },
  });
  save("auth.json", { stub: { type: "api_key", key: "fixture" } });
  const file = join(dir, "observe.ts");
  writeFileSync(
    file,
    `export default function (pi) {
    pi.on("after_provider_response", e => {console.error("HTTP",e.status,e.headers["retry-after"])});
    pi.on("message_end", ({message:m}) => {if(m.role==="assistant")console.error("END",m.model,m.stopReason)});
  }`,
  );
  for (const model of models) {
    const launched = promisify(execFile)(
      "pi",
      [
        "--agent-dir",
        dir,
        "--model",
        "stub/" + model,
        "--no-session",
        "--offline",
        "--no-tools",
        "--no-extensions",
        "--no-skills",
        "--no-context-files",
        "--no-prompt-templates",
        "--no-mcp",
        "--no-approve",
        "--extension",
        fileURLToPath(
          new URL("../src/modules/executors/pi/routing.ts", import.meta.url),
        ),
        "--aeolus-target",
        "stub/" + model,
        "--extension",
        file,
        "--system-prompt",
        "Reply OK.",
        "--print",
      ],
      {
        cwd: dir,
        env: { PATH: process.env.PATH, HOME: dir, LANG: "C.UTF-8" },
        timeout: 12000,
      },
    );
    launched.child.stdin!.end("OK");
    const failed = !["first", "second"].includes(model);
    const { stdout, stderr } = await launched.catch((e) => {
      assert(failed && typeof e.code === "number" && !e.killed);
      return { stdout: String(e.stdout), stderr: String(e.stderr) };
    });
    assert(stderr.includes("END " + model + " " + (failed ? "error" : "stop")));
    if (!failed) assert.equal(stdout.trim(), "OK");
    if (model === "disconnect") assert(!stderr.includes("HTTP "));
    else
      assert(
        stderr.includes(
          "HTTP " +
            (model === "busy"
              ? "503 3"
              : model === "limited"
                ? "429 3"
                : "200"),
        ),
      );
    console.log("Verified", model);
  }
  assert.deepEqual(requests, models);
  assert(!readdirSync(dir).includes("sessions"));
} finally {
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true, force: true });
}
