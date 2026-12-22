import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const sourceRoot = join(import.meta.dirname, "../..");
export const packaged = import.meta.filename.endsWith(".js");

// Explicitly use the launcher for children. Under a private ELF interpreter
// /proc/self/exe (and Node's execPath) can point to the interpreter itself.
export const nodeCommand = packaged
  ? join(sourceRoot, "runtime/node")
  : process.execPath;

// tsc rewrites relative imports, but not arguments to Worker, require,
// or a native client's --extension. Only resolve code-owned entry points.
export function entry(parent: string, relative: string) {
  return fileURLToPath(
    new URL(
      parent.endsWith(".js") ? relative.replace(/\.ts$/, ".js") : relative,
      parent,
    ),
  );
}
