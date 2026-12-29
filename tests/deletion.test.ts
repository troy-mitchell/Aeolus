import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { Exchange } from "../src/core/db.ts";
import type { Notice } from "../src/core/inbox.ts";
// @ts-expect-error Browser modules run directly without a compilation step.
import { messages } from "../client/model.js";
// @ts-expect-error Browser modules run directly without a compilation step.
import { readable } from "../client/reading.js";
import {
  deletionFixture,
  git,
  safe,
  secret,
  stateFiles,
  write,
} from "./deletion-fixture.ts";
const { home, identity } = await import("../src/core/config.ts");
const { artifacts, forget } = await import("../src/core/cleanup.ts");

type Fixture = ReturnType<typeof deletionFixture>;
type Seeded = Awaited<ReturnType<Fixture["seed"]>>;
const linux = {
  skip: process.platform !== "linux" && "Linux evidence required",
};

// The transaction alone, so that a test can act before the files go.
const erase = ({ f }: Fixture, { s }: Seeded) =>
  f.db.tx(() => forget(f.db, s.id, artifacts(f.db, s.id)));

for (const from of ["console", "client", "client without the console"])
  test(
    `a deletion from the ${from} leaves only the tombstone and touches nothing else`,
    linux,
    async (t) => {
      const d = deletionFixture(t);
      const { f } = d;
      const waiting = from !== "console";
      const other = await d.seed("Parser", safe, waiting);
      // Its scratch directory is still in use and not due for collection.
      f.db.put("attempts", { id: other.work, run: other.child, started: 1 });
      const c = await d.seed("Compiler", secret, waiting);
      assert(d.recorded(c).length > 20 && d.stored(c).length > 50);
      f.db.db.exec("UPDATE main_summary SET summary=''");
      const before = [d.recorded(other), d.stored(other)];
      // The console turn that asked for the deletion names its target.
      let own: string[] = [];
      const allowed = ["deleted_subjects", "executor_state", "inbox"];
      if (from === "console") {
        const x = await d.confirm(c.s);
        assert.equal(x.kind, "managed", x.answer);
        own = f.db
          .all<Exchange>("exchanges")
          .filter((e) => e.text === "Delete Compiler" || e.id === x.id)
          .map((e) => e.id);
        assert.equal(own.length, 2);
      } else {
        if (from !== "client") f.dispatcher.stage = undefined;
        const { stamp, ...shown } = await d.preview(c.s);
        assert.deepEqual(shown, {
          subjectId: c.s.id,
          title: "Compiler",
          cwd: c.s.cwd,
          // A question, a queued message, a quota wait and a held message.
          waiting: 4,
          sessions: {
            client: "claude",
            created: 3,
            adopted: 0,
            unsupported: 0,
            clients: [
              { client: "claude", created: 2, adopted: 0, unsupported: 0 },
              { client: "codex", created: 1, adopted: 0, unsupported: 0 },
            ],
          },
          worktrees: [{ path: c.unmerged.path, branch: c.unmerged.branch }],
        });
        const { status, body } = await d.remove(c.s, { stamp });
        assert.equal(status, 202, body.error);
        assert.deepEqual(body, { subjectId: c.s.id, throughSeq: f.db.seq() });
        // The receipt and the event carry the ID of the tombstone.
        allowed.push("events", "receipts");
      }
      await d.settle();
      // The console asks for native sessions separately and keeps them here.
      const removed = from === "console" ? [] : c.sessions;
      assert.deepEqual(d.native.removals.sort(), [...removed].sort());
      assert.deepEqual(
        [...d.native.stored.keys()].sort(),
        [...other.sessions, ...c.sessions]
          .filter((id) => !removed.includes(id))
          .sort(),
      );
      const left = d
        .recorded(c)
        .filter((row) => !own.some((id) => row.includes(id)))
        .map((row) => row.split(" ")[0]);
      assert.deepEqual(left.sort(), allowed.sort());
      assert(!JSON.stringify(d.recorded(c)).includes(secret));
      for (const row of d.recorded(c))
        if (!row.startsWith("executor_state "))
          assert(
            c.ids.slice(1).every((id) => !row.includes(id)),
            row,
          );
      assert.deepEqual(
        d.stored(c).map(([name]) => name),
        [`drafts/draft-${c.s.id}.retired`],
      );
      assert.deepEqual([d.recorded(other), d.stored(other)], before);
      // Nothing is left between the rows either once the file is rebuilt.
      const copy = join(home, "copy.sqlite");
      f.db.db.prepare("VACUUM INTO ?").run(copy);
      assert(!readFileSync(copy, "latin1").includes(secret));
      assert(readFileSync(copy, "latin1").includes(safe));
      // The project keeps its history and the unmerged branch.
      const { cwd } = c.s;
      assert.equal(git(cwd, "log", "--format=%s", "dev"), "initial");
      assert(!existsSync(c.clean.directory));
      assert.equal(
        git(cwd, "branch", "--list", "aeolus/*", "--format=%(refname:short)"),
        c.unmerged.branch,
      );
      assert.equal(
        git(c.unmerged.path, "log", "-1", "--format=%s"),
        secret + " work",
      );
      const [notice, ...more] = d.notices().filter((n) => n.kind === "review");
      assert.equal(more.length, 0);
      const text = d.message(notice);
      assert.match(text, /Deleted · Compiler\. Worktrees with unmerged/);
      assert(text.includes(c.unmerged.path + " · " + c.unmerged.branch));
      assert(!text.includes(c.clean.branch));
    },
  );

test(
  "a worker that still writes after its result leaves no file",
  linux,
  async (t) => {
    const d = deletionFixture(t);
    const c = await d.seed("Compiler", secret);
    const { f } = d;
    // Write again on each line of input, the last time just before the exit.
    const late = (names: string[]) =>
      spawn(
        process.execPath,
        [
          "-e",
          `const { writeFileSync } = require("node:fs");
        const names = ${JSON.stringify(names.map((n) => join(home, n)))};
        const put = () => names.forEach((n) => writeFileSync(n, "late"));
        process.stdin.on("data", () => { put(); process.stdout.write("done\\n"); });
        process.stdin.on("end", () => { put(); process.exit(); });
        process.stdout.write("ready\\n");`,
        ],
        { stdio: ["pipe", "pipe", "inherit"], detached: true },
      );
    const worker = late([`workers/${c.attempt}.done`]);
    const client = late([
      `workers/${c.work}.activity`,
      `workers/${c.work}.service`,
      c.log,
    ]);
    t.after(() => {
      worker.kill("SIGKILL");
      client.kill("SIGKILL");
    });
    await Promise.all([
      once(worker.stdout!, "data"),
      once(client.stdout!, "data"),
    ]);
    const birth = (pid?: number) => identity(pid!)!;
    f.db.put("attempts", {
      ...f.db.get<{ id: string }>("attempts", c.attempt),
      pid: worker.pid,
      birth: birth(worker.pid),
    } as { id: string });
    write(
      `workers/${c.work}.pid`,
      JSON.stringify({ pid: client.pid, birth: birth(client.pid) }),
    );
    erase(d, c);
    let now = Date.now();
    const pass = async () => {
      now += 6000;
      f.dispatcher.deletions.tick(now);
      f.dispatcher.scratch.tick(now);
      await f.dispatcher.scratch.drain();
      f.dispatcher.worktrees.tick(now);
    };
    const names = () => d.stored(c).map(([name]) => name);
    const marker = `drafts/draft-${c.s.id}.retired`;
    const waiting = [marker, `scratch/${c.work}/`];
    for (const restart of [false, true]) {
      await pass();
      assert.deepEqual(
        names().filter((n) => !n.startsWith("scratch/" + c.work + "/build")),
        waiting,
      );
      // A live process keeps its scratch directory and the worktrees.
      assert(existsSync(c.clean.path));
      for (const child of [worker, client]) {
        const written = once(child.stdout!, "data");
        child.stdin!.write("again\n");
        await written;
      }
      assert.equal(names().length, waiting.length + 6);
      if (restart) f.restart();
    }
    for (const child of [worker, client]) {
      const gone = once(child, "exit");
      child.stdin!.end();
      await gone;
    }
    assert(existsSync(join(home, c.log)));
    await d.settle();
    assert.deepEqual(names(), [marker]);
    assert.throws(() => f.db.run(c.child));
    assert.equal(f.db.db.prepare("SELECT count(*) n FROM runs").get()!.n, 0);
  },
);

test(
  "a crash halfway through the files is finished at the next start",
  linux,
  async (t) => {
    const d = deletionFixture(t);
    const c = await d.seed("Compiler", secret);
    const half = d.stored(c).filter(([name]) => name.startsWith("workers/"));
    erase(d, c);
    for (const [i, [name]] of half.entries())
      if (i % 2) unlinkSync(join(home, name));
    rmSync(c.scratch, { recursive: true });
    assert.equal(d.stored(c).length > 20, true);
    d.f.restart();
    assert.deepEqual(
      d.stored(c).filter(([name]) => name.startsWith("workers/")),
      [],
    );
    await d.settle();
    assert.deepEqual(
      d.stored(c).map(([name]) => name),
      [`drafts/draft-${c.s.id}.retired`],
    );
  },
);

test("an unsafe file blocks the deletion and a later one is reported once", async (t) => {
  const d = deletionFixture(t);
  const { f } = d;
  const c = await d.seed("Compiler", secret);
  const outside = join(c.s.cwd, "file");
  const paths = [`workers/${c.work}.service`, c.log];
  for (const name of paths) {
    const path = join(home, name);
    renameSync(path, path + ".original");
    symlinkSync(outside, path);
    assert.throws(() => erase(d, c), /Unsafe/, name);
    assert(f.db.subject(c.s.id));
    unlinkSync(path);
    renameSync(path + ".original", path);
  }
  const log = join(home, c.log);
  erase(d, c);
  unlinkSync(log);
  symlinkSync(outside, log);
  const reviews = () => d.notices().filter((n) => n.kind === "review");
  let now = Date.now();
  for (let n = 0; n < 5; n++) f.dispatcher.deletions.tick((now += 1000));
  assert.equal(reviews().length, 1);
  assert.match(d.message(reviews()[0]), /File cleanup failed/);
  const told = f.db.snapshot().entries.filter((e) => /File cl/.test(e.text));
  assert.equal(told.length, 1);
  // The report belongs to no turn. A client opens it from the listener's
  // timeline and reads it by that visit only.
  const { body: state } = await d.http("snapshot");
  const notice = state.inbox.find((n: Notice) => n.id === reviews()[0].id);
  const row = messages(state, "main").find((r: any) => r.id === notice.id);
  assert(row && row.run === undefined, JSON.stringify(row));
  assert.equal(readable(state, row, notice), false);
  assert.equal(readable(state, row, notice, true), true);
  assert.equal(readFileSync(outside, "utf8"), "source");
  unlinkSync(log);
  f.restart();
  await d.settle();
  assert.equal(
    f.db.db.prepare("SELECT count(*) n FROM local_cleanup").get()!.n,
    0,
  );
});

test("a replaced scratch directory is not followed", linux, async (t) => {
  const d = deletionFixture(t);
  const c = await d.seed("Compiler", secret);
  const other = await d.seed("Parser", safe);
  const user = join(c.s.cwd, "user");
  mkdirSync(user);
  writeFileSync(join(user, "only copy"), "keep");
  erase(d, c);
  erase(d, other);
  rmSync(c.scratch, { recursive: true });
  symlinkSync(user, c.scratch);
  rmSync(other.scratch, { recursive: true });
  mkdirSync(other.scratch, { mode: 0o700 });
  writeFileSync(join(other.scratch, "foreign"), "keep");
  const left = () =>
    d.f.db.db.prepare("SELECT DISTINCT kind FROM deletion_journal").all();
  await d.settle(() => left().length === 1);
  d.f.dispatcher.scratch.settled();
  d.f.dispatcher.scratch.tick();
  await d.f.dispatcher.scratch.drain();
  assert.equal(readFileSync(join(user, "only copy"), "utf8"), "keep");
  assert(lstatSync(c.scratch).isSymbolicLink());
  assert(existsSync(join(other.scratch, "foreign")));
  assert.equal(left()[0].kind, "scratch");
});

test("an executor session that another conversation uses is kept", async (t) => {
  const d = deletionFixture(t);
  const c = await d.seed("Compiler", secret);
  const other = await d.seed("Parser", safe);
  d.f.db.put("runs", {
    ...d.f.db.run(other.child),
    executorSession: c.executorSession,
  });
  erase(d, c);
  await d.settle();
  assert(existsSync(join(home, c.log)));
  assert.equal(
    [...stateFiles().keys()].filter((n) => n.includes(c.work)).length,
    0,
  );
});

test(
  "only a worktree without work of its own is released",
  linux,
  async (t) => {
    const d = deletionFixture(t);
    const { f } = d;
    const cwd = d.newProject("tools");
    const s = d.create("Tools", cwd);
    const { runId } = f.db.enqueue(s, "Work");
    const commit = (path: string, name: string) => {
      writeFileSync(join(path, name), name);
      git(path, "add", name);
      git(path, "commit", "-qm", name);
    };
    const kinds = {
      untouched: () => {},
      merged: ({ path, branch }: { path: string; branch: string }) => {
        commit(path, "merged");
        git(cwd, "merge", "-q", branch);
      },
      committed: ({ path }: { path: string }) => commit(path, "committed"),
      untracked: ({ path }: { path: string }) =>
        writeFileSync(join(path, "new"), "new"),
      ignored: ({ path }: { path: string }) =>
        writeFileSync(join(path, "ignored"), "build"),
      replaced: ({ path }: { path: string }) => {
        renameSync(path, path + "-moved");
        mkdirSync(path);
      },
      emptied: ({ path }: { path: string }) =>
        git(cwd, "worktree", "remove", path),
    };
    const jobs = new Map<string, Awaited<ReturnType<typeof d.job>>>();
    for (const [name, act] of Object.entries(kinds)) {
      const item = await d.job(s, runId);
      jobs.set(name, item);
      act(item);
    }
    finishAll();
    function finishAll() {
      f.db.put("runs", { ...f.db.run(runId), status: "completed" });
    }
    const gone = ["untouched", "merged", "emptied"];
    const kept = ["committed", "untracked", "ignored", "replaced"];
    assert.deepEqual(
      f.dispatcher.worktrees
        .leftovers(s.id)
        .map(({ path }) => path)
        .sort(),
      kept.map((name) => jobs.get(name)!.path).sort(),
    );
    f.db.tx(() => forget(f.db, s.id, artifacts(f.db, s.id)));
    await d.settle();
    const branches = git(cwd, "branch", "--format=%(refname:short)").split(
      "\n",
    );
    for (const name of gone) {
      assert(!existsSync(jobs.get(name)!.directory), name);
      assert(!branches.includes(jobs.get(name)!.branch), name);
    }
    const reviews = d.notices().filter((n) => n.kind === "review");
    assert.equal(reviews.length, 1);
    const text = d.message(reviews[0]);
    for (const name of kept) {
      const { path, branch } = jobs.get(name)!;
      assert(existsSync(path), name);
      assert(branches.includes(branch), name);
      assert(text.includes(path + " · " + branch), name);
    }
    for (const name of gone) assert(!text.includes(jobs.get(name)!.path), name);
    assert.equal(git(cwd, "status", "--porcelain"), "");
    assert.equal(git(cwd, "log", "-1", "--format=%s"), "merged");
  },
);

test(
  "a worktree release survives a crash and a person in the directory",
  linux,
  async (t) => {
    const d = deletionFixture(t);
    const { f } = d;
    const cwd = d.newProject("tools");
    const s = d.create("Tools", cwd);
    const { runId } = f.db.enqueue(s, "Work");
    const used = await d.job(s, runId);
    const crashed = await d.job(s, runId);
    f.db.put("runs", { ...f.db.run(runId), status: "completed" });
    f.db.tx(() => forget(f.db, s.id, artifacts(f.db, s.id)));
    // Git finished, but the daemon stopped before it recorded that.
    const update = (id: string, change: (checkout: any) => void) => {
      const row = f.db.db
        .prepare(
          "SELECT body FROM deletion_journal WHERE kind='worktree' AND id=?",
        )
        .get(id)!;
      const body = JSON.parse(String(row.body));
      change(body.checkout);
      f.db.db
        .prepare("UPDATE deletion_journal SET body=? WHERE id=?")
        .run(JSON.stringify(body), id);
    };
    update(crashed.run, (c) =>
      Object.assign(c, { state: "releasing", pid: 2 ** 22 + 1, birth: "1" }),
    );
    git(cwd, "worktree", "remove", crashed.path);
    const person = spawn("sleep", ["600"], { cwd: used.path, stdio: "ignore" });
    await once(person, "spawn");
    t.after(() => person.kill("SIGKILL"));
    f.restart();
    const open = () =>
      f.db.db
        .prepare("SELECT id FROM deletion_journal WHERE kind='worktree'")
        .all()
        .map((r) => r.id);
    await d.settle(() => open().length === 1);
    assert.deepEqual(open(), [used.run]);
    assert(!existsSync(crashed.directory));
    assert(existsSync(used.path));
    assert.equal(d.notices().filter((n) => n.kind === "review").length, 0);
    const left = once(person, "exit");
    person.kill("SIGKILL");
    await left;
    await d.settle();
    assert(!existsSync(used.directory));
    assert.equal(git(cwd, "branch", "--list", "aeolus/*"), "");
    assert.equal(d.notices().filter((n) => n.kind === "review").length, 0);
  },
);

test(
  "a worktree that stays in use for a minute is kept and reported",
  linux,
  async (t) => {
    const d = deletionFixture(t);
    const { f } = d;
    const cwd = d.newProject("tools");
    const s = d.create("Tools", cwd);
    const { runId } = f.db.enqueue(s, "Work");
    const used = await d.job(s, runId);
    f.db.put("runs", { ...f.db.run(runId), status: "completed" });
    const person = spawn("sleep", ["600"], { cwd: used.path, stdio: "ignore" });
    await once(person, "spawn");
    t.after(() => person.kill("SIGKILL"));
    f.db.tx(() => forget(f.db, s.id, artifacts(f.db, s.id)));
    await d.settle();
    const [notice, ...more] = d.notices().filter((n) => n.kind === "review");
    assert.equal(more.length, 0);
    assert(d.message(notice).includes(used.path + " · " + used.branch));
    assert(existsSync(used.path));
  },
);

test("a worktree operation in progress refuses the deletion", async (t) => {
  const d = deletionFixture(t);
  const { f } = d;
  const cwd = d.newProject("tools");
  const s = d.create("Tools", cwd);
  const { runId } = f.db.enqueue(s, "Work");
  const item = await d.job(s, runId);
  f.db.put("runs", { ...f.db.run(runId), status: "completed" });
  for (const state of ["creating", "releasing"] as const) {
    const r = f.db.run(item.run);
    r.checkout!.state = state;
    f.db.put("runs", r);
    const x = await d.confirm(s);
    assert.equal(x.kind, "failed");
    assert.match(x.answer!, /worktree operation is in progress/);
    assert(f.db.subject(s.id));
    assert.equal(f.db.subject(s.id).removing, undefined);
  }
});

// The released daemon reads and writes a copy of the state.
const earlier = "v0.1.6";
const root = fileURLToPath(new URL("..", import.meta.url));
const tagged =
  spawnSync("git", ["cat-file", "-e", earlier + "^{commit}"], { cwd: root })
    .status === 0;
test(
  "an older daemon finishes its part and leaves the rest of the journal",
  { skip: tagged ? false : "git tag " + earlier + " is not available" },
  async (t) => {
    const d = deletionFixture(t);
    const other = await d.seed("Parser", safe);
    const c = await d.seed("Compiler", secret);
    const { stamp } = await d.preview(c.s);
    assert.equal((await d.remove(c.s, { stamp })).status, 202);
    const dir = mkdtempSync("/tmp/aeolus-deletion-old-");
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync("sh", [
      "-c",
      'git -C "$1" archive "$2" src | tar -x -C "$3"',
      "sh",
      root,
      earlier,
      dir,
    ]);
    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
    const state = join(dir, "state");
    cpSync(home, state, {
      recursive: true,
      filter: (path) =>
        !lstatSync(path).isSocket() && !path.includes("state.sqlite"),
    });
    const file = join(state, "state.sqlite");
    d.f.db.db.prepare("VACUUM INTO ?").run(file);
    const copy = new DatabaseSync(file);
    copy.exec("DELETE FROM owner");
    copy.close();
    const script = `
      const [current, older, dir, kept] = process.argv.slice(1);
      const { existsSync } = await import("node:fs");
      const old = await import(older + "/src/core/db.ts");
      const { ModelService } = await import(older + "/src/modules/models/index.ts");
      const { MainStage } = await import(older + "/src/modules/mainstage/queue.ts");
      const { loadModels } = await import(older + "/src/core/models.ts");
      const cfg = { dir, architect: { adapter: "claude" }, executors: {}, models: loadModels(dir, {
        fast: { model: "fixture", baseUrl: "http://127.0.0.1:1/v1" } }) };
      const journal = (db) => db.db.prepare("SELECT kind,id,body FROM deletion_journal").all();
      const o = new old.Store();
      const before = journal(o);
      const stage = new MainStage(o, cfg, () => { throw Error("unexpected action"); }, new ModelService(new Map()));
      const s = o.subject(kept); s.title = "renamed"; o.put("subjects", s);
      const after = journal(o);
      const left = o.db.prepare("SELECT count(*) n FROM local_cleanup").get().n;
      const version = o.db.prepare("PRAGMA user_version").get().user_version;
      stage.stop();
      o.db.exec("DELETE FROM owner"); o.db.close();
      const { Store } = await import(current + "/src/core/db.ts");
      const { cleanFiles } = await import(current + "/src/core/cleanup.ts");
      const db = new Store();
      cleanFiles(db);
      console.log(JSON.stringify({ before, after, left, version, shown: db.snapshot(),
        kinds: journal(db).map((row) => row.kind) }));
      db.db.close();
    `;
    const out = JSON.parse(
      execFileSync(
        process.execPath,
        ["--input-type=module", "-e", script, root, dir, dir, other.s.id],
        { env: { ...process.env, AEOLUS_HOME: state }, encoding: "utf8" },
      ),
    );
    assert.equal(out.left, 0);
    assert.equal(out.before.length, 7);
    assert.deepEqual(out.after, out.before);
    assert.equal(
      out.version,
      d.f.db.db.prepare("PRAGMA user_version").get()!.user_version,
    );
    assert.deepEqual(out.kinds.sort(), [
      "scratch",
      ...["session", "session", "session"],
      ...["worktree", "worktree"],
    ]);
    assert.equal(out.shown.subjects[0].title, "renamed");
    for (const [name] of d.stored(c))
      if (!name.startsWith("scratch/") && !name.endsWith(".retired"))
        assert(!existsSync(join(state, name)), name);
    assert(existsSync(join(state, "workers", other.work + ".done")));
  },
);
