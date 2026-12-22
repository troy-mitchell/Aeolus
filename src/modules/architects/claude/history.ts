import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { identity, nativeId, revision } from "../history.ts";
import { publicLine } from "../../../contracts/progress.ts";

export const profile = () =>
  resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"));
export const directory = (cwd: string) =>
  join(profile(), "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));

// Read only a bounded prefix of the parent or one small metadata file.
// Reject links, replacements, short reads and concurrent writes.
function read(root: string, path: string, limit: number, prefix = false) {
  const meta = identity(root, path);
  if (!meta || !meta.size || (!prefix && meta.size > limit)) return;
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (revision(fstatSync(fd)) !== meta.revision) return;
    const buffer = Buffer.alloc(Math.min(meta.size, limit));
    if (
      readSync(fd, buffer, 0, buffer.length, 0) !== buffer.length ||
      identity(root, path)?.revision !== meta.revision
    )
      return;
    return buffer.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

// Project slugs can collide. Confirm the exact parent once on demand.
// Never enumerate children, read their transcripts or parse a notification
// summary. A missing title cannot affect the task's state.
export function restoredTitles(cwd: string, session: string) {
  const root = directory(cwd);
  let verified: boolean | undefined;
  return (task: string) => {
    if (!nativeId.test(session) || !/^[\w-]{1,160}$/.test(task)) return;
    try {
      if (verified === undefined) {
        verified = false;
        const head = read(root, join(root, session + ".jsonl"), 32768, true);
        for (const line of head?.split("\n") ?? []) {
          if (!line) continue;
          const entry = JSON.parse(line);
          if (entry?.type !== "user" || entry.isSidechain || entry.isMeta)
            continue;
          verified = entry.sessionId === session && entry.cwd === cwd;
          break;
        }
      }
      if (!verified) return;
      const path = join(
        root,
        session,
        "subagents",
        "agent-" + task + ".meta.json",
      );
      const meta = read(root, path, 8192);
      if (meta) return publicLine(JSON.parse(meta)?.description, 80);
    } catch {
      // A client may omit these files or use another layout.
    }
  };
}
