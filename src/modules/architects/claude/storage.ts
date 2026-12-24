// What Claude Code keeps for exactly one session below its profile. The
// client documents these places and removes them by age itself. See
// https://code.claude.com/docs/en/claude-directory#application-data
import {
  lstatSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { setImmediate as pause } from "node:timers/promises";
import { nativeId } from "../history.ts";
import { directory, profile } from "./history.ts";

// Each holds one directory with the name of the session.
const folders = [
  "dev-mods",
  "file-history",
  "image-cache",
  "session-env",
  "tasks",
  "uploads",
];

const present = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });
function names(path: string) {
  try {
    return readdirSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

// Everything except the transcript itself. Subagent transcripts and large
// tool results are in the directory beside it.
function places(cwd: string, id: string) {
  const project = directory(cwd);
  return [
    join(project, id),
    // Earlier transcripts of the session that the client set aside.
    ...names(project)
      .filter(
        (name) =>
          name.startsWith(id + ".jsonl.superseded-") ||
          (name.startsWith(id + ".orphaned-") && name.endsWith(".jsonl")),
      )
      .map((name) => join(project, name)),
    ...folders.map((name) => join(profile(), name, id)),
    join(profile(), "debug", id + ".txt"),
  ];
}

// The client can resume a session from another project directory too. A
// transcript there means that the session still exists.
export function remains(cwd: string, id: string) {
  if (!nativeId.test(id)) return;
  const projects = join(profile(), "projects");
  const found = names(projects).map((name) => join(projects, name, id));
  if (found.some((path) => present(path + ".jsonl"))) return "session";
  if ([...found, ...places(cwd, id)].some(present)) return "data";
}

type Item = { path: string; key: string; directory: boolean };

// A link, a second name or another owner means that the data does not
// belong to this session alone. Never follow it.
function inspect(path: string): Item | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  const directory = stat.isDirectory();
  if (
    (!directory && (!stat.isFile() || stat.nlink !== 1)) ||
    stat.uid !== process.getuid!() ||
    stat.dev !== lstatSync(realpathSync(profile())).dev ||
    realpathSync(path) !== path
  )
    throw Error("Unsafe Claude session data");
  return { path, key: stat.dev + ":" + stat.ino, directory };
}

// Check everything before the first change, contents before their directory.
export async function collect(cwd: string, id: string, signal: AbortSignal) {
  if (!nativeId.test(id)) throw Error("Invalid Claude session");
  const items: Item[] = [];
  let count = 0;
  async function visit(path: string) {
    // A large tree must not hold up the daemon.
    if (++count % 256 === 0) await pause();
    signal.throwIfAborted();
    const item = inspect(path);
    if (!item) return;
    if (item.directory)
      for (const name of readdirSync(path)) await visit(join(path, name));
    items.push(item);
  }
  for (const path of places(cwd, id)) await visit(path);
  return items;
}

// Remove only what was checked. A new file keeps its directory in place.
export async function discard(items: Item[], signal: AbortSignal) {
  for (const [n, { path, key, directory }] of items.entries()) {
    if (n % 256 === 255) await pause();
    signal.throwIfAborted();
    const item = inspect(path);
    if (!item) continue;
    if (item.key !== key || item.directory !== directory)
      throw Error("Claude session data changed");
    if (directory) rmdirSync(path);
    else unlinkSync(path);
  }
}
