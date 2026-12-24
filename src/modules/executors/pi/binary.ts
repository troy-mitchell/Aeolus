import {
  lstatSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { commands } from "../../../core/commands.ts";
import { runBounded } from "../../../core/program.ts";
import { packaged, sourceRoot } from "../../../core/runtime.ts";
import type { ExecutorConfig } from "../../../contracts/executor.ts";

export function binary(options?: ExecutorConfig) {
  const path = options?.runtime;
  if (path === undefined) return "pi";
  if (
    typeof path !== "string" ||
    !isAbsolute(path) ||
    /[\0-\x1f\x7f]/.test(path)
  )
    throw Error("Pi runtime must be an absolute executable path");
  return path;
}

// Only explicitly selected runtimes participate. Legacy aliases retain
// their existing binding and continue to use the daemon's PATH.
export function identity(options?: ExecutorConfig) {
  if (options?.runtime === undefined) return [];
  const file = realpathSync(binary(options));
  const st = statSync(file, { bigint: true });
  return [
    file,
    String(st.dev),
    String(st.ino),
    String(st.size),
    String(st.mtimeNs),
  ];
}

export function installationRoot() {
  return packaged
    ? join(sourceRoot, "../..")
    : join(homedir(), ".local/lib/aeolus");
}

export function managedPi(root = installationRoot()) {
  try {
    const base = join(root, "pi");
    const path = realpathSync(join(base, "current/bin/pi"));
    if (
      !path.startsWith(realpathSync(join(base, "versions")) + "/") ||
      !lstatSync(path).isFile() ||
      !commands(path).length
    )
      return;
    return path;
  } catch {
    return;
  }
}

export function candidates() {
  const managed = managedPi();
  return [
    ...commands("pi")
      .filter((p) => !managed || realpathSync(p) !== managed)
      .map((path) => ({ path, source: "system" as const })),
    ...(managed ? [{ path: managed, source: "managed" as const }] : []),
  ];
}

const required = [
  "agent-dir",
  "session-dir",
  "session-id",
  "session",
  "model",
  "thinking",
  "extension",
  "print",
  "append-system-prompt",
  "no-session",
  "offline",
  "no-mcp",
  "no-extensions",
  "no-skills",
  "no-context-files",
  "no-prompt-templates",
  "no-approve",
  "no-tools",
];

export type Compatibility = {
  status: "compatible" | "unsupported" | "unavailable";
  version?: string;
  missing?: string[];
};

// Each offline query starts a fresh Pi process. Use the same cold-start
// allowance during installation, setup and explicit status checks.
export const piProbeTimeoutMs = 15_000;

// Explicit local command only. Never execute a discovered program as a
// side effect of a snapshot, passive doctor check or daemon startup.
export async function checkPi(
  path: string,
  timeout = piProbeTimeoutMs,
): Promise<Compatibility> {
  if (!isAbsolute(path) || !commands(path).length)
    return { status: "unavailable" };
  const cwd = mkdtempSync(join(tmpdir(), "aeolus-check-"));
  const run = (flag: string) =>
    runBounded(path, [flag], cwd, "", timeout, new AbortController().signal, {
      HOME: cwd,
      PATH: (process.env.PATH ?? "").split(":").filter(isAbsolute).join(":"),
      TMPDIR: cwd,
      PI_OFFLINE: "1",
      PI_CODING_AGENT_DIR: join(cwd, "agent"),
      NO_COLOR: "1",
    });
  try {
    const result = await run("--version");
    const version = /^v?(\d+\.\d+\.\d+(?:-[\w.-]+)?)$/.exec(
      result.stdout.toString().trim(),
    )?.[1];
    if (result.code || !version) return { status: "unsupported" };
    const help = await run("--help");
    if (help.code) return { status: "unsupported", version };
    const flags = new Set(
      Array.from(
        help.stdout.toString().matchAll(/(?:^|\s)--([a-z-]+)(?=[,\s]|$)/g),
        (m) => m[1],
      ),
    );
    const missing = required.filter((flag) => !flags.has(flag));
    return missing.length
      ? { status: "unsupported", version, missing }
      : { status: "compatible", version };
  } catch {
    return { status: "unavailable" };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
