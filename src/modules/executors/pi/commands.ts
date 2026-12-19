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

// Split one layer at a time. A quoted remote script becomes shell input
// only at the SSH boundary. A regex alternation is not a pipeline.
function* stages(source: string) {
  let words: string[] = [],
    word = "",
    quote = "";
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "\\" && quote !== "'" && i + 1 < source.length) {
      const next = source[++i];
      if (quote === '"' && !/["\\$]/.test(next)) word += "\\";
      if (next !== "\n") word += next;
    } else if (quote) {
      if (c === quote) quote = "";
      else word += c;
    } else if (c === "'" || c === '"') quote = c;
    else if (/[\s|;&]/.test(c)) {
      if (word) words.push(word);
      word = "";
      if (/[|;&\n]/.test(c) && words.length) {
        yield words;
        words = [];
      }
    } else word += c;
  }
  if (word) words.push(word);
  if (words.length) yield words;
}

export function commandPolicy(command: string, cwd?: string) {
  let search = false,
    blocked = false,
    build = false,
    remote = false;
  function inspect(
    source: string,
    dir: string | undefined,
    offHost: boolean,
    depth: number,
  ) {
    if (depth > 5) return;
    for (const words of stages(source)) {
      for (let i = 0; i < words.length; i++) {
        const cmd = words[i].replace(/^\/(?:usr\/)?bin\//, "");
        if (cmd === "ssh") {
          remote = true;
          // SSH concatenates the arguments following its destination.
          let j = i + 1;
          while (words[j]?.startsWith("-")) {
            const opt = words[j++];
            if (/^-[BbcDEeFIiJLlmOopQRSWw]$/.test(opt)) j++;
            if (opt === "--") break;
          }
          inspect(words.slice(j + 1).join(" "), undefined, true, depth + 1);
          break;
        }
        if (/^(bash|sh|zsh)$/.test(cmd)) {
          const flag = words.findIndex(
            (arg, k) => k > i && /^-[a-zA-Z]*c/.test(arg),
          );
          if (flag >= 0 && words[flag + 1])
            inspect(words[flag + 1], dir, offHost, depth + 1);
          break;
        }
        if (cmd === "cd" && words[i + 1]) {
          const dest = words[i + 1];
          dir =
            dest.includes("$") ||
            dest.startsWith("~") ||
            (!dir && !dest.startsWith("/"))
              ? undefined
              : posix.resolve(dir ?? "/", dest);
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
            !/^(?:env|sudo|timeout|command|time|nice|xargs|if|then|do)$/.test(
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
        if (dir && unsafe(dir)) blocked = true;
        for (const [k, arg] of args.entries()) {
          if (
            arg.startsWith("-") ||
            arg.startsWith("$") ||
            /^\d*>/.test(arg) ||
            /^\d*>>?$/.test(args[k - 1] ?? "")
          )
            continue;
          if (
            unsafe(arg, offHost ? undefined : dir) ||
            (offHost && dir && unsafe(posix.resolve(dir, arg)))
          ) {
            blocked = true;
            break;
          }
        }
        break;
      }
    }
  }
  inspect(command, cwd, false, 0);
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
