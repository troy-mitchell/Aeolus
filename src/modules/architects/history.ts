import { createHash } from "node:crypto";
import { lstatSync, realpathSync, type Stats } from "node:fs";
import { isAbsolute, relative } from "node:path";

export const nativeId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export function digest(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

// Never follow a native path outside the configured local history store.
// Recheck the revision after loading the visible messages.
export function identity(root: string, path: string) {
  const child = relative(root, path);
  if (
    !child ||
    child.startsWith("..") ||
    isAbsolute(child) ||
    !isAbsolute(path)
  )
    return;
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (
    !stat?.isFile() ||
    stat.nlink !== 1 ||
    stat.uid !== process.getuid!() ||
    realpathSync(path) !== path
  )
    return;
  return {
    revision: revision(stat),
    backing: {
      id: digest([stat.dev, stat.ino, stat.birthtimeMs].join("/")),
      size: stat.size,
    },
    size: stat.size,
    updatedAt: Math.floor(stat.mtimeMs),
  };
}
export function revision(stat: Stats) {
  return digest(
    [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join("/"),
  );
}
export function content(value: unknown) {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .filter((b) => b?.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
}
