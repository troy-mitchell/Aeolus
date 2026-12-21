import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";

export function readOwned(file: string, secret = false): string | undefined {
  let fd;
  try {
    fd = openSync(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw Error(
      "Cannot read a setup file. Check ownership, links and permissions.",
    );
  }
  try {
    const st = fstatSync(fd);
    if (
      !st.isFile() ||
      st.uid !== process.getuid?.() ||
      st.nlink !== 1 ||
      st.size > 4 * 1024 * 1024 ||
      (secret && st.mode & 0o077)
    )
      throw Error("Use owned regular files. Keep private files at mode 0600.");
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

export function ensureDirectory(dir: string) {
  if (!lstatSync(dir, { throwIfNoEntry: false })) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const st = lstatSync(dir);
  if (!st.isDirectory() || st.uid !== process.getuid?.() || st.mode & 0o022)
    throw Error(
      "Setup requires an owned directory without public or group write access.",
    );
}

function writeNew(path: string, data: string) {
  const fd = openSync(path, "wx", 0o600);
  try {
    writeFileSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function replace(file: string, data: string) {
  ensureDirectory(dirname(file));
  const temp = file + ".tmp-" + randomUUID();
  try {
    writeNew(temp, data);
    renameSync(temp, file);
  } finally {
    if (lstatSync(temp, { throwIfNoEntry: false })) unlinkSync(temp);
  }
}

type Document = {
  original?: string;
  secret: boolean;
  data?: string;
  label?: string;
};

// Capture each input once, including absent files. Review uses this snapshot.
// Install private resources before config.json, which makes them selectable.
export class Changes {
  private files = new Map<string, Document>();
  private config: string;
  constructor(config: string) {
    this.config = config;
  }
  candidate(file: string) {
    return this.files.get(file)?.data ?? this.read(file);
  }
  read(file: string, secret = false) {
    if (!this.files.has(file))
      this.files.set(file, { original: readOwned(file, secret), secret });
    return this.files.get(file)!.original;
  }
  set(file: string, label: string, data: string, secret = false) {
    this.read(file, secret);
    Object.assign(this.files.get(file)!, { label, data });
  }
  private updated() {
    return [...this.files]
      .filter(([, f]) => f.data !== undefined && f.data !== f.original)
      .sort(
        ([a], [b]) => Number(a === this.config) - Number(b === this.config),
      );
  }
  summary() {
    return this.updated().map(([, f]) => ({
      file: f.label!,
      operation: f.original === undefined ? "create" : "update",
    }));
  }
  commit() {
    const updates = this.updated();
    if (!updates.length) return;
    const dir = dirname(this.config);
    ensureDirectory(dir);
    const lock = join(dir, ".setup.lock");
    try {
      mkdirSync(lock, { mode: 0o700 });
    } catch {
      throw Error(
        "Another setup is in progress. Check the .setup.lock directory.",
      );
    }
    const id = randomUUID();
    const done: [string, Document][] = [];
    function recheck(file: string, f: Document) {
      if (readOwned(file, f.secret) !== f.original)
        throw Error("Settings changed during review. Restart setup.");
    }
    try {
      for (const [file, f] of this.files) recheck(file, f);
      for (const [file, f] of updates) {
        ensureDirectory(dirname(file));
        if (f.original !== undefined) writeNew(file + ".bak-" + id, f.original);
      }
      for (const [file, f] of updates) {
        recheck(file, f);
        replace(file, f.data!);
        done.push([file, f]);
      }
    } catch (error) {
      let conflict = false;
      for (const [file, f] of done.reverse()) {
        try {
          if (readOwned(file, f.secret) !== f.data) {
            conflict = true;
            continue;
          }
          if (f.original === undefined) unlinkSync(file);
          else replace(file, f.original);
        } catch {
          conflict = true;
        }
      }
      if (conflict)
        throw Error(
          "Could not safely restore all settings. Review the private .bak-" +
            id +
            " files.",
        );
      throw error;
    } finally {
      rmdirSync(lock);
    }
  }
}
