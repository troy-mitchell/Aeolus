// One real Pi session, a real timeout after an edit, a daemon restart,
// then a continuation to run the remaining check. The architect is a
// fixture. Pi receives only loopback responses in a disposable home.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { setup, calls } from "../tests/fixture.ts";

const binary = execFileSync("which", ["pi"], { encoding: "utf8" }).trim();
assert(/^\/[\w./-]+$/.test(binary));
const version = execFileSync(binary, ["--version"], {
  encoding: "utf8",
}).trim();
const f = await setup(
  {
    timeoutMs: 8000,
    executors: { worker: { adapter: "pi" } },
    modules: { mainstage: { enabled: false }, quota: { enabled: false } },
  },
  {},
);
const profile = join(f.dir, "state/executors/pi/worker");
const implementation =
  "export function quantity(n) { if (n < 0) throw new RangeError(); return n; }";
const marker = crypto.randomUUID();
let requests = 0;
let resumed = false;
let checked = false;
let run: string | undefined;
const server = createServer(async (req, res) => {
  let input = "";
  for await (const chunk of req) input += chunk;
  const { model, messages } = JSON.parse(input);
  const index = ++requests;
  if (index === 2) return; // Still awaiting provider after the first tool returned.
  if (index > 4) {
    res.writeHead(400).end();
    return;
  }
  const tool = (command: string) => ({
    role: "assistant",
    tool_calls: [
      {
        index: 0,
        id: "call_" + index,
        type: "function",
        function: { name: "bash", arguments: JSON.stringify({ command }) },
      },
    ],
  });
  let delta: object;
  if (index === 1)
    delta = tool(
      `printf '%s\\n' '${implementation}' >> candidate.mjs; echo ${marker}`,
    );
  else if (index === 3) {
    resumed =
      JSON.stringify(messages).includes(marker) &&
      input.includes("finish the remaining work");
    delta = tool("node --test check.mjs && echo validated >> checks");
  } else {
    checked = JSON.stringify(messages).includes("negative case");
    delta = { role: "assistant", content: "Verified the remaining check" };
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (delta: object, finish_reason: string | null) =>
    res.write(
      "data: " +
        JSON.stringify({
          id: "m" + index,
          model,
          object: "chat.completion.chunk",
          created: 1,
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        "\n\n",
    );
  send(delta, null);
  send({}, index === 4 ? "stop" : "tool_calls");
  res.end("data: [DONE]\n\n");
});
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  const save = (name: string, value: object) =>
    writeFileSync(join(profile, name), JSON.stringify(value), { mode: 0o600 });
  save("settings.json", {
    defaultProvider: "stub",
    defaultModel: "first",
    retry: { enabled: false },
  });
  save("auth.json", { stub: { type: "api_key", key: "fixture" } });
  save("models.json", {
    providers: {
      stub: {
        baseUrl: "http://127.0.0.1:" + address.port + "/v1",
        api: "openai-completions",
        models: [
          { id: "first", name: "first", contextWindow: 32000, maxTokens: 128 },
        ],
      },
    },
  });
  writeFileSync(
    join(f.dir, "pi"),
    "#!/bin/sh\nexec " + binary + ' --offline "$@"\n',
    { mode: 0o700 },
  );
  writeFileSync(
    join(f.dir, "config/delegation.yaml"),
    "assignments:\n  code: {scope: Verify a local edit, executor: worker}\n",
  );
  writeFileSync(
    join(f.cwd, "check.mjs"),
    `import {test} from "node:test";
import assert from "node:assert/strict";
import {quantity} from "./candidate.mjs";
test("positive", () => assert.equal(quantity(3), 3));
test("zero", () => assert.equal(quantity(0), 0));
test("negative case", () => assert.throws(() => quantity(-1), RangeError));`,
  );
  writeFileSync(join(f.cwd, "existing"), "untouched");
  await f.restart();
  run = (await f.follow("bad-resume")).runId;
  await f.until(
    () => requests === 2 && existsSync(join(f.cwd, "candidate.mjs")),
  );
  await f.restart();
  const done = await f.until((s) =>
    ["completed", "failed", "waiting", "uncertain"].includes(
      s.runs.find((r: any) => r.id === run)?.status,
    ),
  );
  const parent = done.runs.find((r: any) => r.id === run);
  const jobs = done.runs.filter((r: any) => r.parent === run);
  assert.equal(
    jobs.length,
    2,
    JSON.stringify(
      jobs.map((r: any) => [
        r.status,
        r.issue,
        r.interruption?.eligible,
        r.result,
      ]),
    ),
  );
  const [first, last] = jobs;
  assert.equal(first.issue, "timeout");
  assert.equal(first.interruption.eligible, true);
  assert.equal(last.resumeFrom.job, first.id);
  assert.equal(first.executorSession, last.executorSession);
  assert.equal(parent.status, "completed");
  assert.equal(last.status, "completed", last.result);
  assert.equal(calls(f.cwd).length, 3);
  assert.equal(requests, 4);
  assert(resumed, "Pi did not retain the earlier tool result");
  assert(checked, "Pi did not see the test result");
  assert.equal(
    readFileSync(join(f.cwd, "candidate.mjs"), "utf8"),
    implementation + "\n",
  );
  assert.equal(readFileSync(join(f.cwd, "checks"), "utf8"), "validated\n");
  assert.equal(readFileSync(join(f.cwd, "existing"), "utf8"), "untouched");
  assert.equal(
    readdirSync(join(profile, "sessions")).filter((name) =>
      name.endsWith(".jsonl"),
    ).length,
    1,
  );
  console.log(
    "PASS: Pi " +
      version +
      " resumed after a timeout and restart with one edit, one validation, two reviews and four loopback requests.",
  );
} finally {
  if (run) {
    await f.api("runs/" + run + "/cancel", {}).catch(() => {});
    for (let n = 0; n < 60; n++) {
      const s = await f.api().catch(() => null);
      if (!s?.runs.some((r: any) => r.status === "running")) break;
      await wait(100);
    }
  }
  server.closeAllConnections();
  server.close();
  await f.close();
}
