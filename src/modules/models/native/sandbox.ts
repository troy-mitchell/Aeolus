import { spawn } from "node:child_process";
import {
  openSync,
  closeSync,
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  realpathSync,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { home } from "../../../core/config.ts";
import { withPrivateInputs } from "../../../core/launch.ts";

export type Client = "claude" | "codex";

function executable(client: Client) {
  for (const path of (process.env.PATH ?? "").split(":")) {
    if (!isAbsolute(path)) continue;
    try {
      const file = realpathSync(join(path, client));
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      continue;
    }
  }
  throw Error("Install " + client + " on the daemon PATH");
}

// The official CLI sees its existing profile at its usual absolute path.
// Writes (including session indexes) are private to one mount namespace.
export function sandbox(client: Client, inputs = 0) {
  const user = homedir();
  const binary = executable(client);
  const profile = join(user, "." + client);
  const override =
    client === "claude"
      ? process.env.CLAUDE_CONFIG_DIR
      : process.env.CODEX_HOME;
  if (override && resolve(override) !== profile)
    throw Error("Fast routing requires the default " + client + " profile");
  const stat = lstatSync(profile, { throwIfNoEntry: false });
  if (!stat?.isDirectory() || stat.uid !== process.getuid!())
    throw Error("Sign in with the official " + client + " CLI first");
  const fast = join(home, "fast");
  mkdirSync(fast, { mode: 0o700, recursive: true });
  const privateDir = lstatSync(fast);
  if (
    !privateDir.isDirectory() ||
    privateDir.uid !== process.getuid!() ||
    privateDir.mode & 0o077
  )
    throw Error("Fast directory must be private (0700)");
  const args = [
    "--unshare-all",
    "--share-net",
    "--die-with-parent",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/tmp",
  ];
  for (const path of [
    "/usr",
    "/bin",
    "/lib",
    "/lib64",
    "/etc",
    "/run/systemd/resolve",
    "/opt/claude-code",
  ])
    args.push("--ro-bind-try", path, path);
  args.push("--overlay-src", profile, "--tmp-overlay", profile);
  if (client === "claude") {
    const state = join(user, ".claude.json");
    args.push("--ro-bind-try", state, state);
  }
  // Mask ambient instructions and personal tool registrations. System
  // policies under /etc remain visible. Never inspect login material.
  let files = 0;
  for (const name of [
    "AGENTS.md",
    "AGENTS.override.md",
    "CLAUDE.md",
    "config.toml",
    "hooks.json",
  ]) {
    const file = join(profile, name);
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (!info) continue;
    if (!info.isFile())
      throw Error("Unsupported native profile entry: " + name);
    args.push("--ro-bind-data", String(3 + inputs + files++), file);
  }
  for (const name of [
    "tmp",
    "log",
    "logs",
    "sessions",
    "archived_sessions",
    "projects",
    "skills",
    "plugins",
    "memories",
    "rules",
    "agents",
    "hooks",
  ]) {
    const dir = join(profile, name);
    const info = lstatSync(dir, { throwIfNoEntry: false });
    if (!info) continue;
    if (!info.isDirectory())
      throw Error("Unsupported native profile directory: " + name);
    args.push("--tmpfs", dir);
  }
  args.push(
    "--ro-bind",
    binary,
    "/run/aeolus/" + client,
    "--tmpfs",
    fast,
    "--chdir",
    fast,
    "--",
    "/run/aeolus/" + client,
  );
  return {
    args,
    files,
    env: {
      HOME: user,
      PATH: "/usr/bin:/bin",
      LANG: "C.UTF-8",
      CODEX_SQLITE_HOME: "/tmp",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      DISABLE_AUTOUPDATER: "1",
    },
  };
}

export type Conversation<T> = {
  start: string;
  files?: string[];
  receive: (line: string, send: (data: string) => void) => T | undefined;
};

// Run exactly one bounded conversation. No stderr, model text or auth
// diagnostics are ever used as user-facing errors.
export async function run<T>(
  client: Client,
  flags: string[],
  signal: AbortSignal,
  conversation: Conversation<T>,
): Promise<T> {
  signal.throwIfAborted();
  const { args, env, files } = sandbox(client, conversation.files?.length);
  const fd = openSync("/dev/null", "r");
  const launch = (inputs: number[]) =>
    spawn("/usr/bin/bwrap", [...args, ...flags], {
      env,
      cwd: "/",
      stdio: [
        "pipe",
        "pipe",
        "ignore",
        ...inputs,
        ...Array<number>(files).fill(fd),
      ],
      detached: true,
    });
  const child = (() => {
    try {
      return withPrivateInputs(join(home, "fast"), conversation.files, launch);
    } finally {
      closeSync(fd);
    }
  })();
  // Cancellation can race bwrap's initial fork before it installs its
  // parent-death handler. Terminate the dedicated process group together.
  const closed = new Promise<number | null>((resolve) =>
    child.once("close", resolve),
  );
  const terminate = () => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null)
      return;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  };
  child.on("error", terminate);
  signal.addEventListener("abort", terminate, { once: true });
  child.stdin!.on("error", terminate);
  const send = (data: string) => child.stdin!.write(data);
  if (client === "claude") child.stdin!.end(conversation.start);
  else send(conversation.start);
  try {
    let bytes = 0,
      buffer = "";
    child.stdout!.setEncoding("utf8");
    for await (const chunk of child.stdout!) {
      bytes += Buffer.byteLength(chunk);
      if (bytes > 4 * 1024 * 1024) throw Error("Native response too large");
      buffer += chunk;
      if (client === "claude") continue;
      const parts = buffer.split("\n");
      buffer = parts.pop()!;
      for (const part of parts) {
        const value = conversation.receive(part, send);
        if (value !== undefined) return value;
      }
    }
    const code = await closed;
    signal.throwIfAborted();
    if (client === "claude" && code === 0) {
      const value = conversation.receive(buffer, send);
      if (value !== undefined) return value;
    }
    throw Error(
      "Native console failed. Check bubblewrap, CLI version and subscription login.",
    );
  } finally {
    signal.removeEventListener("abort", terminate);
    terminate();
    await closed;
  }
}
