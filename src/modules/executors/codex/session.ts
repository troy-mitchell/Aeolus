// One directory for each executor session. It is the CODEX_HOME of its tasks
// and holds everything Codex keeps about them, so removing it is complete.
import {
  lstatSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { stateDirectory } from "./profile.ts";

export const threadId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function sessionDirectory(alias: string, state: string, id: string) {
  if (!/^[\w-]{1,128}$/.test(id)) throw Error("Invalid executor session");
  return join(stateDirectory(alias, state), "sessions", id);
}

// Codex chooses the ID of a thread. Remember it before the first request.
export type Thread = { thread: string; instructions: string };

export function saveThread(dir: string, value: Thread) {
  const file = join(dir, "thread.json");
  writeFileSync(file + ".tmp", JSON.stringify(value), { mode: 0o600 });
  renameSync(file + ".tmp", file);
}

/** Never start a revision in another thread. */
export function savedThread(dir: string): Thread {
  let value: any;
  try {
    value = JSON.parse(readFileSync(join(dir, "thread.json"), "utf8"));
  } catch {
    // Missing or damaged.
  }
  if (typeof value?.thread !== "string" || !threadId.test(value.thread))
    throw Error("The Codex session of this assignment is missing");
  return value;
}

/** Remove one session, or only check that this is safe. Keep the login. */
export function erase(
  alias: string,
  state: string,
  id: string,
  remove: boolean,
) {
  const dir = sessionDirectory(alias, state, id);
  for (const path of [join(dir, "../.."), join(dir, ".."), dir]) {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return;
    if (!stat.isDirectory() || stat.uid !== process.getuid?.())
      throw Error("Unsafe Codex session directory");
  }
  // Links below the directory are removed, never followed.
  if (remove) rmSync(dir, { recursive: true });
}
