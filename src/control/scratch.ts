// One disposable directory per executor attempt. Never accept a path from
// a job. An optional, private journal survives a daemon restart or downgrade.
import { join } from "node:path";
import {
  mkdirSync,
  lstatSync,
  readFileSync,
  realpathSync,
  rmdirSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { home } from "../core/config.ts";
import { settle, writers } from "../core/cleanup.ts";
import type { Store } from "../core/db.ts";
import { alive, childGroupAlive } from "../modules/recovery/index.ts";
import { read } from "./inputs.ts";
import { references } from "./references.ts";

function directory(path: string) {
  const st = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  if (!st) return;
  if (
    !st.isDirectory() ||
    st.uid !== BigInt(process.getuid!()) ||
    (st.mode & 0o077n) !== 0n ||
    realpathSync(path) !== path
  )
    throw Error("Unsafe scratch directory");
  return st.dev + ":" + st.ino + ":" + st.birthtimeNs;
}

export function mounted(path: string) {
  // rm must never cross a bind mount, even one on the same device.
  if (process.platform !== "linux") return true;
  return readFileSync("/proc/self/mountinfo", "utf8")
    .split("\n")
    .some((line) => {
      const target = line
        .split(" ")[4]
        ?.replace(/\\([0-7]{3})/g, (_, code) =>
          String.fromCharCode(parseInt(code, 8)),
        );
      return target === path || target?.startsWith(path + "/");
    });
}

export class Scratch {
  private readonly db: Store;
  private readonly root = join(home, "scratch");
  private collecting?: Promise<void>;
  private next = 0;
  constructor(db: Store) {
    this.db = db;
  }

  allocate(attempt: string, run: string) {
    if (!/^[\w-]{1,128}$/.test(attempt) || process.platform !== "linux") return;
    const dir = join(this.root, attempt);
    try {
      if (!directory(this.root)) mkdirSync(this.root, { mode: 0o700 });
      const owner = directory(this.root);
      if (!owner) return;
      mkdirSync(dir, { mode: 0o700 });
      try {
        const key = directory(dir);
        if (!key) throw Error("Missing scratch directory");
        this.db.db
          .prepare("INSERT INTO executor_scratch VALUES(?,?,?,?)")
          .run(attempt, run, owner, key);
        this.next = 0;
        return dir;
      } catch {
        // Only remove the empty directory just created by this call.
        rmdirSync(dir);
      }
    } catch {
      // An optional optimization cannot authorize reuse of a stale directory.
    }
  }

  // Signal from settlement inside a transaction. Never reclaim files
  // before the commit, even if a later step rolls the transaction back.
  settled() {
    this.next = 0;
  }
  async shutdown() {
    await this.drain();
    if (!this.db.db.isOpen) return;
    this.settled();
    this.tick();
    await this.drain();
  }
  tick(now = Date.now()) {
    if (this.collecting || now < this.next) return;
    this.next = now + 5000;
    this.collecting = this.collect()
      .catch(() => {})
      .finally(() => {
        this.collecting = undefined;
      });
  }
  async drain() {
    await this.collecting;
  }

  private async collect() {
    const sql = this.db.db;
    // A deletion removes the run and the attempt and records the directory.
    // It needs settled runs and knows the workers that still exist.
    const eligible = sql.prepare(
      `SELECT e.*,a.body AS worker FROM executor_scratch e
   LEFT JOIN runs r ON r.id=e.run LEFT JOIN attempts a ON a.id=e.attempt
   WHERE EXISTS (SELECT 1 FROM deletion_journal WHERE kind='scratch' AND id=e.attempt) OR
   (json_extract(r.body,'$.status') IN ('completed','failed','cancelled')
   AND json_extract(a.body,'$.run')=e.run AND json_extract(a.body,'$.finished') IS NOT NULL)`,
    );
    const paths = new Set(
      eligible.all().map((row) => join(this.root, String(row.attempt))),
    );
    if (!paths.size) return;
    const busy = await references(paths);
    if (!sql.isOpen) return;
    // Revalidate settlement and directory identity after yielding to I/O.
    for (const row of eligible.all()) {
      if (!sql.isOpen) return;
      try {
        const attempt = String(row.attempt);
        if (
          !/^[\w-]{1,128}$/.test(attempt) ||
          directory(this.root) !== row.owner
        )
          continue;
        if (row.worker) {
          const worker = JSON.parse(String(row.worker));
          if (worker.id !== attempt || alive(worker)) continue;
        } else if (writers(this.db).attempts.has(attempt)) continue;
        const pid = join(home, "workers", attempt + ".pid");
        const group = read<{ pid?: number; birth?: string }>(pid);
        if (
          (!group && lstatSync(pid, { throwIfNoEntry: false })) ||
          (group && (alive(group) || childGroupAlive(group)))
        )
          continue;
        const path = join(this.root, attempt);
        if (!paths.has(path) || busy.has(path)) continue;
        const key = directory(path);
        if (key) {
          if (key !== row.identity || mounted(path)) continue;
          await rm(path, { recursive: true, force: false });
        }
        if (!sql.isOpen) return;
        sql
          .prepare(
            "DELETE FROM executor_scratch WHERE attempt=? AND identity=?",
          )
          .run(attempt, String(row.identity));
        settle(this.db, "scratch", attempt);
      } catch {
        // Retain the handle for a later pass. Never try another location.
      }
    }
  }
}
