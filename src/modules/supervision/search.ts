import { readFileSync, readlinkSync, readdirSync } from "node:fs";
import { identity } from "../../core/config.ts";

// Only sample local descendants of the verified client at inspection.
// No paths, descriptor payloads, remote probes or process signals.
export function searchScope(pid: number, birth: string) {
  if (!birth || identity(pid) !== birth) return;
  const pending = [pid];
  const deadline = performance.now() + 25;
  for (
    let i = 0;
    i < pending.length && i < 48 && performance.now() < deadline;
    i++
  ) {
    const id = pending[i],
      dir = "/proc/" + id;
    try {
      const children = readFileSync(dir + "/task/" + id + "/children", "utf8")
        .trim()
        .split(/\s+/);
      for (const child of children.slice(0, 48 - pending.length))
        if (/^[1-9]\d*$/.test(child)) pending.push(Number(child));
      if (
        !/^(grep|rg|find|fd|egrep|fgrep)$/.test(
          readFileSync(dir + "/comm", "utf8").trim(),
        )
      )
        continue;
      for (const fd of readdirSync(dir + "/fd").slice(0, 32)) {
        if (Number(fd) < 3) continue;
        const path = readlinkSync(dir + "/fd/" + fd);
        if (
          /^\/(proc|sys|dev)(\/|$)/.test(path) &&
          path !== "/dev/null" &&
          identity(pid) === birth
        )
          return "virtual-filesystem" as const;
      }
    } catch {
      /* A process or file may have closed. */
    }
  }
}
