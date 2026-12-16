// This file also runs as a short-lived Claude Code hook. Avoid loading the daemon.
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { WorkProfile } from "../../../contracts/profile.ts";

const files = [
  "AGENTS.md",
  "CLAUDE.md",
  "CLAUDE.local.md",
  ".claude/AGENTS.md",
  ".claude/CLAUDE.md",
];

function exclusions(root: string) {
  const paths: string[] = [];
  // A checkout under HOME makes the personal .claude directory an ancestor,
  // even with the user settings source disabled.
  while (root !== dirname(root)) {
    root = dirname(root);
    for (const name of [...files, ".claude/rules/**"])
      paths.push(join(root, name));
  }
  return paths;
}

function quote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}
export function projectSettings(work?: WorkProfile, state?: string) {
  const log = work && state ? state + ".rules" : undefined;
  const check = log &&
    work && {
      type: "command",
      command: [
        process.execPath,
        fileURLToPath(import.meta.url),
        work.root,
        work.cwd,
        log,
      ]
        .map(quote)
        .join(" "),
    };
  return {
    settings: JSON.stringify({
      pluginConfigs: {
        "cc-plugin-agents-md@builtin": {
          options: { instructionFiles: "claude-md-and-agents-md" },
        },
      },
      claudeMdExcludes: work && exclusions(work.root),
      hooks: check
        ? {
            SessionStart: [{ matcher: "compact", hooks: [check] }],
            PostToolUse: [{ matcher: "^Read$", hooks: [check] }],
            PreToolUse: [
              { matcher: "^(Write|Edit|NotebookEdit)$", hooks: [check] },
            ],
          }
        : undefined,
    }),
    dispose() {
      if (log && existsSync(log)) unlinkSync(log);
    },
  };
}

// A successful native Read brings the directory's instructions into context.
// Keep only revision fingerprints. An edit or a new file may precede any Read.
function revisions(root: string, cwd: string, file: string) {
  const result = new Map<string, string>();
  let dir = dirname(resolve(cwd, file));
  while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
  dir = realpathSync(dir);
  const path = relative(root, dir);
  if (path === ".." || path.startsWith(".." + sep)) return result;
  while (
    dir !== root &&
    dir !== dirname(dir) &&
    dir !== cwd &&
    !cwd.startsWith(dir + sep)
  ) {
    for (const name of files) {
      const rule = join(dir, name);
      const stat = statSync(rule, { throwIfNoEntry: false });
      if (stat?.isFile())
        result.set(
          rule,
          createHash("sha256")
            .update(JSON.stringify([rule, stat.ino, stat.size, stat.mtimeMs]))
            .digest("hex"),
        );
    }
    dir = dirname(dir);
  }
  return result;
}
function guard(
  root: string,
  cwd: string,
  log: string,
  event: {
    hook_event_name: string;
    tool_input?: { file_path?: string; notebook_path?: string };
  },
) {
  if (event.hook_event_name === "SessionStart") {
    if (existsSync(log)) unlinkSync(log);
    return;
  }
  const file = event.tool_input?.file_path ?? event.tool_input?.notebook_path;
  if (!file) return;
  const rules = revisions(root, cwd, file);
  if (!rules.size) return;
  if (event.hook_event_name === "PostToolUse") {
    appendFileSync(log, [...rules.values()].join("\n") + "\n", { mode: 0o600 });
    return;
  }
  const loaded = new Set(
    existsSync(log) ? readFileSync(log, "utf8").split("\n") : [],
  );
  const missing = [...rules]
    .filter(([, key]) => !loaded.has(key))
    .map(([path]) => path)
    .reverse();
  if (missing.length)
    return (
      "Use Read to review the applicable project instructions before changing this file: " +
      JSON.stringify(missing)
    );
}
if (import.meta.main) {
  let reason;
  try {
    reason = guard(
      process.argv[2],
      process.argv[3],
      process.argv[4],
      JSON.parse(readFileSync(0, "utf8")),
    );
  } catch {
    reason =
      "Could not verify project instructions. Check the directory and read the applicable rules.";
  }
  if (reason)
    console.log(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: reason,
        },
      }),
    );
}
