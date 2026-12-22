import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { entry } from "../../../core/runtime.ts";
import type { WorkProfile } from "../../../contracts/profile.ts";
import { projectGuidance } from "../../profiles/index.ts";
import { projectFiles } from "./instructions.ts";

function pathChain({ root, cwd }: WorkProfile) {
  const chain = [cwd];
  for (let dir = cwd; dir !== root;) {
    const parent = dirname(dir);
    if (dir === parent) throw Error("Invalid Pi project root");
    dir = parent;
    chain.unshift(dir);
  }
  return chain;
}

// Pass the native entry points explicitly. Approving the entire project
// would also enable package installation and project model settings.
function extensions(dir: string) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const file = join(dir, name);
      if (name.startsWith(".") || name.endsWith(".d.ts")) return [];
      const stat = statSync(file);
      if (stat.isFile() && /\.[tj]s$/.test(name)) return ["--extension", file];
      if (
        stat.isDirectory() &&
        ["index.ts", "index.js", "package.json"].some((x) =>
          existsSync(join(file, x)),
        )
      )
        return ["--extension", file];
      return [];
    });
}
export function projectArgs(work: WorkProfile) {
  const chain = pathChain(work);
  const args = [
    "--append-system-prompt",
    projectGuidance +
      "\nBefore generating edits or file contents, call aeolus_instructions with the planned file paths (up to 32). Use the native read tool for each listed instruction file. Bash cat or head does not register a read. Wait for results before composing changes, including shell writes. Repeat discovery for new targets and after compaction.",
  ];
  if (work.instructionsFile)
    args.push("--append-system-prompt", work.instructionsFile);
  const loaded = new Set<string>();
  for (const dir of chain) {
    for (const name of projectFiles(dir)) {
      const file = join(dir, name);
      if (!statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
      const key = realpathSync(file);
      if (!loaded.has(key)) args.push("--append-system-prompt", file);
      loaded.add(key);
    }
    args.push(...extensions(join(dir, ".pi/extensions")));
  }
  // Pi gives the first skill with a given name precedence.
  for (const dir of chain.reverse()) {
    for (const folder of [".pi/skills", ".agents/skills"]) {
      const path = join(dir, folder);
      if (statSync(path, { throwIfNoEntry: false })?.isDirectory())
        args.push("--skill", path);
    }
  }
  if (work.skills) args.push("--skill", work.skills);
  args.push(
    "--extension",
    entry(import.meta.url, "./instructions.ts"),
    "--aeolus-root",
    work.root,
  );
  return args;
}

// Pi has no per-invocation MCP file option. Present the shared file at
// its native location without creating a second persistent configuration.
// Rebind the real session directory so a revision sees the original task.
export function withServers(
  args: string[],
  dir: string,
  sessions: string,
  file: string,
  command = "pi",
) {
  const mounts = [
    "--overlay-src",
    dir,
    "--tmp-overlay",
    dir,
    "--bind",
    sessions,
    sessions,
  ];
  const auth = join(dir, "auth.json");
  if (existsSync(auth)) mounts.push("--bind", auth, auth);
  return {
    command: "/usr/bin/bwrap",
    args: [
      "--die-with-parent",
      "--dev-bind",
      "/",
      "/",
      ...mounts,
      "--ro-bind",
      file,
      join(dir, "mcp.json"),
      "--",
      command,
      ...args,
      "--extension",
      "builtin:mcp",
    ],
  };
}
