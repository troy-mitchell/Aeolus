import { createHash } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

// Native startup covers root through cwd. Walk only the remaining branch
// of the target path, including the parents of a directory yet to be created.
export function revisions(
  root: string,
  cwd: string,
  file: string,
  files: readonly string[] | ((dir: string) => readonly string[]),
) {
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
    for (const name of typeof files === "function" ? files(dir) : files) {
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
