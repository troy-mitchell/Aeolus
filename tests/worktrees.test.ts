import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs, { readdirSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Run, Subject } from "../src/core/db.ts";

const root = mkdtempSync("/tmp/aeolus-worktree-");
process.env.AEOLUS_HOME = root + "/state";
mkdirSync(process.env.AEOLUS_HOME);
const { Store } = await import("../src/core/db.ts");
const { Worktrees } = await import("../src/control/worktrees.ts");
const { capture, checked, execution, integrated, launchable, pathOf, reserve } =
  await import("../src/modules/worktrees/index.ts");
const { inspectWorkspace } =
  await import("../src/modules/worktrees/discovery.ts");
const { delegationServer } = await import("../src/modules/delegation/mcp.ts");
const { fingerprint } = await import("../src/modules/recovery/workspace.ts");
const db = new Store();
after(() => {
  db.db.close();
  rmSync(root, { force: true, recursive: true });
});
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
function project() {
  const id = crypto.randomUUID(),
    cwd = root + "/" + id;
  mkdirSync(cwd);
  const s: Subject = {
    id,
    cwd,
    key: cwd,
    session: id,
    resume: false,
    turns: 0,
    title: "sample",
    adapter: "claude",
  };
  db.create(s);
  return s;
}
function init(cwd: string, branch = "dev") {
  git(cwd, "init", "-q", "-b", branch);
  git(cwd, "config", "user.name", "Test");
  git(cwd, "config", "user.email", "example@example.invalid");
  git(cwd, "config", "commit.gpgSign", "false");
  writeFileSync(cwd + "/file", "source");
  writeFileSync(cwd + "/.gitignore", "ignored\n");
  git(cwd, "add", "file", ".gitignore");
  git(cwd, "commit", "-qm", "initial");
}
function job(s: Subject) {
  const r: Run = {
    id: crypto.randomUUID(),
    subject: s.id,
    parent: "parent",
    category: "code",
    status: "queued",
    text: "Do task",
    member: { name: "work", after: [], resources: [] },
    source: capture(s),
  };
  db.put("runs", r);
  return r;
}
async function waitFor(id: string, state: string) {
  for (let i = 0; i < 1000; i++) {
    if (db.run(id).checkout?.state === state) return db.run(id);
    await delay(20);
  }
  throw Error(
    "worktree state " + db.run(id).checkout?.state + " instead of " + state,
  );
}
async function fixture(branch = "dev") {
  const s = project();
  init(s.cwd, branch);
  const t = new Worktrees(db);
  const j = job(s);
  assert(!t.ensure(j, s));
  const r = await waitFor(j.id, "ready");
  const path = pathOf(r.checkout!);
  launchable(s, r);
  return { s, t, r, path };
}
test("low space rejects allocation before making a directory or reserving a branch", (t) => {
  const s = project();
  init(s.cwd);
  const r = job(s);
  const directories = () =>
    readdirSync(root)
      .filter((x) => x.startsWith(".aeolus-work-"))
      .sort();
  const before = directories();
  const mock = t.mock.method(fs, "statfsSync", () => ({
    bsize: 4096,
    bavail: 1,
  }));
  try {
    syncBuiltinESMExports();
    assert.throws(() => reserve(r, s, []), /Insufficient worktree space/);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(directories(), before);
  assert.equal(git(s.cwd, "branch", "--list", "aeolus/*"), "");
  assert.equal(db.run(r.id).checkout, undefined);
  assert.equal(git(s.cwd, "status", "--porcelain"), "");
});
test("repeated allocation and release do not retain handles, branches or private directories", async () => {
  const s = project();
  init(s.cwd);
  const owner = new Worktrees(db);
  const files = () =>
    readdirSync(root)
      .filter((x) => x.startsWith(".aeolus-work-"))
      .sort();
  const initial = files();
  const handles = () =>
    process.platform === "linux" ? readdirSync("/proc/self/fd").length : 0;
  const before = handles();
  for (let i = 0; i < 12; i++) {
    const r = job(s);
    assert(!owner.ensure(r, s));
    const done = await waitFor(r.id, "ready");
    launchable(s, done);
    done.status = "completed";
    done.member!.review = "accepted";
    done.checkout!.accepted = integrated(done);
    db.put("runs", done);
    owner.tick((i + 1) * 1000);
    await waitFor(r.id, "released");
    assert.deepEqual(files(), initial);
    assert.equal(git(s.cwd, "branch", "--list", "aeolus/*"), "");
  }
  owner.dispose();
  assert.equal(
    git(s.cwd, "worktree", "list", "--porcelain").split("worktree ").length - 1,
    1,
  );
  // A completed ChildProcess can still own a closing pipe until the next tick.
  await new Promise((resolve) => setImmediate(resolve));
  assert(handles() <= before + 3);
});
test("only real Git roots inside the subject qualify, including registered nested worktrees", () => {
  const s = project();
  assert.equal(capture(s), undefined);
  mkdirSync(s.cwd + "/base");
  init(s.cwd + "/base");
  git(s.cwd + "/base", "worktree", "add", "-b", "sample", s.cwd + "/child");
  assert.equal(capture(s, "child")?.root, s.cwd + "/child");
  symlinkSync(s.cwd + "/child", s.cwd + "/alias");
  for (const path of ["/", "../child", "alias", ".git", "base/.git", "unknown"])
    assert.throws(() => capture(s, path));
  const foreign = project();
  init(foreign.cwd);
  git(foreign.cwd, "worktree", "add", "-b", "outside", s.cwd + "/outside");
  assert.throws(() => capture(s, "outside"), /outside/);
  writeFileSync(s.cwd + "/child/local", "keep");
  assert.equal(capture(s, "child"), undefined);
  assert(existsSync(s.cwd + "/child/local"));
});
test("workspace discovery distinguishes isolation from integration permission without choosing a checkout", () => {
  const s = project();
  mkdirSync(s.cwd + "/base");
  init(s.cwd + "/base", "main");
  mkdirSync(s.cwd + "/views");
  git(s.cwd + "/base", "worktree", "add", "-b", "topic", s.cwd + "/views/live");
  git(s.cwd + "/base", "worktree", "add", "--detach", s.cwd + "/detached");
  symlinkSync(s.cwd + "/views", s.cwd + "/alias");
  const foreign = project();
  init(foreign.cwd);
  git(foreign.cwd, "worktree", "add", "-b", "outside", s.cwd + "/foreign");
  const result = inspectWorkspace(s);
  assert.equal(result.current.state, "plain");
  assert(result.partial);
  assert.deepEqual(
    result.nested!.map((v) => v.repository + ":" + v.state).sort(),
    ["base:protected", "detached:detached", "views/live:ready"],
  );
  assert(!JSON.stringify(result).includes(root));
  const selection = inspectWorkspace(s, "views/live").current;
  assert.equal(selection.branch, "topic");
  assert.equal(
    selection.base,
    git(s.cwd + "/base", "rev-parse", "HEAD").slice(0, 12),
  );
  assert.equal(inspectWorkspace(foreign).current.state, "ready");
  writeFileSync(s.cwd + "/views/live/change", "new");
  assert.equal(inspectWorkspace(s, "views/live").current.state, "dirty");
  assert.equal(capture(s, "views/live"), undefined);
  for (const name of ["foreign", "alias/live", "../views", "/", ".git"])
    assert.throws(() => inspectWorkspace(s, name));
  assert.equal(
    git(s.cwd + "/views/live", "status", "--porcelain"),
    "?? change",
  );
});

test("discovery caps results and permits an explicit deeper repository without scanning recursively", () => {
  const s = project();
  for (let i = 0; i < 8; i++) {
    const dir = s.cwd + "/r" + i;
    mkdirSync(dir);
    init(dir);
  }
  const deep = "a/b/project";
  mkdirSync(s.cwd + "/" + deep, { recursive: true });
  init(s.cwd + "/" + deep);
  const { nested } = inspectWorkspace(s);
  assert(nested && nested.length <= 6 && nested.length > 0);
  assert(nested.every((v) => v.repository.startsWith("r")));
  assert.equal(inspectWorkspace(s, deep).current.state, "ready");
  const exact = inspectWorkspace(s, undefined, "R0");
  assert.deepEqual(
    exact.nested!.map((v) => v.repository),
    ["r0"],
  );
  assert.throws(() => inspectWorkspace(s, deep, "r0"));
  assert.deepEqual(inspectWorkspace(s, undefined, "../").nested, []);
});

test("inspect_workspace checks the live attempt without granting a direct turn history access", async (t) => {
  const s = project(),
    attempt = crypto.randomUUID();
  s.generation = crypto.randomUUID();
  db.put("subjects", s);
  init(s.cwd);
  const r = db.run(db.enqueue(s, "work").runId);
  db.put("runs", { ...r, status: "running", attempt });
  db.put("attempts", {
    id: attempt,
    run: r.id,
    packet: { generation: s.generation, through: 0 },
  });
  const tool = {
    categories: ["code"],
    jobId: crypto.randomUUID(),
    file: root + "/state/workers/" + attempt + ".delegate",
    waitAttempt: attempt,
    batch: {},
    planning: {
      subject: s.id,
      recentSerial: 0,
      limits: { global: 3, project: 2, account: 1 },
    },
  };
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = delegationServer(tool);
  const client = new Client({ name: "test", version: "1" });
  await server.connect(a);
  await client.connect(b);
  t.after(async () => {
    await client.close();
    await server.close();
  });
  assert(
    !(await client.listTools()).tools.some((v) =>
      /^(read|search)_work$/.test(v.name),
    ),
  );
  const inspect = (args: Record<string, unknown> = {}) =>
    client.callTool({ name: "inspect_workspace", arguments: args });
  const found = await inspect();
  assert(!found.isError && Array.isArray(found.content));
  assert.equal(JSON.parse(found.content[0].text).current.state, "ready");
  for (const args of [
    { subject: s.id },
    { repository: "../bad" },
    { repository: s.cwd },
  ])
    assert((await inspect(args)).isError);
  db.put("subjects", { ...s, generation: crypto.randomUUID() });
  assert((await inspect()).isError);
  db.put("subjects", s);
  db.put("runs", { ...r, status: "running", attempt, cancel: true });
  assert((await inspect()).isError);
  db.put("runs", { ...r, status: "running", attempt: crypto.randomUUID() });
  assert((await inspect()).isError);
});

test("a dirty named checkout cannot silently redirect a batch to the enclosing directory", async () => {
  const s = project();
  mkdirSync(s.cwd + "/lib");
  init(s.cwd + "/lib");
  assert.equal(inspectWorkspace(s, "lib").current.state, "ready");
  const { collaboration } = await import("../src/modules/delegation/index.ts");
  const { prepare } = await import("../src/modules/sessions/packet.ts");
  const parent = db.run(db.enqueue(s, "edit library").runId);
  parent.status = "running";
  parent.attempt = crypto.randomUUID();
  parent.policy = {
    required: true,
    instructions: "policy",
    targets: { code: "worker" },
  };
  db.put("runs", parent);
  const jobId = crypto.randomUUID();
  writeFileSync(s.cwd + "/lib/local", "preserve");
  db.tx(() =>
    collaboration.delegate(
      db,
      parent,
      {
        category: "",
        task: "",
        jobId,
        batch: {
          repository: "lib",
          jobs: [{ name: "edit", category: "code", task: "Update library" }],
        },
      },
      {
        dir: root,
        architect: { adapter: "claude" },
        executors: { worker: { command: "/bin/true" } },
      },
    ),
  );
  assert(!db.run(parent.id).group);
  assert(!db.db.prepare("SELECT 1 FROM runs WHERE id=?").get(jobId));
  const { prompt } = prepare(
    db,
    s,
    db.run(parent.id),
    crypto.randomUUID(),
    64000,
  );
  assert.match(prompt, /selected repository cannot be isolated/);
  assert.doesNotMatch(prompt, /A repeated assignment/);
  assert.equal(fs.readFileSync(s.cwd + "/lib/local", "utf8"), "preserve");
});

test("branch substitution, directory replacement, dirty sources and missing baseline stop launch", async () => {
  const { s, r, path } = await fixture();
  git(path, "switch", "-q", "-c", "different");
  assert.throws(() => launchable(s, r), /identity/);
  git(path, "switch", "-q", r.checkout!.branch);
  const original = r.checkout!.directory;
  renameSync(original, original + "-moved");
  symlinkSync(original + "-moved", original);
  assert.throws(() => checked(r));
  assert(existsSync(path + "/file"));
  writeFileSync(s.cwd + "/new", "protected");
  assert.throws(() => reserve(r, s, []), /local changes/);
  assert.equal(capture(s), undefined);
});
test("acceptance requires the actual worker commit on the original development branch", async () => {
  for (const ref of ["dev", "main"]) {
    const { s, r, path } = await fixture(ref);
    writeFileSync(path + "/file", "change");
    assert.throws(() => integrated(r));
    git(path, "commit", "-qam", "change");
    assert.throws(() => integrated(r));
    if (ref === "main") continue;
    git(s.cwd, "merge", "--ff-only", r.checkout!.branch);
    assert.equal(integrated(r), git(path, "rev-parse", "HEAD"));
    git(s.cwd, "switch", "-q", "-c", "other");
    assert.throws(() => integrated(r), /target/);
  }
});
test("an integrated tip changed after the review receipt needs a new review", async () => {
  const { s, r, path } = await fixture();
  const { collaboration } = await import("../src/modules/delegation/index.ts");
  const parent = db.run(db.enqueue(s, "inspect").runId);
  parent.group = { jobs: [r.id], pending: [], reviewing: r.id };
  parent.child = r.id;
  parent.policy = {
    required: false,
    instructions: "",
    targets: { code: "worker" },
  };
  r.parent = parent.id;
  r.status = "completed";
  r.member!.review = "reviewing";
  db.put("runs", r);
  const proof = () => fingerprint(execution(s, r))!;
  const accept = (reviewedWorkspace: string) => {
    parent.status = "running";
    parent.attempt = crypto.randomUUID();
    db.tx(() =>
      collaboration.delegate(
        db,
        parent,
        {
          jobId: crypto.randomUUID(),
          category: "",
          task: "",
          reviewedWorkspace,
          batch: {
            jobs: [],
            review: { job: r.id, decision: "accept", evidence: "checked" },
          },
        },
        { dir: root, architect: { adapter: "claude" }, executors: {} },
      ),
    );
  };
  const old = proof();
  writeFileSync(path + "/file", "later");
  git(path, "commit", "-qam", "later");
  git(s.cwd, "merge", "--ff-only", r.checkout!.branch);
  const tip = integrated(r);
  assert.notEqual(proof(), old);
  accept(old);
  assert.equal(db.run(r.id).member?.review, "reviewing");
  assert(!db.run(r.id).checkout?.accepted);
  accept(proof());
  assert.equal(db.run(r.id).member?.review, "accepted");
  assert.equal(db.run(r.id).checkout?.accepted, tip);
  new Worktrees(db).tick();
  await waitFor(r.id, "released");
});

test("an exclusive check cannot be accepted with a modified Git tip even after integration", async () => {
  const { s, r, path } = await fixture();
  r.member!.verificationOnly = true;
  assert.equal(integrated(r), r.checkout!.base);
  writeFileSync(path + "/file", "changed");
  assert.throws(() => integrated(r), /Uncommitted/);
  git(path, "commit", "-qam", "changed");
  git(s.cwd, "merge", "--ff-only", r.checkout!.branch);
  assert.throws(() => integrated(r), /Verification changed/);
  assert.equal(git(path, "show", "HEAD:file"), "changed");
});

test("a revision allocated after a proven pre-start failure uses a new clean checkout", async () => {
  const { s, r, path } = await fixture();
  r.member!.replaces = "previous";
  launchable(s, r);
  writeFileSync(path + "/file", "modified");
  assert.throws(() => launchable(s, r), /changed before launch/);
});
test("a conflict preserves both versions and a revision refuses later changes", async () => {
  const { s, r, path } = await fixture();
  writeFileSync(path + "/file", "worker");
  git(path, "commit", "-qam", "worker");
  writeFileSync(s.cwd + "/file", "source changes");
  git(s.cwd, "commit", "-qam", "source");
  assert.throws(() => git(s.cwd, "merge", "--no-edit", r.checkout!.branch));
  assert.throws(() => integrated(r));
  assert(existsSync(s.cwd + "/.git/MERGE_HEAD"));
  r.member!.replaces = "prior";
  r.checkout!.job = "prior";
  assert.throws(() => launchable(s, r), /revision review/);
  r.checkout!.reviewProof = fingerprint(execution(s, r));
  launchable(s, r);
  writeFileSync(path + "/file", "changed after review");
  assert.throws(() => launchable(s, r), /revision review/);
});
test("accepted cleanup protects ignored files, new edits, references and rejected jobs", async () => {
  for (const reason of [
    "ignored",
    "edited",
    "other subject",
    "unaccepted",
    "lock",
  ]) {
    const { r, path } = await fixture();
    r.status = "completed";
    r.member!.review = reason === "unaccepted" ? "rejected" : "accepted";
    r.checkout!.accepted = integrated(r);
    if (reason === "ignored") writeFileSync(path + "/ignored", "keep");
    if (reason === "edited") writeFileSync(path + "/file", "late edit");
    if (reason === "other subject") {
      const other = project();
      db.put("subjects", { ...other, cwd: path, key: path });
    }
    if (reason === "lock") git(r.source!.root, "worktree", "lock", path);
    db.put("runs", r);
    const replacement = new Worktrees(db);
    replacement.tick();
    await waitFor(r.id, "retained");
    assert(existsSync(path + "/file"));
  }
});
test("restart after checkout or review verifies the existing registration and reclaims only the integrated tip", async () => {
  const { s, r, path } = await fixture();
  const c = r.checkout!;
  c.state = "creating";
  c.identity = undefined;
  c.pid = 2000000000;
  c.birth = "expired";
  db.put("runs", r);
  const replacement = new Worktrees(db);
  replacement.tick();
  const restored = await waitFor(r.id, "ready");
  assert.equal(restored.checkout?.directory, c.directory);
  launchable(s, restored);
  restored.checkout!.accepted = integrated(restored);
  restored.status = "completed";
  restored.member!.review = "accepted";
  db.put("runs", restored);
  const cleaner = new Worktrees(db);
  cleaner.tick();
  await waitFor(r.id, "released");
  assert(!existsSync(path));
  assert.equal(git(s.cwd, "branch", "--list", c.branch), "");
});

test(
  "cleanup defers an integrated worktree while a separate process uses it as cwd",
  { skip: process.platform !== "linux" && "Linux local references required" },
  async () => {
    const { s, r, path, t } = await fixture();
    r.status = "completed";
    r.member!.review = "accepted";
    r.checkout!.accepted = integrated(r);
    db.put("runs", r);
    const visitor = spawn(
      process.execPath,
      ["-e", "process.stdin.resume(); process.stdout.write('ready')"],
      { cwd: path, stdio: ["pipe", "pipe", "ignore"] },
    );
    const exited = once(visitor, "exit");
    try {
      await once(visitor.stdout, "data");
      await t.tick(1000);
      assert.equal(db.run(r.id).checkout?.state, "ready");
      assert(existsSync(path + "/file"));
      assert(git(s.cwd, "branch", "--list", r.checkout!.branch).length > 0);
    } finally {
      visitor.stdin.end();
      await exited;
    }
    await t.tick(7000);
    await waitFor(r.id, "released");
    assert(!existsSync(path));
  },
);

test("shutdown and a late edit each take precedence over a pending cleanup", async () => {
  const { s, r, path, t } = await fixture();
  r.status = "completed";
  r.member!.review = "accepted";
  r.checkout!.accepted = integrated(r);
  db.put("runs", r);
  const pending = t.tick();
  t.dispose();
  await pending;
  assert.equal(db.run(r.id).checkout?.state, "ready");
  const next = new Worktrees(db);
  const retry = next.tick();
  writeFileSync(path + "/file", "user edit during the probe");
  await retry;
  assert.equal(db.run(r.id).checkout?.state, "retained");
  assert.equal(
    fs.readFileSync(path + "/file", "utf8"),
    "user edit during the probe",
  );
  assert(git(s.cwd, "branch", "--list", r.checkout!.branch).length > 0);
  next.dispose();
});

test(
  "an unavailable process table postpones collection and does not discard the lease",
  { skip: process.platform !== "linux" && "Linux local references required" },
  async (t) => {
    const { r, path, t: owner } = await fixture();
    r.status = "completed";
    r.member!.review = "accepted";
    r.checkout!.accepted = integrated(r);
    db.put("runs", r);
    const list = fs.readdirSync;
    const fail = t.mock.method(
      fs,
      "readdirSync",
      (p: string, ...args: unknown[]) => {
        if (p === "/proc")
          throw Object.assign(Error("unavailable"), { code: "EIO" });
        return Reflect.apply(list, fs, [p, ...args]);
      },
    );
    try {
      syncBuiltinESMExports();
      await owner.tick(1000);
      assert.equal(db.run(r.id).checkout?.state, "ready");
      assert(existsSync(path + "/file"));
    } finally {
      fail.mock.restore();
      syncBuiltinESMExports();
    }
    await owner.tick(2000);
    assert.equal(db.run(r.id).checkout?.state, "ready");
    await owner.tick(6000);
    await waitFor(r.id, "released");
    assert(!existsSync(path));
    owner.dispose();
  },
);
