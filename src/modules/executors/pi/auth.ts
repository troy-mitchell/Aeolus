import { spawnSync } from "node:child_process";
import { lstatSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { ExecutorConfig } from "../../../contracts/executor.ts";
import { commands } from "../../../core/commands.ts";
import { runBounded } from "../../../core/program.ts";
import { binary, piProbeTimeoutMs } from "./binary.ts";

export function privateAlias(state: string, alias: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(alias)) throw Error("Invalid Pi alias.");
  let path = state;
  for (const part of ["", "executors", "pi", alias]) {
    path = join(path, part);
    const st = lstatSync(path, { throwIfNoEntry: false });
    if (
      st &&
      (!st.isDirectory() || st.uid !== process.getuid?.() || st.mode & 0o077)
    )
      throw Error("Use private, owned Pi profile directories (0700).");
  }
  return join(path, "settings.json");
}

export const providerId = /^[a-zA-Z0-9_][\w.-]*$/;

// Interactive login belongs to the trusted native client. The separate
// status command never prints, refreshes or imports credentials.
export async function authenticate(
  options: ExecutorConfig,
  file: string,
  provider: string,
  login?: "default" | "--no-browser" | "--api-key",
) {
  const dir = dirname(file);
  const auth = lstatSync(join(dir, "auth.json"), { throwIfNoEntry: false });
  if (
    auth &&
    (!auth.isFile() ||
      auth.uid !== process.getuid?.() ||
      auth.nlink !== 1 ||
      auth.mode & 0o077)
  )
    throw Error("Use a private, owned Pi auth.json (0600).");
  if (typeof provider !== "string" || !providerId.test(provider))
    throw Error("Configure a provider for this Pi alias.");
  const executable = commands(binary(options))[0];
  if (!executable)
    throw Error("Pi executable unavailable. Run aeolus pi status.");
  const cwd = mkdtempSync(join(tmpdir(), "aeolus-pi-auth-"));
  const {
    LANG,
    TERM,
    PATH,
    HOME,
    DISPLAY,
    WAYLAND_DISPLAY,
    XDG_RUNTIME_DIR,
    DBUS_SESSION_BUS_ADDRESS,
  } = process.env;
  const env = {
    PATH: (PATH ?? "").split(":").filter(isAbsolute).join(":"),
    HOME: cwd,
    LANG,
    TERM,
    TMPDIR: cwd,
    PI_OFFLINE: "1",
    NO_COLOR: "1",
  };
  const run = (args: string[], profile: string) =>
    runBounded(
      executable,
      ["--agent-dir", profile, ...args],
      cwd,
      "",
      piProbeTimeoutMs,
      new AbortController().signal,
      { ...env, PI_CODING_AGENT_DIR: profile },
    );
  try {
    // Older Pi may interpret an unknown command as a prompt. Require its
    // native subcommand help before exposing the selected login directory.
    const help = await run(["auth", "--help"], join(cwd, "profile"));
    const usage = help.stdout.toString();
    if (
      help.code ||
      !usage.includes("auth login") ||
      !usage.includes("auth check") ||
      !usage.includes("--no-refresh") ||
      (login && login !== "default" && !usage.includes(login))
    )
      throw Error(
        "This Pi version does not advertise the requested auth command.",
      );
    if (login) {
      const extra = login === "default" ? [] : [login];
      const native = spawnSync(
        executable,
        ["--agent-dir", dir, "auth", "login", provider, ...extra],
        {
          cwd,
          stdio: "inherit",
          env: {
            HOME,
            LANG,
            TERM,
            PATH: env.PATH,
            DISPLAY,
            WAYLAND_DISPLAY,
            XDG_RUNTIME_DIR,
            DBUS_SESSION_BUS_ADDRESS,
            PI_CODING_AGENT_DIR: dir,
          },
        },
      );
      if (native.status !== 0) throw Error("Pi login did not complete.");
      return;
    }
    const { code, stdout } = await run(
      ["auth", "check", "--provider", provider, "--no-refresh", "--json"],
      dir,
    );
    try {
      const value = JSON.parse(stdout.toString());
      const status = (["ready", "not_ready", "invalid"] as const)[code];
      if (status && value.provider === provider && value.status === status)
        return { status, code };
    } catch {
      /* Native diagnostic text can contain credentials. */
    }
    throw Error("Unexpected Pi authentication response.");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
