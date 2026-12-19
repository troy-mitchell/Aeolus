// A conservative check for accidental broad searches, not a shell sandbox.
// Never interpolate variables, run a command or resolve remote paths locally.
import { realpathSync } from "node:fs";
import { resolve, posix } from "node:path";

function unsafe(path: string, cwd?: string) {
  const target = path.replace(/\/[*?]+$/, "/");
  const broad = (value: string) =>
    /^\/(?:(?:proc|dev|sys)(?:\/|$)|$)/.test(value);
  if (/^(?:\.\.\/){2,}(?:\.\.)?$/.test(target)) return true;
  if (target.startsWith("/") && broad(posix.resolve(target))) return true;
  if (!cwd) return false;
  const full = resolve(cwd, target);
  if (broad(full)) return true;
  try {
    return broad(realpathSync(full));
  } catch {
    return false;
  }
}

export function commandPolicy(command: string, cwd?: string) {
  let search = false,
    blocked = false,
    build = false,
    remote = false;
  // Inspect individual pipeline stages, including common quoted ssh and sh -c scripts.
  for (const part of command.split(/[;&|\n]+/)) {
    const words = part.replace(/["']/g, "").trim().split(/\s+/);
    const name = (w: string) => w.replace(/^\/(?:usr\/)?bin\//, "");
    for (let i = 0; i < words.length; i++) {
      const cmd = name(words[i]);
      if (cmd === "ssh") {
        remote = true;
        cwd = undefined;
        continue;
      }
      if (cmd === "cd" && words[i + 1]) {
        const dest = words[i + 1];
        cwd =
          remote || dest.includes("$") ? undefined : resolve(cwd ?? "/", dest);
        if (remote && dest.startsWith("/") && !dest.includes("$"))
          cwd = posix.resolve(dest);
        break;
      }
      if (
        /^(?:make|ninja|cmake|ctest|west|cargo|pytest|go|npm|pnpm|yarn|gradle|mvn|twister|meson|bazel|act)$/.test(
          cmd,
        )
      )
        build = true;
      if (!/^(?:grep|egrep|fgrep|rg|find|fd|fdfind|ag)$/.test(cmd)) {
        if (
          i === 0 &&
          !remote &&
          !/^(?:bash|sh|zsh|env|sudo|timeout|command|time|nice|xargs)$/.test(
            cmd,
          ) &&
          !words[i].includes("=")
        )
          break;
        continue;
      }
      const args = words.slice(i + 1);
      if (
        cmd.endsWith("grep") &&
        !args.some((x) =>
          /^-[a-zA-Z]*[rR]|^--(?:dereference-)?recursive$/.test(x),
        )
      )
        break;
      search = true;
      if (cwd && /^\/(?:proc|sys|dev)?$/.test(cwd)) blocked = true;
      for (const arg of args) {
        if (arg.startsWith("-") || arg.startsWith("$") || /^\d*>/.test(arg))
          continue;
        if (
          unsafe(arg, remote ? undefined : cwd) ||
          (remote && cwd && unsafe(posix.resolve(cwd, arg)))
        ) {
          blocked = true;
          break;
        }
      }
      break;
    }
  }
  return { search, blocked, remote, build };
}

export function guardCommand(
  event: { toolName: string; input?: { command?: string; timeout?: number } },
  cwd?: string,
) {
  const input = event.input;
  if (event.toolName !== "bash" || typeof input?.command !== "string") return;
  const policy = commandPolicy(input.command, cwd);
  if (policy.blocked)
    return {
      block: true,
      reason:
        "Recursive search may traverse the filesystem root or a virtual device tree. Use a named source directory or a tracked file list. Check the remote working directory first.",
    };
  const seconds =
    policy.search && !policy.build ? 120 : policy.build ? 1800 : 900;
  input.timeout =
    Number.isFinite(input.timeout) && input.timeout! > 0
      ? Math.min(input.timeout!, policy.search && !policy.build ? 120 : 7200)
      : seconds;
}
