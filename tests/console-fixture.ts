// In-process daemon with a scripted fast provider. Never tick project workers.
import { after, type TestContext } from "node:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Exchange } from "../src/core/db.ts";
import type { Notice } from "../src/core/inbox.ts";
import type { Config } from "../src/core/config.ts";
import type { Inference, ModelRequest } from "../src/contracts/model.ts";

const root = mkdtempSync(join(tmpdir(), "aeolus-console-"));
const home = join(root, "private");
process.env.AEOLUS_HOME = home;
process.env.AEOLUS_CONFIG = join(root, "config", "config.json");
export const project = join(root, "project");
mkdirSync(project);
after(() => rmSync(root, { recursive: true, force: true }));
if ((await import("../src/core/config.ts")).home !== home)
  throw Error("Expected isolated state");
const { Store } = await import("../src/core/db.ts");
const { ModelService } = await import("../src/modules/models/index.ts");
const { MainStage } = await import("../src/modules/mainstage/queue.ts");
const { loadModels } = await import("../src/core/models.ts");
const { testDispatcher } = await import("./runtime.ts");

export function consoleFixture(
  t: TestContext,
  reply: (
    request: ModelRequest,
    exchangeId: string,
  ) => Inference | Promise<Inference>,
  options: Partial<Config> = {},
) {
  mkdirSync(home);
  const cfg: Config = {
    dir: root,
    architect: { adapter: "claude" },
    executors: {},
    models: loadModels(root, {
      fast: { model: "fixture", baseUrl: "http://127.0.0.1:1/v1" },
    }),
    ...options,
  };
  const requests: ModelRequest[] = [];
  const models = new ModelService(
    new Map([
      [
        "openai-compatible",
        async () => ({
          async infer({ model }, req) {
            requests.push(req);
            const exchangeId =
              /exchangeId=([\w-]+)/.exec(req.system)?.[1] ?? "";
            return { model, output: await reply(req, exchangeId) };
          },
        }),
      ],
    ]),
  );
  let db = new Store();
  let dispatcher = testDispatcher(db, cfg);
  function start() {
    return (dispatcher.stage = new MainStage(
      db,
      cfg,
      (url, b) => dispatcher.action(url, b, true),
      models,
      undefined,
      dispatcher.archive,
    ));
  }
  let stage = start();
  function stop() {
    stage.stop();
    db.db.exec("DELETE FROM owner");
    db.db.close();
  }
  t.after(() => {
    models.stop();
    stop();
    rmSync(home, { recursive: true, force: true });
  });
  function restart() {
    stop();
    db = new Store();
    dispatcher = testDispatcher(db, cfg);
    stage = start();
  }
  async function done(id: string) {
    stage.tick();
    for (let n = 0; n < 600; n++) {
      const x = db.get<Exchange>("exchanges", id);
      if (x.status === "done") return x;
      await delay(10);
    }
    throw Error("Unfinished console request");
  }
  const ask = (text: string) => done(stage.accept(text).exchangeId);
  function answer(
    item: Pick<Notice, "id" | "questionId">,
    body: Record<string, unknown>,
  ) {
    return db.tx(() =>
      dispatcher.action("/v1/inbox/" + item.id + "/answer", {
        questionId: item.questionId,
        ...body,
      }),
    );
  }
  return {
    cfg,
    requests,
    get db() {
      return db;
    },
    get stage() {
      return stage;
    },
    get dispatcher() {
      return dispatcher;
    },
    restart,
    ask,
    answer,
    done,
  };
}
export const call = (name: string, args: object): Inference => ({
  call: { name, arguments: args },
});
