// Installed project clients and real worker sockets. No account or external
// provider is needed. Run only in a disposable, loopback-only namespace.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { createConnection } from "node:net";
import { tmpdir, networkInterfaces } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { runWorker } from "../src/control/worker.ts";
import type { Outcome } from "../src/contracts/architect.ts";
import { reply } from "./replies.ts";

assert(
  Object.values(networkInterfaces())
    .flat()
    .every((address) => address?.internal),
  "Run with loopback as the only network interface",
);

type Client = "claude" | "codex";
type Mode = "first" | "resume" | "append" | "interrupt" | "review" | "command";
const models = {
  claude: ["claude-opus-5-5", "claude-opus-5-6"],
  codex: ["gpt-5.4", "gpt-5.5"],
};

// The worker can inherit the OS environment directly. Replace its keys
// in place so every child sees the disposable home and fixture endpoint.
function environment(values: NodeJS.ProcessEnv) {
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, values);
}

async function exercise(adapter: Client) {
  const home = mkdtempSync(join(tmpdir(), "aeolus-lifecycle-"));
  const old = { cwd: process.cwd(), env: { ...process.env } };
  const marker = "sample-" + crypto.randomUUID();
  let session: string = crypto.randomUUID();
  let failure: unknown;
  let respond: (res: ServerResponse, body: any) => Promise<void>;
  let number = 0;
  const server = createServer(async (req, res) => {
    const path = adapter === "claude" ? "/v1/messages" : "/v1/responses";
    if (req.method !== "POST" || req.url?.split("?")[0] !== path) {
      res.writeHead(404).end();
      return;
    }
    try {
      let body = "";
      for await (const part of req) body += part;
      await respond(res, JSON.parse(body));
    } catch (error) {
      failure ??= error;
      res.writeHead(400).end();
    }
  });

  async function turn(mode: Mode) {
    const resume = mode !== "first";
    const model = models[adapter][resume ? 1 : 0];
    const base = join(home, mode);
    const commandId = crypto.randomUUID();
    const added = crypto.randomUUID();
    const helper = "Check local sample " + mode;
    const extra = "Revise sample " + mode;
    let parents = 0,
      children = 0,
      additions = 0;
    const load = (ext: string) => JSON.parse(readFileSync(base + ext, "utf8"));
    const counts = () => {
      const frames = readFileSync(base + ".activity", "utf8");
      assert.doesNotMatch(
        frames,
        /release-command|sample-output|toolu_|local_bash/,
      );
      return frames
        .trim()
        .split("\n")
        .flatMap((line) => {
          const event = JSON.parse(line);
          assert.notEqual(event.kind, "subagent.update");
          return event.kind === "background.commands"
            ? [event.backgroundCommands]
            : [];
        });
    };
    async function receipt(id: string) {
      const until = Date.now() + 10000;
      while (
        !existsSync(base + ".inputs") ||
        load(".inputs")[id] !== "completed"
      ) {
        assert(
          !existsSync(base + ".done") && Date.now() < until,
          "Missing input receipt",
        );
        await delay(10);
      }
    }
    async function append() {
      assert.equal(++additions, 1);
      await receipt(commandId);
      assert(!existsSync(base + ".closed"));
      const socket = createConnection(base + ".sock");
      await once(socket, "connect");
      socket.end(
        JSON.stringify({
          commandId: added,
          prompt: extra,
          mode: mode === "append" ? undefined : "interrupt",
        }) + "\n",
      );
      await once(socket, "close");
    }
    respond = async (res, body) => {
      const index = ++number;
      const send = (text: string) => reply(res, adapter, body, index, text);
      if (
        adapter === "claude" &&
        body.messages[0]?.content?.some?.((p: any) => p.text === helper)
      ) {
        assert.equal(++children, 1);
        await receipt(commandId);
        if (mode !== "review") await append();
        if (mode === "interrupt") return;
        if (mode === "append") await receipt(added);
        send("Check done");
        return;
      }
      const history = JSON.stringify(body.messages ?? body.input);
      assert.equal(body.model, model);
      if (resume) assert(history.includes(marker), "Lost first response");
      parents++;
      if (mode === "first") return send(marker);
      if (mode === "resume") return send("Model changed");
      if (mode === "command") {
        if (parents === 1)
          return reply(res, adapter, body, index, "", {
            name: "Bash",
            native: true,
            args: {
              description: "Check sample",
              command:
                "while test ! -e release-command; do sleep 0.05; done; printf sample-output",
              run_in_background: true,
            },
          });
        if (parents === 2) return send("One command still running");
        if (parents === 3) {
          assert(history.includes(extra));
          return send("Correction received");
        }
        assert.equal(parents, 4);
        assert(existsSync(join(home, "release-command")));
        return send("Verified");
      }
      if (parents === 1) {
        reply(res, adapter, body, index, "", {
          name: "Agent",
          native: true,
          args: {
            description: "Check sample",
            prompt: helper,
            subagent_type: "general-purpose",
            run_in_background: true,
          },
        });
      } else if (parents === 2) send("One check still running");
      else if (mode === "review" && parents === 3) await append();
      else {
        assert(history.includes(extra));
        send(
          mode === "append" && parents === 3
            ? "Extra input received"
            : "Verified",
        );
      }
    };
    const worker = runWorker(base, {
      adapter,
      session,
      resume,
      model,
      commandId,
      delegation: false,
      prompt: "Synthetic example " + mode,
      timeoutMs: 30000,
    });
    if (mode === "command") {
      try {
        await receipt(commandId);
        assert(!existsSync(base + ".closed"));
        assert(existsSync(base + ".sock"));
        assert(!existsSync(base + ".done"));
        assert.deepEqual(counts(), [1]);
        assert.equal(load(".interim").text, "One command still running");
        await append();
        await receipt(added);
      } finally {
        writeFileSync(join(home, "release-command"), "ok");
        await worker;
      }
    } else await worker;
    if (failure) throw failure;
    const done: Outcome = load(".done");
    assert(!done.error, mode + " failed");
    const background = mode !== "first" && mode !== "resume";
    assert.equal(
      done.result,
      mode === "first" ? marker : background ? "Verified" : "Model changed",
    );
    assert(!existsSync(base + ".sock"));
    assert.equal(load(".inputs")[commandId], "completed");
    if (adapter === "codex") {
      assert(done.nativeSession);
      if (resume) assert.equal(done.nativeSession, session);
      session = done.nativeSession;
    }
    if (mode === "command") {
      assert.equal(parents, 4);
      assert.equal(children, 0);
      assert.deepEqual(counts(), [1, 0]);
      assert.deepEqual(load(".inputs"), {
        [commandId]: "completed",
        [added]: "completed",
      });
      assert.deepEqual(done.replies, [
        { commandIds: [commandId], text: "One command still running" },
        { commandIds: [added], text: "Correction received" },
      ]);
      return;
    }
    assert.equal(parents, background ? (mode === "interrupt" ? 3 : 4) : 1);
    assert.equal(children, background ? 1 : 0);
    if (!background) return;
    assert.deepEqual(load(".inputs"), {
      [commandId]: "completed",
      [added]: "completed",
    });
    const rows = readFileSync(base + ".activity", "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).subagent)
      .filter(Boolean);
    assert.equal(
      rows.at(-1)?.status,
      mode === "interrupt" ? "stopped" : "completed",
    );
    assert.deepEqual(
      done.replies?.map((r) => r.commandIds),
      mode === "append" ? [[commandId], [added]] : [[commandId]],
    );
    if (mode !== "append") assert.deepEqual(done.commandIds, [added]);
  }

  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address !== "string");
    const url = "http://127.0.0.1:" + address.port;
    process.chdir(home);
    environment({
      HOME: home,
      PATH: old.env.PATH,
      CODEX_HOME: home,
      CLAUDE_CONFIG_DIR: home,
      IS_SANDBOX: "1",
      ANTHROPIC_API_KEY: "fixture",
      ANTHROPIC_BASE_URL: url,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    });
    if (adapter === "codex")
      writeFileSync(
        join(home, "config.toml"),
        [
          'model_provider="fixture"',
          "[model_providers.fixture]",
          'name="Local fixture"',
          'base_url="' + url + '/v1"',
          'wire_api="responses"',
          "requires_openai_auth=false",
          "supports_websockets=false",
        ].join("\n"),
      );
    const version = spawnSync(adapter, ["--version"], {
      encoding: "utf8",
      timeout: 10000,
    });
    assert.equal(version.status, 0, "Install " + adapter + " on PATH");
    await turn("first");
    await turn("resume");
    console.log(
      version.stdout.trim(),
      "resumed on a new model with prior context",
    );
    if (adapter === "claude") {
      for (const mode of ["append", "interrupt", "review"] as const) {
        await turn(mode);
        console.log("Verified native input during background work:", mode);
      }
      await turn("command");
      console.log(
        "Verified live input during a background command and final review",
      );
    }
  } finally {
    server.close();
    server.closeAllConnections();
    process.chdir(old.cwd);
    environment(old.env);
    rmSync(home, { recursive: true, force: true });
  }
}

await exercise("claude");
await exercise("codex");
