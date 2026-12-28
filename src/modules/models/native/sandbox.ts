import { spawn } from "node:child_process";
import { openSync, closeSync, lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { home } from "../../../core/config.ts";
import { withPrivateInputs } from "../../../core/launch.ts";

import { prerequisites, type Client } from "./local.ts";
export type { Client };

// The official CLI sees its existing profile at its usual absolute path.
// Writes (including session indexes) are private to one mount namespace.
export function sandbox(client: Client, inputs = 0, directory?: string) {
  const { user, profile, binary } = prerequisites(client, directory);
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
      ...(directory && { CODEX_HOME: directory }),
      CODEX_SQLITE_HOME: "/tmp",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      DISABLE_AUTOUPDATER: "1",
    },
  };
}

// Marks a line that only tells how far the client is.
export const progress = Symbol("progress");
export type Conversation<T> = {
  start: string;
  files?: string[];
  // One line of output. A result here ends the client.
  receive: (
    line: string,
    send: (data: string) => void,
  ) => T | typeof progress | undefined;
  // The result of a client that ends by itself, after its last line. It
  // counts only if the client reports success.
  finish?: () => T;
};

const megabyte = 1024 * 1024;
// One line, or all lines without progress. A client writes an envelope around
// each word of its thinking, so progress has a wider limit of its own.
const responseLimit = 4 * megabyte;
const streamLimit = 32 * megabyte;

// Run exactly one bounded conversation. No stderr, model text or auth
// diagnostics are ever used as user-facing errors.
export async function run<T>(
  client: Client,
  flags: string[],
  signal: AbortSignal,
  conversation: Conversation<T>,
  profile?: string,
): Promise<T> {
  signal.throwIfAborted();
  const { args, env, files } = sandbox(
    client,
    conversation.files?.length,
    profile,
  );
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
    // All output, and the lines that count as the response.
    let total = 0,
      kept = 0,
      buffer = "";
    child.stdout!.setEncoding("utf8");
    for await (const chunk of child.stdout!) {
      total += Buffer.byteLength(chunk);
      buffer += chunk;
      const parts = buffer.split("\n");
      buffer = parts.pop()!;
      for (const part of parts) {
        const value = conversation.receive(part, send);
        if (value === progress) continue;
        kept += Buffer.byteLength(part) + 1;
        if (kept > responseLimit) throw Error("Native response too large");
        if (value !== undefined) return value;
      }
      if (
        total > streamLimit ||
        kept + Buffer.byteLength(buffer) > responseLimit
      )
        throw Error("Native response too large");
    }
    const code = await closed;
    signal.throwIfAborted();
    if (conversation.finish && code === 0) {
      if (buffer) conversation.receive(buffer, send);
      return conversation.finish();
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
