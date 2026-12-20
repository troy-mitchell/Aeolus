// A conservative check for accidental broad searches, not a shell sandbox.
// Never interpolate variables, run a command or resolve remote paths locally.
import { realpathSync } from "node:fs";
import { resolve, posix } from "node:path";

function unsafe(path: string, cwd?: string) {
  const target = path.replace(/(?:\/[*?]+)+\/?$/, "/");
  const broad = (value: string) =>
    /^\/(?:(?:proc|dev|sys)(?:\/|$)|$)/.test(value);
  if (/^\.\.(?:\/\.\.)*\/?$/.test(posix.normalize(target))) return true;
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

// Only a simple cat to a file with a quoted delimiter is literal data.
// Keep checking shell input, pipelines, expansions and ambiguous headers.
function literalFileEnd(source: string, start: number, newline: number) {
  const header = source.slice(start, newline).trim();
  const match =
    /^(?:\/(?:usr\/)?bin\/)?cat([^<]*)<<(-?)[ \t]*(['"])([\w.-]+)\3(.*)$/.exec(
      header,
    );
  if (!match) return newline;
  const [, before, tabs, , delimiter, after] = match;
  if (before.trim() && after.trim()) return newline;
  const file = (before + after).trim();
  if (!/^>>?[ \t]*(?:[\w$./~{}+-]+|"[\w$./~{} +:-]+"|'[^']+')$/.test(file))
    return newline;
  // Multiple documents on a line are consumed in redirection order.
  const line = source.lastIndexOf("\n", newline - 1) + 1;
  if (source.slice(line, start).includes("<<")) return newline;
  for (let i = newline + 1; i < source.length;) {
    const next = source.indexOf("\n", i);
    const end = next < 0 ? source.length : next;
    const text = source.slice(i, end);
    if ((tabs ? text.replace(/^\t+/, "") : text) === delimiter) return end;
    i = end + 1;
  }
  return newline;
}

// Split one layer at a time. A quoted remote script becomes shell input
// only at the SSH boundary. A regex alternation is not a pipeline.
function* stages(source: string, detached: () => void, masked: () => void) {
  let words: string[] = [],
    word = "",
    quote = "";
  let chain = false,
    start = 0;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    // A bitwise operator belongs to its arithmetic expansion only. An
    // example elsewhere in the command cannot excuse a trailing '&'.
    if (!quote && c === "$" && source.startsWith("$((", i)) {
      const end = source.indexOf("))", i + 3);
      if (end >= 0 && !/[\n;'"`]|\$\(/.test(source.slice(i + 3, end))) {
        word += source.slice(i, end + 2);
        i = end + 1;
        continue;
      }
    }
    if (c === "\\" && quote !== "'" && i + 1 < source.length) {
      const next = source[++i];
      if (quote === '"' && !/["\\$]/.test(next)) word += "\\";
      if (next !== "\n") word += next;
    } else if (quote) {
      if (c === quote) quote = "";
      else word += c;
    } else if (c === "'" || c === '"') quote = c;
    else if (/[\s|;&]/.test(c)) {
      if (c === "\n") i = literalFileEnd(source, start, i);
      if (/[|;&\n]/.test(c)) start = i + 1;
      if (c === "&" && source[i + 1] === "&") chain = true;
      if ((c === ";" || c === "\n") && chain) {
        if (/^\s*(?:echo|printf|touch)\b/.test(source.slice(i + 1))) masked();
        chain = false;
      }
      if (
        c === "&" &&
        !/[&<>|]/.test(source[i - 1] ?? "") &&
        !/[&>]/.test(source[i + 1] ?? "") &&
        !/^\s*(?:wait\b|[\w]+\s*=\$!)/.test(source.slice(i + 1))
      )
        detached();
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

function sshDestination(words: string[], executable: number) {
  let j = executable + 1;
  while (words[j]?.startsWith("-")) {
    const opt = words[j++];
    if (/^-[BbcDEeFIiJLlmOopQRSWw]$/.test(opt)) j++;
    if (opt === "--") break;
  }
  return j;
}

// Only catch a direct wrapper for the very same destination. An explicit
// port, jump host, SSH config or other routing option can change the target.
export function repeatsSshHost(host: string, command: string) {
  const words = stages(
    command,
    () => {},
    () => {},
  ).next().value;
  if (!words || !/^(?:\/(?:usr\/)?bin\/)?ssh$/.test(words[0])) return false;
  const destination = sshDestination(words, 0);
  if (words[destination] !== host) return false;
  for (let i = 1; i < destination; i++) {
    const arg = words[i];
    if (arg === "--" || /^-[nqTv]+$/.test(arg)) continue;
    if (!arg.startsWith("-o")) return false;
    const setting = arg === "-o" ? words[++i] : arg.slice(2);
    if (!/^(?:BatchMode|ConnectTimeout)(?:=|\s)/i.test(setting)) return false;
  }
  return true;
}

// West consumes global options before an extension. Twister can ignore
// unknown trailing flags and run its default matrix on a version probe.
function twisterProbe(words: string[], index: number) {
  const executable = words[index].split("/").at(-1);
  if (/^python(?:3(?:\.\d+)?)?$/.test(executable ?? "")) {
    if (words[index + 1] !== "-m" || words[index + 2] !== "west") return false;
    index += 2;
  } else if (executable !== "west") return false;
  for (let j = index + 1; j < words.length; j++) {
    const arg = words[j];
    if (arg === "-z" || arg === "--zephyr-base") {
      j++;
      continue;
    }
    if (arg === "-h" || arg === "--help" || arg === "-V" || arg === "--version")
      return false;
    if (arg.startsWith("-")) continue;
    if (arg !== "twister") return false;
    for (const value of words.slice(j + 1)) {
      if (value === "--") break;
      if (value === "--version" || value === "-V") return true;
    }
    return false;
  }
  return false;
}

export function commandPolicy(command: string, cwd?: string) {
  let search = false,
    blocked = false,
    build = false,
    remote = false,
    unsafeProbe = false,
    maskedExit = false,
    unmanaged = false;
  function inspect(
    source: string,
    dir: string | undefined,
    offHost: boolean,
    depth: number,
  ) {
    if (depth > 5) return;
    let loop = false,
      sleep = false,
      marker = false,
      background = false,
      waits = false;
    for (const words of stages(
      source,
      () => {
        background = true;
      },
      () => {
        maskedExit = true;
      },
    )) {
      const first = words[0]
        .replace(/^[(]+/, "")
        .replace(/^\/(?:usr\/)?bin\//, "");
      if (["for", "while", "until"].includes(first)) loop = true;
      if (first === "wait") waits = true;
      if (first === "sleep" || (first === "do" && words[1] === "sleep"))
        sleep = true;
      if (
        ["do", "while", "until", "test", "[", "[["].includes(first) &&
        words.some((w) => /^-([ef])$|\.(done|rc)$/.test(w))
      )
        marker = true;
      if (
        ["nohup", "disown"].includes(first) ||
        (first === "setsid" && words.includes("nohup"))
      )
        unmanaged = true;
      // Standalone marker-wait helpers commonly take a job plus a retry and interval count.
      const script = ["sh", "bash", "zsh"].includes(first) ? words[1] : first;
      if (
        script &&
        /(?:^|[-_./])wait(?:[._-]|$)/i.test(script) &&
        words.slice(-2).length === 2 &&
        words.slice(-2).every((w) => /^\d+$/.test(w)) &&
        Number(words.at(-2)) * Number(words.at(-1)) >= 300
      )
        unmanaged = true;
      for (let i = 0; i < words.length; i++) {
        const cmd = words[i].replace(/^\/(?:usr\/)?bin\//, "");
        if (twisterProbe(words, i)) unsafeProbe = true;
        if (cmd === "ssh") {
          remote = true;
          // SSH concatenates the arguments following its destination.
          const j = sshDestination(words, i);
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
        // A pattern like '..' is not a traversal. Explicit patterns and
        // file-list mode leave no positional pattern before the roots.
        let needPattern = cmd !== "find";
        let options = true,
          optionValue = false;
        for (const [k, arg] of args.entries()) {
          if (optionValue) {
            optionValue = false;
            continue;
          }
          if (options && arg === "--") {
            options = false;
            continue;
          }
          if (options && arg.startsWith("-") && arg !== "-") {
            if (
              /^(?:--files$|--(?:regexp|file)(?:=|$)|-[a-zA-Z]*[ef])/.test(arg)
            )
              needPattern = false;
            optionValue =
              /^(?:-[a-zA-Z]*[efg]|--regexp|--file|--glob|--iglob)$/.test(arg);
            continue;
          }
          if (/^\d*>/.test(arg) || /^\d*>>?$/.test(args[k - 1] ?? "")) continue;
          if (needPattern) {
            needPattern = false;
            continue;
          }
          if (arg.startsWith("$")) continue;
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
    if ((loop && sleep && marker) || (background && !waits)) unmanaged = true;
  }
  inspect(command, cwd, false, 0);
  return { search, blocked, remote, build, unmanaged, maskedExit, unsafeProbe };
}

export function guardCommand(
  event: { toolName: string; input?: { command?: string; timeout?: number } },
  cwd?: string,
) {
  const input = event.input;
  if (event.toolName !== "bash" || typeof input?.command !== "string") return;
  const policy = commandPolicy(input.command, cwd);
  if (policy.unsafeProbe)
    return {
      block: true,
      reason:
        "Twister may run its full test matrix on a version query. Use west --version for the launcher, inspect the project VERSION file for Zephyr, or use west twister --help for supported flags. Check scope and storage before launching tests.",
    };
  if (policy.blocked)
    return {
      block: true,
      reason:
        "Recursive search may traverse an entire parent, the filesystem root or a virtual device tree. Use a named source directory or a tracked file list. Check the remote working directory first.",
    };
  if (policy.maskedExit)
    return {
      block: true,
      reason:
        "An unconditional acknowledgement after an && chain can hide a failure. Use aeolus_check on the foreground command and propagate its exit status.",
    };
  if (policy.unmanaged)
    return {
      block: true,
      reason:
        "Unmanaged detached command or marker polling. Use aeolus_check with the actual foreground command (host for SSH, background for independent work). Completion arrives automatically. Inspect existing work before relaunching.",
    };
  const seconds =
    policy.search && !policy.build ? 120 : policy.build ? 1800 : 900;
  input.timeout =
    Number.isFinite(input.timeout) && input.timeout! > 0
      ? Math.min(input.timeout!, policy.search && !policy.build ? 120 : 7200)
      : seconds;
}
