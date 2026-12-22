import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

// Discovery must not depend on which project or shell started the daemon.
// Preserve a wrapper's absolute entry path, deduplicating its real target.
export function commands(name: string, path = process.env.PATH ?? "") {
  const paths = isAbsolute(name)
    ? [name]
    : path
        .split(":")
        .filter(isAbsolute)
        .map((dir) => join(dir, name));
  const found = new Map<string, string>();
  for (const file of paths) {
    try {
      const real = realpathSync(file);
      if (found.has(real) || !statSync(real).isFile()) continue;
      accessSync(real, constants.X_OK);
      found.set(real, file);
    } catch {
      // Missing, inaccessible or a broken link.
    }
  }
  return [...found.values()];
}

export const installed = (name: string) => commands(name).length !== 0;
