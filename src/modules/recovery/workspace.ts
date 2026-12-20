import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import type { Subject } from "../../core/db.ts";

// Snapshot only the revision. Local edits can come from other writers.
export function revision(s: Subject) {
  if (!existsSync(join(s.key, ".git"))) return;
  try {
    const head = execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
      cwd: s.key,
      encoding: "utf8",
      timeout: 1000,
      maxBuffer: 1024,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)) return head;
  } catch {
    // An unborn branch or unavailable Git client has no verified revision.
    return;
  }
}

// A wait relinquishes the writer claim. Compare revision, index, dirty path
// metadata and checkout identity before automatic recovery. Never read file
// contents, follow project symlinks or persist filenames in the wait state.
export function fingerprint(s: Pick<Subject, "cwd" | "key">) {
  const hash = createHash("sha256");
  const deadline = performance.now() + 1500;
  let remaining = 12000;
  const metadata = (path: string) => {
    if (--remaining < 0 || performance.now() > deadline)
      throw Error("Workspace too large");
    const st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    hash.update(
      JSON.stringify([
        path,
        String(st?.dev),
        String(st?.ino),
        String(st?.mode),
        String(st?.size),
        String(st?.ctimeNs),
      ]),
    );
    return st;
  };
  function directory(path: string, nested = false) {
    const marker = lstatSync(join(path, ".git"), { throwIfNoEntry: false });
    if (marker) {
      if (!marker.isDirectory() && !marker.isFile())
        throw Error("Unsafe Git marker");
      return checkout(path, nested);
    }
    for (const name of readdirSync(path).sort()) {
      const file = join(path, name);
      if (metadata(file)?.isDirectory()) directory(file);
    }
  }
  function checkout(rootPath: string, nested: boolean) {
    if (performance.now() > deadline) throw Error("Workspace too large");
    const status = execFileSync(
      "git",
      [
        "--no-optional-locks",
        "-c",
        "core.fsmonitor=false",
        "status",
        "--porcelain=v2",
        "--branch",
        "--no-ahead-behind",
        "--no-renames",
        "--untracked-files=all",
        "-z",
      ],
      {
        cwd: rootPath,
        encoding: "utf8",
        timeout: Math.max(1, Math.ceil(deadline - performance.now())),
        maxBuffer: 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    if (nested && status.startsWith("# branch.oid (initial)"))
      throw Error("Unborn nested checkout");
    hash.update(status);
    for (const line of status.split("\0")) {
      if (!line || line.startsWith("# ")) continue;
      const fields = line[0] === "1" ? 8 : line[0] === "u" ? 10 : 1;
      const path = line.split(" ").slice(fields).join(" ");
      if (!path || path.includes("\ufffd") || path.split("/").includes(".."))
        throw Error("Invalid path");
      const file = join(rootPath, path.replace(/\/$/, ""));
      if (metadata(file)?.isDirectory()) {
        if (!line.startsWith("? ") || realpathSync(file) !== file)
          throw Error("Unknown checkout");
        directory(file, true);
      }
    }
  }
  try {
    if (realpathSync(s.cwd) !== s.cwd || realpathSync(s.key) !== s.key) return;
    const root = lstatSync(s.key, { bigint: true });
    hash.update(root.dev + ":" + root.ino);
    directory(s.key);
    if (performance.now() > deadline) return;
    return hash.digest("hex");
  } catch {
    return;
  }
}
