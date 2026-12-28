import type { Config } from "../../core/config.ts";
import { installed } from "../../core/commands.ts";
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import type {
  ExecutorConfig,
  ExecutorModule,
  ExecutorTarget,
} from "../../contracts/executor.ts";
import { pi } from "./pi/index.ts";
import { codex } from "./codex/index.ts";

const command: ExecutorModule = {
  id: "command",
  resumable: false,
  validate(o) {
    if (
      typeof o.command !== "string" ||
      !isAbsolute(o.command) ||
      !Array.isArray(o.args) ||
      !o.args.every((x) => typeof x === "string") ||
      Object.keys(o).some((k) => !["adapter", "command", "args"].includes(k))
    )
      throw Error(
        "An executor needs an absolute command path and an argument array",
      );
  },
  localIssue(_, options) {
    if (!installed(options.command as string)) return "missing";
  },
  launch(o) {
    return { command: o.command as string, args: o.args as string[] };
  },
};

// The catalog contains code-owned modules only. User aliases are data.
export class Executors {
  private modules = new Map<string, ExecutorModule>();
  constructor(modules: ExecutorModule[] = [command, pi, codex]) {
    for (const m of modules) {
      if (this.modules.has(m.id)) throw Error("Duplicate executor adapter");
      this.modules.set(m.id, m);
    }
  }
  // Older daemons compare this value to the ordinary fingerprint at
  // launch. A queued recovery must fail that comparison until its extra
  // checks have passed, including after a quota or selector wait.
  queuedBinding(binding: string, recovery: unknown) {
    return recovery ? "interrupted-v1:" + binding : binding;
  }
  binding(
    alias: string,
    options: ExecutorConfig,
    home: string,
    target?: ExecutorTarget,
  ) {
    const adapter = this.get(options);
    if (target) {
      if (!adapter.validateModel)
        throw Error("Executor does not support model selection");
      adapter.validateModel(target.modelId, target.effort);
    }
    const fingerprint = adapter.fingerprint?.(alias, home, target, options);
    // Keep the exact pre-routing tuple for existing fixed sessions.
    const parts: unknown[] = [alias, options, fingerprint];
    if (target)
      parts.push(target.platform, target.model, target.modelId, target.account);
    if (target?.effort !== undefined) parts.push(target.effort);
    return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  }
  // The alias can have left the settings since the session ended. Every
  // adapter finds only its own private log.
  forget(alias: string, home: string, session: string, remove: boolean) {
    if (!/^[\w-]+$/.test(alias)) throw Error("Invalid executor name");
    for (const m of this.modules.values())
      m.forget?.(alias, home, session, remove);
  }
  get(options: ExecutorConfig) {
    const m = this.modules.get(options.adapter ?? "command");
    if (!m) throw Error("Unknown executor adapter");
    m.validate(options);
    return m;
  }
}
export const executors = new Executors();

export function executorIssue(
  cfg: Config,
  alias: string,
  routed: boolean,
  state: string,
) {
  const options = Object.hasOwn(cfg.executors, alias)
    ? cfg.executors[alias]
    : undefined;
  if (!options) return "unconfigured" as const;
  return executors.get(options).localIssue?.(alias, options, state, routed);
}
