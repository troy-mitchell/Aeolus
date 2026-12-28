import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parse, stringify } from "smol-toml";
import type { Spec } from "../../../contracts/architect.ts";
import { expandHome, type Config } from "../../../core/config.ts";
import { servers } from "../../profiles/index.ts";
import { stdio } from "../../delegation/bridge.ts";

const standard = () => join(homedir(), ".codex");

// The architect has a home of its own. A CODEX_HOME of the daemon could be
// meant for somebody else.
export function codexHome(cfg?: Config) {
  const home = cfg?.architect?.homes?.codex;
  return home === undefined ? standard() : resolve(expandHome(home));
}

// Codex creates its default home, but refuses a missing one with a name.
export const codexEnv = (home = standard()) => ({
  CODEX_HOME: home === standard() ? undefined : home,
});

// Keep the existing account, provider, trust decisions and session location.
// A project worker must not register a user's hooks, MCP servers or plugins.
function clientConfig(file: string) {
  try {
    const config = parse(readFileSync(file, "utf8"));
    const keep = [
      "cli_auth_credentials_store",
      "forced_login_method",
      "forced_chatgpt_workspace_id",
      "model",
      "model_provider",
      "model_providers",
      "openai_base_url",
      "chatgpt_base_url",
      "projects",
      "sqlite_home",
    ];
    const entries = Object.entries(config).filter(([name]) =>
      keep.includes(name),
    );
    const hooks = config.hooks;
    if (hooks && typeof hooks === "object" && "state" in hooks)
      entries.push(["hooks", { state: hooks.state }]);
    return stringify(Object.fromEntries(entries));
  } catch {
    throw Error("Cannot isolate Codex settings. Check the native config.toml.");
  }
}

// Bind only existing personal files. A missing bind target would otherwise
// be created in the real profile. Sessions and login files remain writable.
export function codexLaunch(
  args: string[],
  user = homedir(),
  profile = standard(),
) {
  const mounts: string[] = [],
    files: string[] = [];
  function replace(path: string, contents?: () => string) {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return;
    if (contents && stat.isFile()) {
      mounts.push("--ro-bind-data", String(3 + files.length), path);
      files.push(contents());
    } else if (!contents && stat.isDirectory()) mounts.push("--tmpfs", path);
    else throw Error("Unsupported personal Codex profile entry: " + path);
  }
  const file = join(profile, "config.toml");
  replace(file, () => clientConfig(file));
  replace(join(profile, "hooks.json"), () => '{"hooks":{}}');
  for (const name of ["AGENTS.md", "AGENTS.override.md"])
    replace(join(profile, name), () => "");
  for (const name of [
    "skills",
    "plugins",
    "hooks",
    "agents",
    "rules",
    "memories",
  ])
    replace(join(profile, name));
  replace(join(user, ".agents/skills"));
  const env = codexEnv(profile);
  if (!mounts.length) return { bin: "codex", args, env };
  return {
    bin: "/usr/bin/bwrap",
    env,
    args: [
      "--die-with-parent",
      "--dev-bind",
      "/",
      "/",
      ...mounts,
      "--",
      "codex",
      ...args,
    ],
    files,
  };
}

// Use the private app-server stream for server definitions, including
// environment values and HTTP headers. Do not serialize them into argv.
export function threadConfig(spec: Spec) {
  if (!spec.work?.mcp) return;
  const mcp_servers: Record<string, unknown> = Object.create(null);
  for (const [name, entry] of Object.entries(servers(spec.work.mcp))) {
    mcp_servers[name] =
      "command" in entry
        ? { command: entry.command, args: entry.args, env: entry.env }
        : { url: entry.url, http_headers: entry.headers };
  }
  if (spec.tool) mcp_servers.aeolus = { ...stdio(spec.tool), required: true };
  return { mcp_servers };
}
