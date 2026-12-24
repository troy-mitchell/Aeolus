import type { DependencyIssue } from "../../contracts/environment.ts";
import { localIssue, type Client } from "./native/local.ts";
import type {
  ModelInput,
  ModelProvider,
  NativeSettings,
  Inference,
  Thinking,
} from "../../contracts/model.ts";
import type { ModelSettings } from "../../core/models.ts";

type Catalog<S> = ReadonlyMap<string, () => Promise<ModelProvider<S>>>;
export class ModelService<S extends {provider:string;model?:string} = ModelSettings> {
  private readonly providers: Catalog<S>;
  private readonly timeout: number;
  private active = new Set<AbortController>();
  private stopped = false;
  readonly totals = { calls: 0, elapsedMs: 0, input: 0, output: 0, metered: 0 };
  constructor(providers: Catalog<S>, timeout = 60000) {
    this.providers = providers;
    this.timeout = timeout;
  }
  stop() {
    this.stopped = true;
    for (const controller of this.active)
      controller.abort(Error("Console inference stopped"));
  }
  async infer(
    settings: S,
    input: ModelInput,
    signal?: AbortSignal,
  ): Promise<Inference> {
    if (this.stopped) throw Error("Console inference stopped");
    const load = this.providers.get(settings.provider);
    if (!load) throw Error("Unavailable model provider");
    const started = performance.now();
    const controller = new AbortController();
    const abort = () => controller.abort(Error("Console inference cancelled"));
    signal?.throwIfAborted();
    signal?.addEventListener("abort", abort, { once: true });
    this.active.add(controller);
    const timer = setTimeout(
      () => controller.abort(Error("Console inference timed out")),
      this.timeout,
    );
    // A late or broken report changes neither the answer nor its deadline.
    const report = input.kind === "turn" ? input.onThinking : undefined;
    const onThinking =
      report &&
      ((update: Thinking) => {
        if (controller.signal.aborted || !this.active.has(controller)) return;
        try {
          report(update);
        } catch {
          // Nobody can see this turn's thinking now. Its answer still counts.
        }
      });
    const request = {
      ...input,
      ...(onThinking && { onThinking }),
      id: crypto.randomUUID(),
      deadline: Date.now() + this.timeout,
      signal: controller.signal,
    };
    const cancelled = new Promise<never>((_, reject) => {
      controller.signal.addEventListener(
        "abort",
        () => reject(controller.signal.reason),
        { once: true },
      );
    });
    this.totals.calls++;
    try {
      const run = async () => {
        const provider = await load();
        controller.signal.throwIfAborted();
        return provider.infer(settings, request);
      };
      const result = await Promise.race([run(), cancelled]);
      if (!result.model || (settings.model !== undefined && result.model !== settings.model))
        throw Error("Unexpected console model");
      if (result.usage) {
        this.totals.metered++;
        this.totals.input += result.usage.input;
        this.totals.output += result.usage.output;
      }
      return result.output;
    } finally {
      this.totals.elapsedMs += performance.now() - started;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      this.active.delete(controller);
    }
  }
}

const native: Catalog<NativeSettings> = new Map([
  ["codex", async () => (await import("./native/codex.ts")).codex],
  ["claude", async () => (await import("./native/claude.ts")).claude],
]);

export function nativeProviders() {
  return [...native.keys()] as Client[];
}

export function createInspectionService() {
  return new ModelService(native, 120000);
}

export function createModelService() {
  return new ModelService<ModelSettings>(
    new Map<string, () => Promise<ModelProvider>>([
      ...native,
      [
        "openai-compatible",
        async () => (await import("./openai-compatible/index.ts")).pi,
      ],
    ]),
  );
}

// Resolve the same prerequisites as the selected provider without creating
// a sandbox, reading personal login material or contacting a service.
export function modelIssue(settings: ModelSettings): DependencyIssue | undefined {
  const provider = settings.provider;
  if (provider === "codex" || provider === "claude") return localIssue(provider);
  try {
    if (settings.apiKeyEnv && !settings.key()?.trim()) return "credential";
  } catch {
    return "credential";
  }
}
