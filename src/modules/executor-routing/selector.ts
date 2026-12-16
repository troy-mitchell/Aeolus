import { z } from "zod";
import { home, type Config } from "../../core/config.ts";
import type { Store, Run } from "../../core/db.ts";
import { executors } from "../executors/index.ts";
import type { Candidate } from "./selection.ts";
import type { Accounts } from "./accounts.ts";
import type { HealthChecks } from "./health.ts";
import { runJsonProgram } from "../../core/program.ts";
import { digest } from "./state.ts";

const answer = z.union([
  z.strictObject({
    action: z.literal("wait"),
    retryAfter: z.int().min(1).max(86400),
  }),
  z.strictObject({
    executor: z.string().min(1),
    model: z.string().min(1).optional(),
    platform: z.string().min(1).optional(),
    reason: z
      .string()
      .trim()
      .min(1)
      .max(160)
      .regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u)
      .optional(),
  }),
]);
type Request = {
  digest: string;
  controller: AbortController;
  result?: z.output<typeof answer> | null;
  finished?: number;
};
type Script = { command: string; timeout: number };
type Services = {
  db: Store;
  cfg: Config;
  accounts: Accounts;
  health: HealthChecks;
};

export class Selectors {
  private requests = new Map<string, Request>();
  private services: Services;
  constructor(services: Services) {
    this.services = services;
  }

  private input(run: Run, choices: Candidate[]) {
    const { db, accounts, health } = this.services;
    const active = db
      .active()
      .filter(
        (r) => r.parent && (r.status === "running" || r.status === "uncertain"),
      );
    const accountIds = new Set(
      choices.flatMap((c) => (c.account ? [c.account] : [])),
    );
    return {
      version: 1,
      category: run.category,
      route: run.executorRoute!.route,
      accounts: Array.from(accountIds, (id) => accounts.view(id)),
      candidates: choices.map((c) => ({
        ...c,
        health: {
          platform: health.view({ platform: c.platform }),
          model: health.view(c),
        },
        inFlight: active.filter(
          (r) =>
            r.executorTarget?.platform === c.platform &&
            r.executorTarget.modelId === c.modelId,
        ).length,
        executorInFlight: active.filter((r) => r.executor === c.executor)
          .length,
      })),
    };
  }

  select(run: Run, script: Script, choices: Candidate[]) {
    const { cfg } = this.services;
    const input = this.input(run, choices);
    // Include private binding identity in the cache key only. Both this
    // snapshot and the candidate list are recomputed at admission.
    const identity = digest([
      input,
      choices.map((c) =>
        executors.binding(c.executor, cfg.executors[c.executor], home, c),
      ),
    ]);
    const current = this.requests.get(run.id);
    if (
      !current ||
      current.digest !== identity ||
      (current.finished !== undefined &&
        Date.now() - current.finished > script.timeout)
    ) {
      this.cancel(run.id);
      const entry: Request = {
        digest: identity,
        controller: new AbortController(),
      };
      this.requests.set(run.id, entry);
      // The caller commits the wait first. Programs run outside the
      // transaction, and completed replies never start work on their own.
      queueMicrotask(() => void this.query(run.id, entry, script, input));
      return;
    }
    if (current.result === undefined) return;
    this.requests.delete(run.id);
    if (!current.result)
      throw Error(
        "Executor selector failed or returned an invalid reply. Review the local program.",
      );
    const result = current.result;
    if ("action" in result)
      return { until: Date.now() + result.retryAfter * 1000 };
    const matched = choices.filter(
      (c) =>
        c.executor === result.executor &&
        (result.platform === undefined || c.platform === result.platform) &&
        (result.model === undefined || c.model === result.model),
    );
    if (matched.length !== 1)
      throw Error("Executor selector must choose exactly one eligible target.");
    return { choice: matched[0], explanation: result.reason };
  }

  private async query(
    run: string,
    entry: Request,
    script: Script,
    input: unknown,
  ) {
    const { db, cfg } = this.services;
    if (!this.current(run, entry)) return;
    try {
      const waiting = db.run(run);
      if (
        waiting.status !== "waiting_quota" ||
        waiting.quotaWait?.selector !== "pending" ||
        waiting.cancel
      ) {
        this.cancel(run);
        return;
      }
      const result = answer.parse(
        await runJsonProgram(
          script.command,
          cfg.dir,
          input,
          script.timeout,
          entry.controller.signal,
        ),
      );
      if (this.current(run, entry)) entry.result = result;
    } catch {
      if (this.current(run, entry)) entry.result = null;
    }
    entry.finished = Date.now();
  }
  private current(run: string, entry: Request) {
    return this.requests.get(run) === entry && !entry.controller.signal.aborted;
  }
  cancel(run: string) {
    this.requests.get(run)?.controller.abort();
    this.requests.delete(run);
  }
  stop() {
    for (const run of this.requests.keys()) this.cancel(run);
  }
}
