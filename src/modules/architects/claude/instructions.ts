import { nodeCommand } from "../../../core/runtime.ts";
// This file also runs as a short-lived Claude Code hook. Avoid loading the daemon.
import { parallelReminder } from "../../delegation/guidance.ts";
import { revisions } from "../../profiles/revisions.ts";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  unlinkSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import type { WorkProfile } from "../../../contracts/profile.ts";
import { profile } from "./history.ts";

const files = [
  "AGENTS.md",
  "CLAUDE.md",
  "CLAUDE.local.md",
  ".claude/AGENTS.md",
  ".claude/CLAUDE.md",
];

function personalDirectories() {
  const paths = new Set([join(homedir(), ".claude"), profile()]);
  for (const path of paths) if (existsSync(path)) paths.add(realpathSync(path));
  return paths;
}

// At HOME the project settings layer points at the personal profile.
// Disabling that layer also discards real root documents. Mask just the
// colliding entries and leave credentials and session storage writable.
export function projectLaunch(args: string[], work?: WorkProfile) {
  const mounts: string[] = [];
  const files: string[] = [];
  if (work) {
    const personal = personalDirectories();
    for (const dir of new Set([work.root, work.cwd])) {
      const path = join(dir, ".claude");
      if (!personal.has(path)) continue;
      for (const name of [
        "settings.json",
        "settings.local.json",
        "agents",
        "commands",
        "skills",
      ]) {
        const entry = join(path, name);
        const stat = lstatSync(entry, { throwIfNoEntry: false });
        if (!stat) continue;
        if (name.endsWith(".json") && stat.isFile()) {
          // The system prompt already owns descriptor 3.
          mounts.push("--ro-bind-data", String(4 + files.length), entry);
          files.push("{}");
        } else if (!name.endsWith(".json") && stat.isDirectory()) {
          mounts.push("--tmpfs", entry);
        } else throw Error("Unsupported personal Claude profile entry");
      }
    }
  }
  return mounts.length
    ? {
        bin: "/usr/bin/bwrap",
        args: [
          "--die-with-parent",
          "--dev-bind",
          "/",
          "/",
          ...mounts,
          "--",
          "claude",
          ...args,
        ],
        files,
      }
    : { bin: "claude", args, files };
}

function exclusions(root: string) {
  const paths = new Set<string>();
  for (const dir of personalDirectories()) {
    for (const name of [
      "CLAUDE.md",
      "AGENTS.md",
      "CLAUDE.local.md",
      "rules/**",
    ])
      paths.add(join(dir, name));
  }
  // A checkout under HOME makes the personal .claude directory an ancestor,
  // even with the user settings source disabled.
  while (root !== dirname(root)) {
    root = dirname(root);
    for (const name of [...files, ".claude/rules/**"])
      paths.add(join(root, name));
  }
  return [...paths];
}

function quote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}
export function projectSettings(
  work?: WorkProfile,
  state?: string,
  nativeSubagents?: boolean,
) {
  const log = work && state ? state + ".rules" : undefined;
  const check = log &&
    work && {
      type: "command",
      command: [
        nodeCommand,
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
      autoMemoryEnabled: false,
      pluginConfigs: {
        "cc-plugin-agents-md@builtin": {
          options: { instructionFiles: "claude-md-and-agents-md" },
        },
      },
      claudeMdExcludes: work && exclusions(work.root),
      hooks: check
        ? {
            SessionStart: [
              {
                matcher: "compact",
                hooks: [
                  nativeSubagents === undefined
                    ? check
                    : {
                        ...check,
                        command:
                          check.command +
                          (nativeSubagents ? " native" : " restricted"),
                      },
                ],
              },
            ],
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

// Keep only revision fingerprints. An edit or a new file may precede any Read.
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
    const mode = process.argv[5];
    if (mode === "native" || mode === "restricted")
      console.log(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "SessionStart",
            additionalContext: parallelReminder(mode === "native"),
          },
        }),
      );
    return;
  }
  const file = event.tool_input?.file_path ?? event.tool_input?.notebook_path;
  if (!file) return;
  const personal = personalDirectories();
  const rules = revisions(root, cwd, file, (dir) =>
    files.filter((name) => !personal.has(dirname(join(dir, name)))),
  );
  if (!rules.size) return;
  if (event.hook_event_name === "PostToolUse") {
    // Claude discovers rules below its working directory. Reading a
    // sibling file in the same checkout does not load that branch's rules.
    const read = resolve(cwd, file);
    const observed = [...rules]
      .filter(([path]) => path === read || path.startsWith(cwd + sep))
      .map(([, key]) => key);
    if (observed.length)
      appendFileSync(log, observed.join("\n") + "\n", { mode: 0o600 });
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
