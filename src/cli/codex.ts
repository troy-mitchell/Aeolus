import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import { mkdirSync } from "node:fs";
import { installed } from "../core/commands.ts";
import { config, home as state } from "../core/config.ts";
import {
  homeExists,
  nativeHome,
  signedIn,
  usable,
} from "../modules/executors/codex/profile.ts";
import { terminal } from "./setup/prompt.ts";

const usage =
  "usage: aeolus codex login ALIAS [--no-browser|--api-key] | codex status ALIAS [--json]";
const native = {
  "--no-browser": "--device-auth",
  "--api-key": "--with-api-key",
};

// The login has to be in the file that executor sessions link to, whatever
// store the settings name.
function login(home: string, args: string[], options: SpawnSyncOptions) {
  const store = ["-c", 'cli_auth_credentials_store="file"'];
  const { CODEX_SQLITE_HOME, ...env } = process.env;
  const { status } = spawnSync("codex", [...store, "login", ...args], {
    env: { ...env, CODEX_HOME: home },
    ...options,
  });
  return status === 0;
}

/** Sign in with the native client. It creates or replaces auth.json. */
export function signIn(home: string, flag?: string, key?: string) {
  if (!homeExists(home)) mkdirSync(home, { recursive: true, mode: 0o700 });
  const args = flag ? [native[flag as keyof typeof native]] : [];
  const stdin = key === undefined ? "inherit" : "pipe";
  if (
    !login(home, args, { input: key, stdio: [stdin, "inherit", "inherit"] }) ||
    !signedIn(home)
  )
    throw Error("Codex login did not complete.");
}

/** Look without changing anything. Codex would create a missing home. */
export function loginStatus(home: string) {
  if (!homeExists(home)) return "not_logged_in";
  if (signedIn(home))
    return login(home, ["status"], { stdio: "ignore" })
      ? "logged_in"
      : "not_logged_in";
  return usable(home) ? "not_required" : "not_logged_in";
}

async function askKey() {
  const ui = terminal();
  try {
    return await ui.ask("API key", undefined, true);
  } catch {
    throw Error("Codex login was cancelled.");
  } finally {
    ui.close();
  }
}

export async function codexCommand(action: string | undefined, args: string[]) {
  const json = action === "status" && args.at(-1) === "--json";
  const [alias, flag, ...rest] = json ? args.slice(0, -1) : args;
  if (
    !alias ||
    rest.length ||
    !(action === "login"
      ? flag === undefined || Object.hasOwn(native, flag)
      : action === "status" && flag === undefined)
  )
    throw Error(usage);
  const { executors } = config();
  if (!Object.hasOwn(executors, alias) || executors[alias].adapter !== "codex")
    throw Error("Select a configured Codex executor alias.");
  const home = nativeHome(executors[alias], alias, state);
  if (!installed("codex")) throw Error("Install Codex CLI first.");
  if (action === "login") {
    if (!process.stdin.isTTY || !process.stdout.isTTY)
      throw Error("Codex login needs an interactive terminal.");
    signIn(home, flag, flag === "--api-key" ? await askKey() : undefined);
  }
  const status = loginStatus(home);
  if (json) return { alias, status };
  console.log(alias + "  " + status);
}
