import { readlinkSync, readdirSync, statSync } from "node:fs";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { performance } from "node:perf_hooks";

// Supplement the worker and group checks with visible local users. A helper
// can leave a process group, or a person can open a file after review. Only
// compare links. Never read arguments, the environment or descriptor data.
export async function references(paths: Set<string>) {
  if (!paths.size || process.platform !== "linux") return paths;
  const busy = new Set<string>();
  const uid = process.getuid!();
  const start = performance.now();
  let slice = start;
  const yieldDue = () => {
    const now = performance.now();
    if (now - start > 2000) throw Error("Incomplete reference check");
    if (now - slice < 4) return false;
    slice = now;
    return true;
  };
  try {
    for (const pid of readdirSync("/proc")) {
      if (!/^\d+$/.test(pid)) continue;
      if (yieldDue()) await yieldTurn();
      const proc = "/proc/" + pid;
      try {
        if (statSync(proc).uid !== uid) continue;
        const inspect = (entry: string) => {
          let target;
          try {
            target = readlinkSync(proc + "/" + entry);
          } catch (error) {
            if (notVisible(error)) return;
            throw error;
          }
          if (!target.startsWith("/")) return;
          // Work per descriptor depends on its depth, not the backlog of
          // retained attempts. Match full path components only.
          while (target) {
            if (paths.has(target)) busy.add(target);
            target = target.slice(0, target.lastIndexOf("/"));
          }
        };
        inspect("cwd");
        inspect("exe");
        for (const fd of readdirSync(proc + "/fd")) {
          if (busy.size === paths.size) return busy;
          if (yieldDue()) await yieldTurn();
          inspect("fd/" + fd);
        }
      } catch (error) {
        if (!notVisible(error)) throw error;
      }
    }
    return busy;
  } catch {
    // Retry on a later pass if the local process table cannot be examined.
    return paths;
  }
}

// Unrelated programs can exit, close a file or deny ptrace access. These
// observations never replace positive exit evidence for our own workers.
function notVisible(error: unknown) {
  const code = (error as NodeJS.ErrnoException)?.code;
  return code && ["ENOENT", "ESRCH", "EACCES", "EPERM"].includes(code);
}
