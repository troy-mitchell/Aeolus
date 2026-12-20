import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  openSync,
  closeSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  existsSync,
  symlinkSync,
  renameSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
const root = mkdtempSync("/tmp/ae-scratch-");
after(() => rmSync(root, { recursive: true, force: true }));
process.env.AEOLUS_HOME = root;
mkdirSync(join(root, "workers"));
const { Store } = await import("../src/core/db.ts");
const { Scratch } = await import("../src/control/scratch.ts");
const { identity } = await import("../src/core/config.ts");
const close = (db: InstanceType<typeof Store>) => {
  db.db.exec("DELETE FROM owner");
  db.db.close();
};
test(
  "a failed journal reservation leaves no unusable scratch directory",
  { skip: process.platform !== "linux" && "Linux mount evidence required" },
  async () => {
    const db = new Store();
    try {
      const scratch = new Scratch(db);
      db.db.exec(
        "CREATE TEMP TRIGGER no_space BEFORE INSERT ON executor_scratch BEGIN SELECT RAISE(FAIL,'disk full'); END;",
      );
      assert.equal(scratch.allocate("limited", "temporary"), undefined);
      assert(!existsSync(join(root, "scratch", "limited")));
      db.db.exec("DROP TRIGGER no_space");
      const path = scratch.allocate("limited", "temporary")!;
      assert(path);
      db.put("runs", {
        id: "temporary",
        parent: "p",
        attempt: "limited",
        status: "completed",
      });
      db.put("attempts", { id: "limited", run: "temporary", finished: 2 });
      scratch.tick();
      await scratch.drain();
      assert(!existsSync(path));
    } finally {
      close(db);
    }
  },
);
test(
  "final settlement and clean shutdown collect just-finished attempts before the next timer",
  { skip: process.platform !== "linux" && "Linux mount evidence required" },
  async () => {
    const db = new Store();
    try {
      const scratch = new Scratch(db);
      for (const key of ["final", "stopping"]) {
        const path = scratch.allocate(key, key)!;
        const r = { id: key, parent: "turn", attempt: key, status: "running" };
        db.put("runs", r);
        db.put("attempts", { id: key, run: key, started: 1, finished: 5 });
        scratch.tick(10);
        await scratch.drain();
        assert(existsSync(path));
        db.put("runs", { ...r, status: "completed" });
        if (key === "final") {
          scratch.settled();
          scratch.tick(11);
          await scratch.drain();
        } else await scratch.shutdown();
        assert(!existsSync(path));
      }
      const pending = scratch.allocate("still_busy", "unknown")!;
      db.put("runs", {
        id: "unknown",
        attempt: "still_busy",
        status: "uncertain",
      });
      db.put("attempts", { id: "still_busy", run: "unknown", finished: 10 });
      await scratch.shutdown();
      assert(existsSync(pending));
      db.put("runs", {
        id: "unknown",
        attempt: "still_busy",
        status: "failed",
      });
      await scratch.shutdown();
      assert(!existsSync(pending));
    } finally {
      close(db);
    }
  },
);
test(
  "attempt scratch survives restart until terminal, drains without touching siblings or links",
  { skip: process.platform !== "linux" && "Linux mount evidence required" },
  async () => {
    let db = new Store();
    try {
      const lease = new Scratch(db);
      const file = join(root, "user-file");
      writeFileSync(file, "keep");
      const path = lease.allocate("a", "job")!;
      assert(path);
      assert.equal(lease.allocate("a", "job"), undefined);
      assert.equal(lease.allocate("../a", "job"), undefined);
      const sibling = lease.allocate("b", "other")!;
      symlinkSync(file, join(path, "link"));
      writeFileSync(join(path, "build.log"), "out");
      const worker = { id: "a", run: "job", started: 1, finished: 2 };
      db.put("attempts", worker);
      db.put("runs", {
        id: "job",
        parent: "project",
        attempt: "a",
        status: "uncertain",
      });
      lease.tick(1);
      await lease.drain();
      assert(existsSync(path));
      close(db);
      db = new Store();
      const recovered = new Scratch(db);
      db.put("runs", {
        id: "job",
        parent: "project",
        attempt: "a",
        status: "cancelled",
      });
      db.put("attempts", {
        ...worker,
        pid: process.pid,
        birth: identity(process.pid),
      });
      recovered.tick(2);
      await recovered.drain();
      assert(existsSync(path));
      db.put("attempts", worker);
      recovered.tick(6000);
      await recovered.drain();
      assert(!existsSync(path));
      assert(existsSync(sibling));
      assert.equal(readFileSync(file, "utf8"), "keep");
      assert.equal(
        db.db.prepare("SELECT count(*) n FROM executor_scratch").get()?.n,
        1,
      );
    } finally {
      close(db);
    }
  },
);

test(
  "replacement, symlink and missing process evidence cannot authorize scratch cleanup",
  { skip: process.platform !== "linux" && "Linux mount evidence required" },
  async () => {
    const db = new Store();
    try {
      const scratch = new Scratch(db);
      const external = join(root, "user");
      mkdirSync(external);
      for (const name of ["swap", "alias", "pending", "broken"]) {
        const path = scratch.allocate(name, name)!;
        db.put("runs", {
          id: name,
          parent: "p",
          attempt: name,
          status: "failed",
        });
        db.put("attempts", {
          id: name,
          run: name,
          finished: name === "pending" ? undefined : 4,
        });
        if (name === "broken")
          writeFileSync(join(root, "workers", name + ".pid"), "{");
        if (name === "alias" || name === "swap") {
          renameSync(path, path + "-original");
          if (name === "swap") mkdirSync(path, { mode: 0o700 });
          else symlinkSync(external, path);
        }
        writeFileSync(join(path, "untouched"), "keep");
      }
      scratch.tick();
      await scratch.drain();
      for (const name of ["swap", "alias", "pending", "broken"])
        assert(existsSync(join(root, "scratch", name, "untouched")));
    } finally {
      close(db);
    }
  },
);

test(
  "a file still held outside the recorded worker group survives collection and restart",
  { skip: process.platform !== "linux" && "Linux local references required" },
  async () => {
    const db = new Store();
    try {
      const scratch = new Scratch(db);
      const path = scratch.allocate("shared", "held")!;
      const name = join(path, "pending");
      writeFileSync(name, "still in use");
      db.put("runs", {
        id: "held",
        parent: "p",
        attempt: "shared",
        status: "completed",
      });
      db.put("attempts", { id: "shared", run: "held", finished: 4 });
      const file = openSync(name, "r");
      try {
        await scratch.shutdown();
        assert(existsSync(name), "an open file is still in use");
        await new Scratch(db).shutdown();
        assert.equal(readFileSync(name, "utf8"), "still in use");
      } finally {
        closeSync(file);
      }
      const peer = join(root, "scratch", "shared-peer");
      mkdirSync(peer, { mode: 0o700 });
      const other = openSync(peer, "r");
      try {
        await new Scratch(db).shutdown();
        assert(!existsSync(path), "a similarly named directory is unrelated");
        assert(existsSync(peer));
      } finally {
        closeSync(other);
      }
    } finally {
      close(db);
    }
  },
);
