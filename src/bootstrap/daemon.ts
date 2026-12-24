import { chmodSync, unlinkSync, lstatSync } from "node:fs";
import { once } from "node:events";
import { socket, type Config } from "../core/config.ts";
import { Store } from "../core/db.ts";
import { Dispatcher } from "../control/dispatcher.ts";
import { defaults } from "../contracts/parallel.ts";
import * as sessions from "../modules/sessions/index.ts";
import * as recovery from "../modules/recovery/index.ts";
import { Architects } from "../modules/architects/index.ts";
import { api } from "../server/http.ts";
import { service, mount, type Service } from "./services.ts";

type Services = {
  storage: Store;
  architects: Architects;
  sessions: typeof sessions;
  recovery: typeof recovery;
  dispatcher: Dispatcher;
  quota: NonNullable<Dispatcher["quotas"]>;
  handoff: NonNullable<Dispatcher["handoffs"]>;
  delegation: NonNullable<Dispatcher["collaboration"]>;
  executorRouting: NonNullable<Dispatcher["routing"]>;
  models: import("../modules/models/index.ts").ModelService;
  inspection: ReturnType<
    typeof import("../modules/models/index.ts").createInspectionService
  >;
  mainstage: NonNullable<Dispatcher["stage"]>;
  transport: { close(): void };
};

function define<N extends keyof Services, K extends keyof Services>(
  name: N,
  needs: K[],
  create: (deps: Pick<Services, K>) => Services[N] | Promise<Services[N]>,
  options: { optional?: boolean; stop?: (value: Services[N]) => void } = {},
) {
  return service<Services, K>(name, needs, create, {
    optional: options.optional,
    stop: options.stop && ((value) => options.stop!(value as Services[N])),
  });
}

export function daemonServices(cfg: Config): Service[] {
  const services = [
    define("storage", [], () => new Store(), {
      stop: (db) => {
        db.db.prepare("DELETE FROM owner WHERE pid=?").run(process.pid);
        db.db.close();
      },
    }),
    define("architects", [], () => new Architects()),
    define("sessions", [], () => ({ ...sessions })),
    define("recovery", ["sessions"], () => ({ ...recovery })),
    define(
      "dispatcher",
      ["storage", "architects", "sessions", "recovery"],
      (deps) =>
        new Dispatcher(
          deps.storage,
          cfg,
          deps.architects,
          deps.sessions,
          deps.recovery,
        ),
      {
        stop: async (dispatcher) => {
          await dispatcher.deletions.shutdown();
          await dispatcher.scratch.shutdown();
        },
      },
    ),
  ];
  if (cfg.modules?.quota?.enabled !== false) {
    services.push(
      define(
        "quota",
        ["dispatcher", "storage", "architects"],
        async ({ dispatcher, storage, architects }) => {
          const { Quotas } = await import("../modules/quota/index.ts");
          const active = (adapter: string) =>
            storage
              .active()
              .some(
                (r) =>
                  !r.parent &&
                  r.status === "running" &&
                  storage.subject(r.subject).adapter === adapter,
              );
          return (dispatcher.quotas = new Quotas(active, architects, storage));
        },
        { optional: true, stop: (quota) => quota.stop() },
      ),
    );
    if (cfg.architect.autoHandoff)
      services.push(
        define(
          "handoff",
          ["dispatcher", "quota", "architects"],
          async ({ dispatcher, architects }) => {
            const { Handoffs } = await import("../modules/handoff/index.ts");
            return (dispatcher.handoffs = new Handoffs(architects));
          },
          { optional: true, stop: (handoff) => handoff.scans.stop() },
        ),
      );
  }
  if (cfg.modules?.delegation?.enabled !== false)
    services.push(
      define(
        "delegation",
        ["dispatcher", "sessions"],
        async ({ dispatcher }) => {
          const { collaboration } =
            await import("../modules/delegation/index.ts");
          return (dispatcher.collaboration = collaboration);
        },
        { optional: true },
      ),
      define(
        "executorRouting",
        ["dispatcher", "storage", "delegation"],
        async ({ dispatcher, storage }) => {
          const { ExecutorRouting } =
            await import("../modules/executor-routing/index.ts");
          const { loadPolicy } =
            await import("../modules/delegation/policy.ts");
          const { policy, routing } = loadPolicy(cfg);
          dispatcher.limits = policy.concurrency ?? defaults;
          return (dispatcher.routing = new ExecutorRouting(
            storage,
            cfg,
            routing,
          ));
        },
        { optional: true, stop: (routing) => routing.stop() },
      ),
      // Keep diagnostic calls independent of console inference and its deadline.
      define(
        "inspection",
        ["dispatcher", "storage", "architects", "delegation"],
        async ({ dispatcher, storage, architects }) => {
          const { createInspectionService } =
            await import("../modules/models/index.ts");
          const { inspector } =
            await import("../modules/supervision/inspect.ts");
          const models = createInspectionService();
          const { adviser } = await import("../modules/supervision/adviser.ts");
          dispatcher.supervisor.directions.client = adviser(
            storage,
            cfg,
            architects,
            models,
            (id, group) => dispatcher.quotas?.blocked(id, group) ?? false,
          );
          dispatcher.supervisor.inspect = inspector(
            storage,
            cfg,
            architects,
            models,
            Date.now,
            (id, group) => dispatcher.quotas?.blocked(id, group) ?? false,
          );
          return models;
        },
        { optional: true, stop: (models) => models.stop() },
      ),
    );
  if (cfg.modules?.mainstage?.enabled !== false)
    services.push(
      define(
        "models",
        [],
        async () =>
          (await import("../modules/models/index.ts")).createModelService(),
        { optional: true, stop: (models) => models.stop() },
      ),
      define(
        "mainstage",
        ["dispatcher", "storage", "models", "architects"],
        async ({ dispatcher, storage, models, architects }) => {
          const { MainStage } = await import("../modules/mainstage/queue.ts");
          return (dispatcher.stage = new MainStage(
            storage,
            cfg,
            (path, b) => dispatcher.action(path, b, true),
            models,
            architects,
            dispatcher.archive,
          ));
        },
        { optional: true, stop: (stage) => stage.stop() },
      ),
    );
  // Publish the socket only after all configured extensions have had a chance to start.
  services.push(
    define(
      "transport",
      ["dispatcher"],
      async ({ dispatcher }) => {
        if (lstatSync(socket, { throwIfNoEntry: false })?.isSocket())
          unlinkSync(socket);
        let web: ({ close(): void } & import("../contracts/environment.ts").WebListener) | undefined;
        const server = api(dispatcher, () => web);
        dispatcher.tick();
        try {
          if (cfg.web?.enabled)
            web = await (
              await import("../server/web.ts")
            ).startWeb(dispatcher, cfg.web.listen);
          server.listen(socket);
          await once(server, "listening");
          chmodSync(socket, 0o600);
        } catch (error) {
          web?.close();
          server.close();
          server.closeAllConnections();
          throw error;
        }
        const timer = setInterval(() => dispatcher.tick(), 180);
        return {
          close() {
            web?.close();
            clearInterval(timer);
            dispatcher.worktrees.dispose();
            dispatcher.supervisor.dispose();
            server.close();
            server.closeAllConnections();
          },
        };
      },
      { stop: (transport) => transport.close() },
    ),
  );
  return services;
}
export const startDaemon = (cfg: Config) => mount(daemonServices(cfg));
