import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { home } from "../../../core/config.ts";

// A new App Server can report another process's running turn as
// interrupted. Query only the rollout files verified by thread/list.
export async function writers(
  paths: string[],
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  const result = new Map<string, number>();
  if (!paths.length) return result;
  let output: string;
  try {
    const { stdout } = await promisify(execFile)(
      "lsof",
      ["-nP", "-Fpfan", "--", ...paths],
      {
        cwd: home,
        env,
        signal,
        timeout: 2500,
        killSignal: "SIGKILL",
        maxBuffer: 128 * 1024,
      },
    );
    output = stdout;
  } catch (e) {
    signal.throwIfAborted();
    const error = e as { code?: number | string; stdout?: string };
    // An unmatched file sets exit status 1 even if other files matched.
    if (error.code === "ENOENT") return result;
    if (error.code !== 1 || typeof error.stdout !== "string")
      throw Error("Could not check open Codex session files.");
    output = error.stdout;
  }
  let pid = 0,
    writable = false;
  for (const line of output.split("\n")) {
    const value = line.slice(1);
    if (line[0] === "p") pid = Number(value);
    if (line[0] === "f") writable = false;
    if (line[0] === "a") writable = value === "w" || value === "u";
    if (line[0] === "n" && writable && paths.includes(value)) {
      // Multiple writers still block adoption, but cannot identify one terminal.
      result.set(value, result.has(value) ? 0 : pid);
    }
  }
  return result;
}
