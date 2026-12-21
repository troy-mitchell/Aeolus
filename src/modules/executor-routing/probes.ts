import { z } from "zod";
import { home, id, type Config } from "../../core/config.ts";
import type { Store } from "../../core/db.ts";
import type {
  ExecutorObservation,
  ExecutorTarget,
} from "../../contracts/executor.ts";
import { executors } from "../executors/index.ts";
import type { RoutingConfig } from "./config.ts";
import type { Source, HealthChecks } from "./health.ts";
import type { Budgets } from "./budgets.ts";
import { runJsonProgram } from "../../core/program.ts";

const reply = z.strictObject({ status: z.enum(["healthy", "unhealthy"]) });

type Services = {
  cfg: Config;
  db: Store;
  config: RoutingConfig;
  health: HealthChecks;
  budgets: Budgets;
  profiles: Record<string, string>;
};
export function profile(cfg: Config, config: RoutingConfig, platform: string) {
  const p = config.platforms[platform];
  const [model, modelId] = Object.entries(p.models)[0];
  return executors.binding(p.executor, cfg.executors[p.executor], home, {
    platform,
    account: p.account,
    model,
    modelId,
  });
}

export class Probes {
  private services: Services;
  private controller = new AbortController();
  private pending = new Map<string, Promise<void>>();
  private enabled: Set<string>;

  constructor(services: Services) {
    this.services = services;
    this.enabled = new Set(
      Object.values(services.config.routes).flatMap((r) => r.priority),
    );
  }

  private async check(
    source: Source,
    target: ExecutorTarget,
  ): Promise<ExecutorObservation | undefined> {
    const { cfg, config } = this.services;
    const p = config.platforms[source.platform];
    const recovery = p.health.recovery;
    const signal = this.controller.signal;
    if (recovery.mode === "script") {
      const result = await runJsonProgram(
        recovery.command,
        cfg.dir,
        {
          version: 1,
          scope: source.modelId ? "model" : "platform",
          ...target,
          executor: p.executor,
        },
        recovery.timeout,
        signal,
      );
      const { status } = reply.parse(result);
      return {
        kind:
          status === "healthy"
            ? "success"
            : source.modelId
              ? "model"
              : "platform",
        rejected: false,
      };
    }
    if (recovery.mode === "inference") {
      const module = executors.get(cfg.executors[p.executor]);
      return module.probe!(
        p.executor, home, target, recovery.timeout, signal, cfg.executors[p.executor],
      );
    }
  }
  tick(now = Date.now()) {
    if (this.controller.signal.aborted) return;
    const { db, health, config, cfg, budgets, profiles } = this.services;
    for (const source of health.sources()) {
      const { platform } = source;
      const p = config.platforms[platform];
      const recovery = p.health.recovery;
      if (
        !this.enabled.has(platform) ||
        recovery.mode === "task" ||
        this.pending.has(platform)
      )
        continue;
      const target = health.due(source, now);
      if (!target || profile(cfg, config, platform) !== profiles[platform])
        continue;
      const budget = recovery.mode === "inference" ? p.budget : undefined;
      const token = id();
      const deadline = now + recovery.timeout;
      const claimed = db.tx(() => {
        if (budget && !budgets.view(budget, false, now).eligible) return false;
        if (budget) budgets.reserve(budget, token, token, false, now, deadline);
        health.claim(source, token, now, deadline);
        return true;
      });
      if (!claimed) continue;
      const pending = this.check(source, target)
        .catch(() => undefined)
        .then((result) => {
          if (this.controller.signal.aborted) return;
          db.tx(() => health.settle(source, token, result, Date.now()));
        })
        .finally(() => this.pending.delete(platform));
      this.pending.set(platform, pending);
    }
  }
  async drain() {
    await Promise.all(this.pending.values());
  }
  stop() {
    this.controller.abort();
  }
}
