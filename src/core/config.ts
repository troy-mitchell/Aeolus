import { isIPv4 } from "node:net";
import { architectIdle } from "../contracts/supervision.ts";
import type { ExecutorConfig as Executor } from "../contracts/executor.ts";
import { executors as catalog } from "../modules/executors/index.ts";
import { loadModels } from "./models.ts";
import { dirname, isAbsolute } from "node:path";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve, join } from "node:path";
import { execFileSync } from "node:child_process";
export const home = resolve(
  process.env.AEOLUS_HOME || join(homedir(), ".local/state/aeolus"),
);
export const socket = join(home, "aeolusd.sock");
export type { Executor };
const switches = ["quota", "mainstage", "delegation"] as const;
export type Priority = "high" | "medium" | "low";
export type Config = {
  web?: { enabled: boolean; listen: string };
  ui?: { language?: "en" | "zh-CN"; messageMarkerColor?: string };
  modules?: Partial<Record<(typeof switches)[number], { enabled: boolean }>>;
  architect: {
    adapter: string;
    model?: string;
    models?: Record<string, string>;
    enabled?: string[];
    autoHandoff?: boolean;
    agentProgressSummaries?: boolean;
    idleTimeout?: string;
    priorities?: Record<string, Priority>;
    efforts?: Record<string, string>;
  };
  timeoutMs?: number;
  contextWindow?: number;
  // Zero keeps every conversation in the list.
  archive?: { afterDays: number };
  models?: ReturnType<typeof loadModels>;
  executors: Record<string, Executor>;
  dir: string;
};
// Resolve each launch independently of the native session's history.
// An omitted model leaves selection to the client, including on resume.
export function architectModel(cfg: Config, adapter: string) {
  const a = cfg.architect;
  if (a?.models && Object.hasOwn(a.models, adapter)) return a.models[adapter];
  return adapter === a?.adapter ? a.model : undefined;
}

export const configFile = () =>
  resolve(
    process.env.AEOLUS_CONFIG || join(homedir(), ".config/aeolus/config.json"),
  );
function adapterSettings(
  settings: unknown,
  enabled: string[] | undefined,
  valid: (value: string) => boolean,
) {
  return (
    settings === undefined ||
    (settings !== null &&
      typeof settings === "object" &&
      !Array.isArray(settings) &&
      Object.entries(settings).every(
        ([key, value]) =>
          /^[a-zA-Z0-9_-]+$/.test(key) &&
          (!enabled || enabled.includes(key)) &&
          typeof value === "string" &&
          valid(value),
      ))
  );
}
export function config(file = configFile()): Config {
  const raw = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  return parseConfig(raw, dirname(file));
}

// Setup validates the complete in-memory candidate before writing any file.
export function parseConfig(raw: any, dir: string): Config {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    Object.keys(raw).some(
      (k) =>
        ![
          "web",
          "ui",
          "architect",
          "modules",
          "executors",
          "models",
          "timeoutMs",
          "rotateAfterTurns",
          "contextWindow",
          "archive",
        ].includes(k),
    )
  )
    throw Error(
      "Unsupported configuration field. See docs/specs/02-capability-hub.md",
    );
  if (
    raw.ui !== undefined &&
    (!raw.ui ||
      typeof raw.ui !== "object" ||
      Array.isArray(raw.ui) ||
      !Object.keys(raw.ui).length ||
      Object.keys(raw.ui).some(
        (key) => !["language", "messageMarkerColor"].includes(key),
      ) ||
      (raw.ui.language !== undefined &&
        !["en", "zh-CN"].includes(raw.ui.language)))
  )
    throw Error("Invalid UI language or setting");
  const marker = raw.ui?.messageMarkerColor;
  if (
    marker !== undefined &&
    (typeof marker !== "string" || !/^#[0-9a-fA-F]{6}$/.test(marker))
  )
    throw Error("Invalid ui.messageMarkerColor. Expected #RRGGBB");
  const web = raw.web;
  if (web !== undefined) {
    const address =
      typeof web?.listen === "string" ? web.listen : "127.0.0.1:8769";
    const [host, port] = address.split(":");
    if (
      typeof web?.enabled !== "boolean" ||
      Object.keys(web).some((k) => !["enabled", "listen"].includes(k)) ||
      (web.listen !== undefined && web.listen !== address) ||
      !isIPv4(host) ||
      !(
        host.startsWith("127.") ||
        (host.startsWith("100.") &&
          +host.split(".")[1] >= 64 &&
          +host.split(".")[1] <= 127)
      ) ||
      !/^[1-9]\d{0,4}$/.test(port) ||
      +port > 65535 ||
      address !== host + ":" + port
    )
      throw Error("Invalid web listener");
  }
  const {
    modules,
    architect = { adapter: "claude" },
    executors = {},
    timeoutMs,
    rotateAfterTurns,
    contextWindow,
  } = raw;
  if (
    typeof architect?.adapter !== "string" ||
    !architect.adapter.trim() ||
    (architect.model !== undefined && typeof architect.model !== "string") ||
    (architect.enabled !== undefined &&
      (!Array.isArray(architect.enabled) ||
        !architect.enabled.includes(architect.adapter) ||
        new Set(architect.enabled).size !== architect.enabled.length)) ||
    (architect.autoHandoff !== undefined &&
      typeof architect.autoHandoff !== "boolean") ||
    (architect.agentProgressSummaries !== undefined &&
      typeof architect.agentProgressSummaries !== "boolean") ||
    !adapterSettings(architect.models, architect.enabled, (value) =>
      /^[a-zA-Z0-9][a-zA-Z0-9._+:/@\[\]-]*$/.test(value),
    ) ||
    !adapterSettings(architect.priorities, architect.enabled, (value) =>
      ["high", "medium", "low"].includes(value),
    ) ||
    !adapterSettings(architect.efforts, architect.enabled, (value) =>
      /^[a-z][a-z0-9_-]*$/.test(value),
    ) ||
    Object.keys(architect).some(
      (k) =>
        ![
          "adapter",
          "model",
          "models",
          "enabled",
          "autoHandoff",
          "agentProgressSummaries",
          "idleTimeout",
          "priorities",
          "efforts",
        ].includes(k),
    )
  )
    throw Error("Invalid architect configuration");
  if (
    architect.model !== undefined &&
    architect.models &&
    Object.hasOwn(architect.models, architect.adapter) &&
    architect.models[architect.adapter] !== architect.model
  )
    throw Error(
      "Conflicting architect.model and architect.models for the default architect",
    );
  architectIdle(architect.idleTimeout);
  if (
    modules !== undefined &&
    (!modules ||
      typeof modules !== "object" ||
      Array.isArray(modules) ||
      Object.keys(modules).some(
        (key) =>
          !switches.some((name) => name === key) ||
          typeof modules[key]?.enabled !== "boolean" ||
          Object.keys(modules[key]).length !== 1,
      ))
  )
    throw Error("Invalid module configuration");
  if (!executors || typeof executors !== "object" || Array.isArray(executors))
    throw Error("Invalid executor configuration");
  for (const [name, e] of Object.entries<Executor>(executors)) {
    if (
      !/^[a-zA-Z0-9_-]+$/.test(name) ||
      !e ||
      typeof e !== "object" ||
      Array.isArray(e)
    )
      throw Error("Invalid executor configuration");
    catalog.get(e);
  }
  for (const n of [timeoutMs, rotateAfterTurns, contextWindow])
    if (n !== undefined && (!Number.isSafeInteger(n) || n < 1))
      throw Error("Configuration values must be positive integers");
  const { archive } = raw;
  if (
    archive !== undefined &&
    (!archive ||
      typeof archive !== "object" ||
      Array.isArray(archive) ||
      Object.keys(archive).some((k) => k !== "afterDays") ||
      !Number.isSafeInteger(archive.afterDays) ||
      archive.afterDays < 0)
  )
    throw Error(
      "Invalid archive configuration. Set archive.afterDays to a whole number of days, or to 0 to turn it off.",
    );
  return {
    dir,
    ui: raw.ui,
    web: web && {
      enabled: web.enabled,
      listen: web.listen ?? "127.0.0.1:8769",
    },
    modules,
    architect,
    executors,
    timeoutMs,
    contextWindow,
    archive,
    models: raw.models === undefined ? undefined : loadModels(dir, raw.models),
  };
}
export { overlaps } from "./workspace.ts";
export function workspace(dir: string) {
  if (typeof dir !== "string") throw Error("Specify a working directory");
  if (dir.startsWith("~/")) dir = join(homedir(), dir.slice(2));
  if (!isAbsolute(dir)) throw Error("Specify an absolute working directory");
  const cwd = realpathSync(dir);
  if (!statSync(cwd).isDirectory()) throw Error("Invalid working directory");
  let key = cwd;
  try {
    key = realpathSync(
      execFileSync("git", ["rev-parse", "--show-toplevel"], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim(),
    );
  } catch {}
  const privateDir = (p: string) =>
    existsSync(p) ? realpathSync(p) : resolve(p);
  const state = privateDir(home);
  if (
    [
      state,
      privateDir(join(homedir(), ".config/aeolus")),
      ...(process.env.AEOLUS_CONFIG ? [privateDir(dirname(configFile()))] : []),
    ].some((p) => cwd === p || cwd.startsWith(p + "/"))
  )
    throw Error("Cannot run in an application data directory");
  return { cwd, key };
}
export const id = () => crypto.randomUUID();
export function identity(pid: number) {
  try {
    const stat = readFileSync("/proc/" + pid + "/stat", "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return fields[0] === "Z" ? undefined : fields[19];
  } catch {
    return undefined;
  }
}

export function alive(process?: { pid?: number; birth?: string }) {
  return (
    !!process?.pid && !!process.birth && identity(process.pid) === process.birth
  );
}

export function childGroupAlive(child?: { pid?: number; birth?: string }) {
  if (!child?.pid || child.pid < 2) return false;
  const current = identity(child.pid);
  if (current) return !child.birth || current === child.birth;
  // A detached CLI can leave the process group running after its leader exits.
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
