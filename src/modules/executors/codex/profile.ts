// The user owns one native home for each alias with config.toml and auth.json.
// Aeolus only reads it. A session runs in a home of its own, because Codex
// writes trust decisions, history and shell snapshots next to its settings.
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { parse, stringify, type TomlTable } from "smol-toml";
import type { ExecutorConfig } from "../../../contracts/executor.ts";

// `persistent` keeps a model on a task for longer. It is no intensity.
export const effortLevels = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
];

export function validateModel(id: string, effort?: string) {
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.:/@+-]{0,255}$/.test(id))
    throw Error("Expected an exact Codex model ID");
  if (effort !== undefined && !effortLevels.includes(effort))
    throw Error("Unsupported Codex reasoning effort for " + id);
}

/** Where Aeolus keeps the sessions of an alias, whatever its home is. */
export function stateDirectory(alias: string, state: string) {
  if (!/^[\w-]+$/.test(alias)) throw Error("Invalid executor name");
  return join(state, "executors", "codex", alias);
}

/** The native home of an alias. It never comes from CODEX_HOME. */
export function nativeHome(
  options: ExecutorConfig | undefined,
  alias: string,
  state: string,
) {
  const { home } = options ?? {};
  if (home === undefined) return stateDirectory(alias, state);
  const path =
    typeof home === "string" && /^~(?=\/|$)/.test(home)
      ? join(homedir(), home.slice(1))
      : home;
  if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0"))
    throw Error(
      "A Codex executor home must be an absolute path or start with ~/",
    );
  return resolve(path);
}

function owned(path: string, mask: number, type: "isFile" | "isDirectory") {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat[type]() || stat.uid !== process.getuid?.() || stat.mode & mask)
    throw Error("Use private, owned Codex files: " + path);
  return true;
}

/** Whether the home exists. It throws if others could change it. */
export const homeExists = (home: string) => owned(home, 0o022, "isDirectory");

/** Whether the home has a login. It throws if others could read it. */
export const signedIn = (home: string) =>
  owned(join(home, "auth.json"), 0o077, "isFile");

function settingsText(home: string) {
  try {
    return readFileSync(join(home, "config.toml"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}
const table = (value: unknown): value is TomlTable =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** The provider that the user defined, or nothing for one of Codex itself. */
function customProvider(settings: TomlTable) {
  const { model_provider: name, model_providers: all } = settings;
  if (typeof name !== "string" || !table(all) || !Object.hasOwn(all, name))
    return;
  const provider = all[name];
  return table(provider) ? provider : undefined;
}

/** Whether an assignment can start. Read local files only. */
export function usable(home: string) {
  if (!homeExists(home)) return false;
  const settings = parse(settingsText(home) ?? "");
  if (signedIn(home)) return true;
  const provider = customProvider(settings);
  return !!provider && provider.requires_openai_auth !== true;
}

// Leave the login out. Codex renews it during a task.
export function fingerprint(home: string) {
  try {
    return JSON.stringify([settingsText(home) ?? null]);
  } catch {
    return "unconfigured";
  }
}

/** Names of the environment variables that a custom provider reads. */
export function providerVariables(home: string) {
  const provider = customProvider(parse(settingsText(home) ?? ""));
  return [
    provider?.env_key,
    ...Object.values(
      table(provider?.env_http_headers) ? provider.env_http_headers : {},
    ),
  ].filter((name) => typeof name === "string");
}

/** Create a private directory below the state root. Refuse a link. */
export function privateDirectory(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  owned(path, 0o022, "isDirectory");
  chmodSync(path, 0o700);
}

// Personal extensions. Project work gets the shared MCP servers and skills.
const personal = [
  "apps",
  "hooks",
  "marketplaces",
  "mcp_servers",
  "memories",
  "notify",
  "plugins",
  "skills",
];
// Codex resolves these relative to the home that holds the settings.
const files = ["model_catalog_json", "model_instructions_file"];

/**
 * Give one session a home with a copy of the user's settings and a link to the
 * login, so that a renewed token reaches the original file. Write the copy for
 * every launch, because Codex changes it.
 * @returns Whether every failed request to the provider will be reported.
 */
export function prepareHome(home: string, dir: string, once = false) {
  homeExists(home);
  privateDirectory(dir);
  const settings = parse(settingsText(home) ?? "");
  for (const key of personal) delete settings[key];
  for (const key of files) {
    const path = settings[key];
    if (typeof path === "string" && !path.startsWith("~"))
      settings[key] = resolve(home, path);
  }
  const agents = table(settings.agents) ? settings.agents : {};
  const features = table(settings.features) ? settings.features : {};
  Object.assign(settings, {
    cli_auth_credentials_store: "file",
    // An executor does its assignment itself.
    agents: { ...agents, enabled: false },
    // These are personal too. Codex would also download its collection of
    // plugins, more than 100 MB, into the home of every session.
    features: { ...features, apps: false, plugins: false },
    sqlite_home: dir,
    log_dir: join(dir, "log"),
  });
  const provider = customProvider(settings);
  if (provider) {
    // Codex repeats a failed request on two levels and reports only the outer
    // one. Without the inner one a refusal takes 35 seconds instead of
    // minutes. Codex refuses such a change to its own providers.
    if (once) provider.request_max_retries = provider.stream_max_retries = 0;
    provider.request_max_retries ??= 0;
  }
  const file = join(dir, "config.toml");
  writeFileSync(file + ".tmp", stringify(settings), { mode: 0o600 });
  renameSync(file + ".tmp", file);
  const login = join(dir, "auth.json");
  rmSync(login, { force: true });
  if (signedIn(home)) symlinkSync(join(home, "auth.json"), login);
  return provider?.request_max_retries === 0;
}
