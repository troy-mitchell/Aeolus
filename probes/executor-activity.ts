// Run the installed Pi binary against a loopback provider and check the
// activity extension in fixed and routed launches built by the adapter.
// No model usage.
// The first request stalls past Pi's HTTP idle timeout, the retry asks
// for one bash call. Two large writes to a directory then fail before the final reply.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { parseActivity } from "../src/contracts/activity.ts";
import { ingest } from "../src/modules/supervision/activity.ts";
import { pi } from "../src/modules/executors/pi/index.ts";
import type { Run } from "../src/core/db.ts";

const home = mkdtempSync(join(tmpdir(), "aeolus-pi-activity-"));
const dir = join(home, "executors/pi/probe");
mkdirSync(dir, { recursive: true, mode: 0o700 });
const project = mkdtempSync(join(tmpdir(), "aeolus-pi-project-"));
mkdirSync(join(project, "occupied"));
let requests = 0;
const chunk = (model: string, delta: object, finish: string | null) =>
  "data: " +
  JSON.stringify({
    id: "r" + requests,
    model,
    object: "chat.completion.chunk",
    created: 1,
    choices: [{ index: 0, delta, finish_reason: finish }],
  }) +
  "\n\n";
let scoped = false,
  blocked = false,
  timedOut = false;
let checkMode = false;
let receivedCompletion = false;
let matchedEvidence = false;
const server = createServer(async (req, res) => {
  let body = "";
  for await (const part of req) body += part;
  const { model, messages } = JSON.parse(body);
  if (
    checkMode &&
    JSON.stringify(messages).includes("Check 1 command succeeded")
  )
    receivedCompletion = true;
  if (
    checkMode &&
    JSON.stringify(messages).includes("Matching command exited 0")
  )
    matchedEvidence = true;
  if (scoped) {
    const replies = messages
      .filter((m: any) => m.role === "tool")
      .map((m: any) => JSON.stringify(m.content))
      .join(" ");
    blocked ||= replies.includes("Recursive search may traverse");
    timedOut ||= /timed out|timeout/i.test(replies);
  }
  requests++;
  const turn = messages.filter((m: any) => m.role === "tool").length;
  // Stall the first request of each run without answering.
  if (!scoped && !checkMode && requests % 5 === 1) return;
  res.writeHead(200, { "content-type": "text/event-stream" });
  if (turn < (checkMode ? (receivedCompletion ? 2 : 1) : 3))
    res.write(
      chunk(
        model,
        {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call_" + requests,
              type: "function",
              function: {
                name: checkMode
                  ? "aeolus_check"
                  : scoped || turn === 0
                    ? "bash"
                    : "write",
                arguments: JSON.stringify(
                  checkMode
                    ? {
                        command: "echo private-output",
                        background: turn === 0,
                        compareOnly: turn === 1,
                        evidence: {
                          level: "focused",
                          configuration: "default",
                          environment: "loopback",
                        },
                      }
                    : scoped
                      ? [
                          { command: "false && grep -rn sample ../../../../" },
                          { command: "sleep 5", timeout: 1 },
                          { command: "echo resumed" },
                        ][turn]
                      : turn === 0
                        ? { command: "echo private-output" }
                        : {
                            path: "occupied",
                            content: "private-payload".repeat(600),
                          },
                ),
              },
            },
          ],
        },
        null,
      ) + chunk(model, {}, "tool_calls"),
    );
  else
    res.write(
      chunk(model, { role: "assistant", content: "Done" }, null) +
        chunk(model, {}, "stop"),
    );
  res.end("data: [DONE]\n\n");
});
const run = promisify(execFile);
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const save = (file: string, data: unknown) =>
    writeFileSync(join(dir, file), JSON.stringify(data), { mode: 0o600 });
  save("settings.json", {
    defaultProvider: "stub",
    defaultModel: "first",
    httpIdleTimeoutMs: 1500,
    retry: {
      enabled: true,
      maxRetries: 2,
      baseDelayMs: 100,
      provider: { maxRetries: 0 },
    },
  });
  save("models.json", {
    providers: {
      stub: {
        baseUrl: "http://127.0.0.1:" + address.port + "/v1",
        api: "openai-completions",
        models: [
          { id: "first", name: "first", contextWindow: 32000, maxTokens: 8192 },
        ],
      },
    },
  });
  save("auth.json", { stub: { type: "api_key", key: "fixture" } });
  const { stdout: version } = await run("pi", ["--version"]);
  for (const mode of ["fixed", "routed", "check", "scoped"]) {
    scoped = mode === "scoped";
    checkMode = mode === "check";
    const file = join(dir, mode + ".activity");
    const job = {
      id: "probe",
      subject: "probe",
      text: "Run the check",
      status: "running",
      executor: "probe",
      executorSession: "probe-" + mode,
      executorTarget:
        mode === "routed"
          ? { platform: "stub", model: "first", modelId: "first" }
          : undefined,
    } as Run;
    const launch = pi.launch(
      { adapter: "pi" },
      job,
      home,
      undefined,
      undefined,
      file,
    );
    assert.equal(launch.args.includes("--aeolus-activity"), true);
    const args = [...launch.args, "--offline"];
    const before = requests;
    const started = Date.now();
    const child = spawn(launch.command, [...args, "Run the check"], {
      cwd: project,
      stdio: ["ignore", "pipe", "inherit"],
      timeout: 60000,
    });
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
    const [code] = await once(child, "close");
    assert.equal(code, 0, "Pi exited with " + code);
    const raw = readFileSync(file, "utf8");
    const records = raw
      .trim()
      .split("\n")
      .map((line) => parseActivity(line));
    assert(records.every(Boolean), "invalid record in " + mode);
    const kinds = records.map((r) => r!.kind);
    const state = ingest(file, undefined, started, Date.now()).activity;
    console.log(
      mode,
      JSON.stringify({
        requests: requests - before,
        kinds,
        retry: state.retries,
        recovered: state.recovered,
        completed: state.completed,
        session: state.session,
        gap: !!state.gap,
      }),
    );
    if (scoped) {
      assert(blocked, "expected recursive search rejection");
      assert(timedOut, "expected a native per-command timeout");
      assert.equal(state.completed, 1);
      assert.equal(state.failed, 2);
      assert(!state.gap);
      assert(!raw.includes("sample"));
      continue;
    }
    if (checkMode) {
      assert.equal(stdout.trim(), "Done");
      assert(receivedCompletion, "missing background completion");
      assert(!state.gap);
      assert(matchedEvidence, "no receipt for completed check");
      assert.equal(state.completed, 3);
      assert.equal(state.open.length, 0);
      assert(!raw.includes("private-output"));
      continue;
    }
    assert.equal(stdout.trim(), "Done");
    assert.equal(state.session, "probe-" + mode);
    assert.equal(kinds.filter((k) => k === "request.failed").length, 1);
    assert.equal(
      records.find((r) => r!.kind === "request.failed")!.error,
      "timeout",
    );
    assert(state.retries >= 1, "retry not observed");
    assert.equal(state.recovered, true);
    assert.equal(state.completed, 1);
    assert.equal(state.failed, 2);
    assert.equal(state.repeatedFailures, 1);
    assert.equal(state.repeatedWrites, 1);
    assert.equal(state.timing?.requests, 5);
    assert(!raw.includes("private-payload") && !raw.includes("occupied"));
    assert.deepEqual(state.open, []);
    assert(!state.gap);
    assert(!raw.includes("private-output") && !raw.includes("echo"));
  }
  console.log(
    "PASS: Pi " +
      version.trim() +
      " reports timeout, retry, tool and recovery in fixed and routed launches",
  );
} finally {
  server.closeAllConnections();
  server.close();
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
}
