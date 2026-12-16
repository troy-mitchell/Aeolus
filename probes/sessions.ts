// Exercise the installed clients against a local server with a disposable home.
// All prompts and replies are synthetic. Nothing is read from a personal profile.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { reply } from "./replies.ts";

process.umask(0o077);
const root = mkdtempSync(join(tmpdir(), "aeolus-resume-"));
const cwd = join(root, "sample_app");
const home = join(root, "state");
const profile = join(root, ".codex");
const requests: string[] = [];
const server = createServer(async (req, res) => {
  if (!/^\/v1\/(messages|responses)\b/.test(req.url!)) {
    res.writeHead(404).end();
    return;
  }
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const data = JSON.parse(raw);
  requests.push(raw);
  reply(
    res,
    data.messages ? "claude" : "codex",
    data,
    requests.length,
    "Synthetic finding " + requests.length,
  );
});
async function run(bin: string, ...args: string[]) {
  const child = spawn(bin, args, {
    cwd,
    timeout: 18000,
    killSignal: "SIGKILL",
    stdio: "ignore",
  });
  const [code] = await once(child, "close");
  assert.equal(code, 0, bin + " could not create a local test session");
}
try {
  for (const p of [cwd, profile, join(root, ".claude"), join(home, "workers")])
    mkdirSync(p, { recursive: true });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const url = "http://127.0.0.1:" + address.port;
  const path = process.env.PATH;
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, {
    PATH: path,
    HOME: root,
    // A fresh client profile can start a background Git fetch. Keep
    // remote helpers out of the disposable worker's process group.
    GIT_ALLOW_PROTOCOL: "file",
    AEOLUS_HOME: home,
    CLAUDE_CONFIG_DIR: join(root, ".claude"),
    ANTHROPIC_BASE_URL: url,
    ANTHROPIC_API_KEY: "fixture",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
    CODEX_HOME: profile,
  });
  writeFileSync(
    join(profile, "config.toml"),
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
  const { Store } = await import("../src/core/db.ts");
  const { loadModels } = await import("../src/core/models.ts");
  const { ModelService } = await import("../src/modules/models/index.ts");
  const { Architects } = await import("../src/modules/architects/index.ts");
  const { Dispatcher } = await import("../src/control/dispatcher.ts");
  const { MainStage } = await import("../src/modules/mainstage/queue.ts");
  const catalog = new Architects();
  const db = new Store();
  try {
    for (const adapter of ["claude", "codex"]) {
      const before = requests.length;
      const original = "Test the " + adapter + " parser";
      const direct = "Continue the investigation of the QVZ519 counter";
      const followUp = "Check the QVZ519 counter again";
      if (adapter === "claude") await run("claude", "-p", original);
      else await run("codex", "exec", "--skip-git-repo-check", original);
      assert.equal(requests.length, before + 1);
      const cfg = {
        dir: root,
        architect: { adapter, enabled: [adapter] },
        executors: {},
        timeoutMs: 16000,
        models: loadModels(root, {
          fast: { model: "fixture", baseUrl: url + "/v1" },
        }),
      };
      const models = new ModelService(
        new Map([
          [
            "openai-compatible",
            async () => ({
              async infer({ model }, request) {
                if (request.kind === "title")
                  return { model, output: { text: "Parser investigation" } };
                const exchangeId = /exchangeId=([\w-]+)/.exec(
                  request.system,
                )![1];
                if (request.text === followUp) {
                  assert(!request.history.includes(direct));
                  const hints = JSON.parse(request.history.split("\n").at(-1)!);
                  const matches = hints.candidates.filter(
                    (c: { terms?: string[] }) => c.terms?.includes("qvz519"),
                  );
                  assert.equal(matches.length, 1);
                  return {
                    model,
                    output: {
                      call: {
                        name: "dispatch_to_subject",
                        arguments: {
                          exchangeId,
                          subjectId: matches[0].subjectId,
                        },
                      },
                    },
                  };
                }
                if (request.text.startsWith("Delete "))
                  return {
                    model,
                    output: {
                      call: {
                        name: "manage_subject",
                        arguments: {
                          exchangeId,
                          operation: "delete",
                          includeNative: true,
                        },
                      },
                    },
                  };
                return {
                  model,
                  output: {
                    call: {
                      name: "find_sessions",
                      arguments: { exchangeId, adapter, cwd },
                    },
                  },
                };
              },
            }),
          ],
        ]),
      );
      const dispatcher = new Dispatcher(
        db,
        cfg,
        catalog,
        await import("../src/modules/sessions/index.ts"),
        await import("../src/modules/recovery/index.ts"),
      );
      const stage = (dispatcher.stage = new MainStage(
        db,
        cfg,
        (url, b) => dispatcher.action(url, b, true),
        models,
        catalog,
      ));
      async function until(ready: () => boolean) {
        for (let i = 0; i < 500; i++) {
          dispatcher.tick();
          if (ready()) return;
          await wait(50);
        }
        throw Error("No expected transition for " + adapter);
      }
      try {
        const find = stage.accept("Find my " + adapter + " session in " + cwd);
        await until(() => !db.pendingExchanges().length);
        const q = db.snapshot().inbox.find((i) => i.source === find.exchangeId);
        assert.equal(q?.kind, "confirmation", q?.text);
        const originalId = q!.text.match(
          /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i,
        )?.[0];
        assert(originalId);
        db.tx(() =>
          dispatcher.action("/v1/inbox/" + q!.id + "/answer", {
            questionId: q!.questionId,
            decision: "approve",
          }),
        );
        await until(() => !db.pendingExchanges().length);
        const subject = db
          .snapshot()
          .subjects.find((s) => s.adapter === adapter);
        assert.equal(
          subject?.session,
          originalId,
          db.snapshot().exchanges.at(-1)?.answer,
        );
        assert.equal(requests.length, before + 1);
        const { runId } = db.tx(() =>
          dispatcher.action("/v1/subjects/" + subject!.id + "/send", {
            text: direct,
          }),
        );
        await until(
          () =>
            db.run(runId!).ended !== undefined ||
            db.run(runId!).status === "uncertain",
        );
        const result = db.run(runId!);
        assert.equal(result.status, "completed", result.result);
        assert.equal(db.subject(subject!.id).session, originalId);
        assert.equal(requests.length, before + 2);
        assert(requests.at(-1)!.includes(original));
        assert(requests.at(-1)!.includes("Synthetic finding " + (before + 1)));
        assert(requests.at(-1)!.includes(direct));
        console.log(
          adapter,
          "resumed original ID with both previous messages and one follow-up",
        );
        const routed = stage.accept(followUp);
        await until(() => !db.pendingExchanges().length);
        const exchange = db
          .snapshot()
          .exchanges.find((x) => x.id === routed.exchangeId)!;
        assert.equal(exchange.subject, subject!.id, exchange.answer);
        const next = exchange.run!;
        await until(
          () =>
            db.run(next).ended !== undefined ||
            db.run(next).status === "uncertain",
        );
        assert.equal(db.run(next).status, "completed", db.run(next).result);
        assert.equal(db.run(next).text, followUp);
        assert.equal(db.subject(subject!.id).session, originalId);
        assert.equal(requests.length, before + 3);
        assert(requests.at(-1)!.includes(direct));
        assert(requests.at(-1)!.includes(followUp));
        console.log(
          adapter,
          "routed from a direct topic to the same native conversation",
        );
        // The disposable profile is the only possible deletion target.
        assert.equal(process.env.HOME, root);
        assert.equal(process.env.CODEX_HOME, profile);
        assert.equal(process.env.CLAUDE_CONFIG_DIR, join(root, ".claude"));
        const removal = stage.accept(
          "Delete " + subject!.id + " and the native session too",
        );
        let current = removal.exchangeId;
        for (let step = 0; step < 2; step++) {
          await until(() => !db.pendingExchanges().length);
          const snapshot = db.snapshot();
          const prompt = snapshot.inbox.find((n) => n.source === current);
          assert.equal(prompt?.kind, "confirmation", prompt?.text);
          if (step)
            assert(
              snapshot.entries
                .find((e) => e.id === prompt!.id)!
                .text.includes(originalId),
            );
          current = db.tx(() =>
            dispatcher.action("/v1/inbox/" + prompt!.id + "/answer", {
              questionId: prompt!.questionId,
              decision: "approve",
            }),
          ).exchangeId!;
        }
        await until(() => !db.pendingExchanges().length);
        assert.equal(
          db.snapshot().subjects.length,
          0,
          db.snapshot().exchanges.at(-1)!.answer,
        );
        const check = await catalog
          .get(adapter)
          .sessions!.find(
            { cfg, cwd, signal: new AbortController().signal },
            originalId,
          );
        assert.deepEqual(check, []);
        assert.equal(requests.length, before + 3);
        console.log(
          adapter,
          "removed only the approved disposable session without another model call",
        );
      } finally {
        stage.stop();
        models.stop();
      }
    }
  } finally {
    db.db.close();
  }
} finally {
  server.close();
  server.closeAllConnections();
  rmSync(root, { recursive: true, force: true });
}
