import type {
  ExecutorTarget,
  ExecutorObservation,
  Admission,
} from "../../contracts/executor.ts";
import type { Store } from "../../core/db.ts";
import type { HealthPolicy, RoutingConfig } from "./config.ts";
import { readState, saveState, digest } from "./state.ts";

export type Source = { platform: string; modelId?: string };
type Sample = { at: number; failed: boolean };
type Health = {
  phase: "healthy" | "unhealthy" | "recovering";
  generation: number;
  samples: Sample[];
  successes: number;
  lastAt?: number;
  failedModel?: string;
  next?: number;
  trial?: { id: string; run: string } | { id: string; deadline: number };
  block?: { reason: "throttled" | "authentication" | "quota"; until: number };
};

function scopes(target: ExecutorTarget) {
  return [
    { platform: target.platform },
    { platform: target.platform, modelId: target.modelId },
  ];
}
function initial(): Health {
  return { phase: "healthy", generation: 0, samples: [], successes: 0 };
}

function threshold(samples: Sample[], policy: HealthPolicy) {
  const f = policy.failures;
  const recent = samples.slice(-f.samples);
  return (
    (samples.length >= f.consecutive &&
      samples.slice(-f.consecutive).every((s) => s.failed)) ||
    (recent.length >= f.minimumSamples &&
      recent.filter((s) => s.failed).length >= f.threshold)
  );
}

export class HealthChecks {
  private db: Store;
  private platforms: RoutingConfig["platforms"];
  private prefix: Record<string, string>;

  constructor(
    db: Store,
    platforms: RoutingConfig["platforms"],
    profiles: Record<string, string> = {},
  ) {
    this.db = db;
    this.platforms = platforms;
    this.prefix = Object.fromEntries(
      Object.entries(platforms).map(([id, p]) => [
        id,
        "health:" + digest([id, p.executor, p.account, profiles[id]]) + ":",
      ]),
    );
  }

  private key(source: Source) {
    return this.prefix[source.platform] + (source.modelId ?? "");
  }
  private read(source: Source) {
    return readState<Health>(this.db, this.key(source)) ?? initial();
  }
  view(source: Source, now = Date.now()) {
    const state = this.read(source);
    const block =
      state.block && state.block.until > now ? state.block : undefined;
    const due = Math.max(state.next ?? 0, block?.until ?? 0);
    const task =
      this.platforms[source.platform].health.recovery.mode === "task";
    const eligible =
      !block &&
      (state.phase === "healthy" || (task && due <= now && !state.trial));
    return {
      phase: state.phase,
      eligible,
      trial: !!state.trial,
      successes: state.successes,
      lastAt: state.lastAt,
      blocked: block?.reason,
      next: due > now ? due : undefined,
    };
  }
  allowed(target: ExecutorTarget, now = Date.now()) {
    return scopes(target).every((s) => this.view(s, now).eligible);
  }
  outage(platform: string, model: string, now = Date.now()) {
    const models = this.platforms[platform].models;
    if (!Object.hasOwn(models, model)) return false;
    return (
      this.view({ platform }, now).phase !== "healthy" ||
      this.view({ platform, modelId: models[model] }, now).phase !== "healthy"
    );
  }

  begin(
    target: ExecutorTarget,
    run: string,
    attempt: string,
    now = Date.now(),
  ): Admission {
    if (!this.allowed(target, now)) throw Error("Executor health changed");
    const ticket: Admission = { attempt, platform: 0, model: 0, trial: false };
    for (const source of scopes(target)) {
      const state = this.read(source);
      ticket[source.modelId ? "model" : "platform"] = state.generation;
      if (state.phase === "healthy") continue;
      state.trial = { id: attempt, run };
      state.phase = "recovering";
      saveState(this.db, this.key(source), state);
      ticket.trial = true;
    }
    return ticket;
  }

  private record(
    source: Source,
    state: Health,
    outcome: ExecutorObservation | undefined,
    modelId: string,
    now: number,
  ) {
    const policy = this.platforms[source.platform].health;
    const kind = outcome?.kind;
    const failure = kind === (source.modelId ? "model" : "platform");
    const trial = state.trial;
    state.trial = undefined;
    // Rate limits and account restrictions pause admission independently
    // of the service failure window. They cannot activate emergency credit.
    if (
      !source.modelId &&
      (kind === "authentication" ||
        kind === "quota" ||
        kind === "throttled" ||
        (outcome?.retryAt !== undefined &&
          outcome.retryAt > now &&
          kind === "platform"))
    ) {
      const reason = kind === "platform" ? "throttled" : kind;
      const until =
        outcome?.retryAt && outcome.retryAt > now
          ? outcome.retryAt
          : now + (kind === "throttled" ? 60000 : policy.cooldown);
      if (!state.block || until > state.block.until)
        state.block = { reason, until };
    }
    if (failure || kind === "success") {
      state.lastAt = now;
      if (state.phase === "healthy") {
        const f = policy.failures;
        state.samples = [
          ...state.samples.filter((s) => s.at > now - f.window),
          { at: now, failed: failure },
        ].slice(-Math.max(f.samples, f.consecutive));
        if (failure && threshold(state.samples, policy)) {
          state.phase = "unhealthy";
          state.failedModel = modelId;
          state.next = now + policy.cooldown;
          state.generation++;
        }
      } else if (failure) {
        state.phase = "unhealthy";
        state.next = now + policy.cooldown;
        state.successes = 0;
        state.generation++;
      } else {
        state.successes++;
        if (state.successes >= policy.recovery.consecutiveSuccesses) {
          state = {
            ...initial(),
            generation: state.generation + 1,
            lastAt: now,
          };
        } else {
          state.phase = "recovering";
          state.next = now;
        }
      }
    } else if (trial) {
      // Cancellation, uncertain delivery and missing evidence are neutral.
      // Avoid a hot retry loop on a broken client.
      state.next = now + policy.cooldown;
    }
    if (
      trial &&
      "deadline" in trial &&
      state.phase !== "healthy" &&
      policy.recovery.mode !== "task"
    )
      state.next = Math.max(state.next ?? 0, now + policy.recovery.interval);
    saveState(this.db, this.key(source), state);
  }

  finish(
    target: ExecutorTarget,
    ticket: Admission,
    outcome?: ExecutorObservation,
    now = Date.now(),
  ) {
    for (const source of scopes(target)) {
      const state = this.read(source);
      if (state.generation !== ticket[source.modelId ? "model" : "platform"])
        continue;
      if (state.phase !== "healthy" && state.trial?.id !== ticket.attempt)
        continue;
      this.record(source, state, outcome, target.modelId, now);
    }
  }

  sources() {
    return Object.entries(this.platforms).flatMap(([platform, p]): Source[] => [
      { platform },
      ...Array.from(new Set(Object.values(p.models)), (modelId) => ({
        platform,
        modelId,
      })),
    ]);
  }
  due(source: Source, now: number) {
    const config = this.platforms[source.platform];
    const state = this.read(source);
    if (
      config.health.recovery.mode === "task" ||
      state.phase === "healthy" ||
      state.trial ||
      state.next === undefined ||
      state.next > now ||
      (state.block?.until ?? 0) > now
    )
      return;
    if (
      source.modelId &&
      !this.view({ platform: source.platform }, now).eligible
    )
      return;
    // A process restart clears the in-memory queue, but the old check
    // can still be running on another model until its recorded deadline.
    if (
      Object.values(config.models).some(
        (modelId) => this.read({ platform: source.platform, modelId }).trial,
      )
    )
      return;
    const modelId = source.modelId ?? state.failedModel;
    const model = Object.keys(config.models).find(
      (m) => config.models[m] === modelId,
    );
    if (model && modelId)
      return {
        platform: source.platform,
        model,
        modelId,
        account: config.account,
      };
  }

  claim(source: Source, id: string, now: number, deadline: number) {
    const state = this.read(source);
    state.trial = { id, deadline };
    state.phase = "recovering";
    state.next = now;
    saveState(this.db, this.key(source), state);
  }
  settle(
    source: Source,
    id: string,
    result: ExecutorObservation | undefined,
    now: number,
  ) {
    const state = this.read(source);
    if (state.trial?.id !== id || !("deadline" in state.trial)) return;
    if (now > state.trial.deadline) result = undefined;
    if (result?.kind !== "success") state.successes = 0;
    const modelId = state.failedModel!;
    this.record(source, state, result, modelId, now);
    if (
      source.modelId &&
      result &&
      ["authentication", "quota", "throttled", "platform"].includes(result.kind)
    ) {
      const parent = { platform: source.platform };
      const platform = this.read(parent);
      if (platform.phase === "healthy")
        this.record(parent, platform, result, modelId, now);
    }
  }

  // A manually resolved lost worker has no terminal transport observation.
  // A still-uncertain worker retains the only trial across daemon restarts.
  reconcile(now = Date.now()) {
    for (const source of this.sources()) {
      const state = this.read(source);
      if (!state.trial) continue;
      if ("deadline" in state.trial) {
        if (state.trial.deadline <= now)
          this.settle(source, state.trial.id, undefined, now);
        continue;
      }
      const row = this.db.db
        .prepare(
          "SELECT json_extract(body,'$.status') AS status,json_extract(body,'$.attempt') AS attempt FROM runs WHERE id=?",
        )
        .get(state.trial.run);
      if (
        row?.attempt === state.trial.id &&
        (row.status === "running" || row.status === "uncertain")
      )
        continue;
      this.record(source, state, undefined, state.failedModel!, now);
    }
  }
}
