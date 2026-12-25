// Check the private Pi v3 log locally. Reject an incomplete file, a
// disconnected history or an unsupported version. Never export its text.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  opendirSync,
  readdirSync,
  readSync,
  realpathSync,
  unlinkSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

export function revision(dir: string, id: string, cwd: string) {
  if (!/^[\w-]{1,128}$/.test(id)) return;
  let fd;
  try {
    const sessions = join(dir, "sessions");
    if (realpathSync(sessions) !== sessions) return;
    const directory = opendirSync(sessions);
    let path: string | undefined;
    try {
      for (let n = 0; ; n++) {
        const item = directory.readSync();
        if (!item) break;
        if (n >= 10000) return;
        if (!item.name.endsWith("_" + id + ".jsonl")) continue;
        if (path || !item.isFile()) return;
        path = join(sessions, item.name);
      }
    } finally {
      directory.closeSync();
    }
    if (!path) return;
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const stat = fstatSync(fd, { bigint: true });
    if (
      !stat.isFile() ||
      stat.nlink !== 1n ||
      stat.uid !== BigInt(process.getuid!()) ||
      stat.size < 2n ||
      stat.size > BigInt(Number.MAX_SAFE_INTEGER)
    )
      return;
    // A large log can still be reviewed manually. Keep this synchronous
    // check bounded and do not assume that a partial scan is conclusive.
    if (stat.size > 16n * 1024n * 1024n) return;
    const bytes = Buffer.alloc(Number(stat.size));
    if (
      readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length ||
      bytes.at(-1) !== 10
    )
      return;
    const records = bytes.toString("utf8").trimEnd().split("\n");
    const meta = JSON.parse(records[0]);
    if (
      meta.type !== "session" ||
      meta.version !== 3 ||
      meta.id !== id ||
      meta.cwd !== cwd
    )
      return;
    const history = new Map<string, boolean>();
    let hasRequest = false;
    for (let i = 1; i < records.length; i++) {
      const row = JSON.parse(records[i]);
      if (
        typeof row.id !== "string" ||
        !row.id ||
        history.has(row.id) ||
        !row.type ||
        row.type === "session" ||
        (row.parentId !== null && !history.has(row.parentId))
      )
        return;
      if (
        row.type === "message" &&
        (!row.message?.role || row.message.content === undefined)
      )
        return;
      hasRequest =
        !!history.get(row.parentId) ||
        (row.type === "message" &&
          row.message.role === "user" &&
          !!row.message.content.length);
      history.set(row.id, hasRequest);
    }
    if (!hasRequest) return;
    return createHash("sha256")
      .update([path, stat.dev, stat.ino, stat.size, stat.ctimeNs].join(":"))
      .digest("hex");
  } catch {
    return;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// Pi names a log after its start time and the session ID.
export function erase(dir: string, id: string, remove: boolean) {
  if (!/^[\w-]{1,128}$/.test(id)) throw Error("Invalid executor session");
  const sessions = join(dir, "sessions");
  const owner = process.getuid!();
  const folder = lstatSync(sessions, { throwIfNoEntry: false });
  if (!folder) return;
  if (
    !folder.isDirectory() ||
    folder.uid !== owner ||
    realpathSync(sessions) !== sessions
  )
    throw Error("Unsafe executor session directory");
  for (const name of readdirSync(sessions)) {
    if (!name.endsWith("_" + id + ".jsonl")) continue;
    const path = join(sessions, name);
    const st = lstatSync(path);
    if (!st.isFile() || st.uid !== owner || st.nlink !== 1)
      throw Error("Unsafe executor session file");
    if (remove) unlinkSync(path);
  }
}
