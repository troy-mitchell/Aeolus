import { execFile, execFileSync } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";

// Never let daemon launch variables redirect Git to an unrelated index,
// working tree or repository. No prompts, smudge downloads or project hooks.
function environment(cwd: string) {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env))
    if (!key.startsWith("GIT_")) env[key] = value;
  return {
    cwd,
    env: {
      ...env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_LFS_SKIP_SMUDGE: "1",
      GIT_NO_LAZY_FETCH: "1",
    },
    maxBuffer: 1024 * 1024,
    timeout: 2000,
  };
}
const flags = [
  "--no-optional-locks",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "submodule.recurse=false",
  "-c",
  "gc.auto=0",
];
export function git(cwd: string, ...args: string[]) {
  try {
    return execFileSync("git", [...flags, ...args], {
      ...environment(cwd),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trimEnd();
  } catch {
    throw Error("Git could not verify the worktree");
  }
}
export function change(
  cwd: string,
  args: string[],
  done: (success: boolean) => void,
) {
  return execFile(
    "git",
    [...flags, ...args],
    { ...environment(cwd), timeout: 120000, killSignal: "SIGKILL" },
    (err) => done(!err),
  );
}
export function identityOf(path: string, privateDir = false) {
  const st = lstatSync(path, { bigint: true });
  if (
    !st.isDirectory() ||
    realpathSync(path) !== path ||
    (privateDir &&
      (st.uid !== BigInt(process.getuid!()) || (st.mode & 0o077n) !== 0n))
  )
    throw Error("Workspace directory changed");
  return st.dev + ":" + st.ino + ":" + st.birthtimeNs;
}
export function current(cwd: string) {
  const oid = git(cwd, "rev-parse", "--verify", "HEAD^{commit}");
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid))
    throw Error("Invalid Git revision");
  return oid;
}
export function branch(cwd: string) {
  return git(cwd, "symbolic-ref", "--quiet", "HEAD");
}
export function clean(cwd: string, ignored = false) {
  return !git(
    cwd,
    "status",
    "--porcelain=v1",
    "--untracked-files=all",
    "--ignore-submodules=none",
    ...(ignored ? ["--ignored"] : []),
    "-z",
  );
}
export function common(cwd: string) {
  if (git(cwd, "rev-parse", "--show-toplevel") !== cwd)
    throw Error("Invalid Git root");
  const dir = git(
    cwd,
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  );
  identityOf(dir);
  const registered = git(cwd, "worktree", "list", "--porcelain", "-z").split(
    "\0",
  );
  if (!registered.includes("worktree " + cwd))
    throw Error("Unregistered checkout");
  const marker = lstatSync(join(cwd, ".git"));
  if (!marker.isFile() && !marker.isDirectory())
    throw Error("Unsafe Git marker");
  return dir;
}
