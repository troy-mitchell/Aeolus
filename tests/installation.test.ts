import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  activate,
  idle,
  removeInstallation,
  rollback,
} from "../src/cli/installation.ts";

function fixture(t: TestContext) {
  const tmp = mkdtempSync(join(tmpdir(), "ae install-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const prefix = join(tmp, "user local");
  const state = join(tmp, "state");
  const root = join(prefix, "lib/aeolus");
  const bin = join(prefix, "bin/aeolus");
  const current = join(root, "current");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  mkdirSync(state, { mode: 0o700 });
  function stage(version = "1.2.3", schema = 12, commit = "a".repeat(40)) {
    const path = mkdtempSync(join(root, ".install."));
    const info = {
      version,
      schema,
      commit,
      pi: "1.9.1",
      component: "aeolus",
      target: "linux-x86_64",
    };
    writeFileSync(
      join(path, "release.txt"),
      [version, commit, "c".repeat(64), "f".repeat(64), info.pi, 10, 10].join(
        " ",
      ) + "\n",
    );
    for (const [file, content] of Object.entries({
      "bin/aeolus": "#!/bin/sh\necho aeolus " + version + "\n",
      "build-info.json": JSON.stringify(info),
      "runtime/aeolus-tui": "",
      "app/daemon.js": "",
      "web/index.html": '<script src="/_expo/index-0.js" defer></script>',
      "web/_expo/index-0.js": "",
      "ui/zh-CN.json": "{}",
      LICENSE: "license",
    })) {
      const target = join(path, "core", file);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, content, { mode: 0o700 });
    }
    return path;
  }
  function database() {
    const db = new DatabaseSync(join(state, "state.sqlite"));
    db.exec(
      "CREATE TABLE owner(pid INTEGER, birth TEXT); CREATE TABLE runs(body TEXT); PRAGMA user_version=12;",
    );
    t.after(() => db.close());
    return db;
  }
  const apply = (path: string) => activate(prefix, path, "core", state);
  return { tmp, root, state, prefix, bin, current, stage, database, apply };
}

test("installation is idempotent, switches versions and rolls back binaries without touching state", async (t) => {
  const { root, prefix, state, bin, stage, apply, current } = fixture(t);
  const data = join(state, "private");
  writeFileSync(data, "preserved");
  await apply(stage());
  assert.equal(readlinkSync(current), "versions/1.2.3");
  await apply(stage());
  assert.throws(() => rollback(root, state), /No previous/);
  await apply(stage("1.2.4"));
  assert.equal(
    execFileSync(bin, ["-V"], { encoding: "utf8" }).trim(),
    "aeolus 1.2.4",
  );
  rollback(root, state);
  assert.equal(readlinkSync(current), "versions/1.2.3");
  assert.equal(readlinkSync(join(root, "previous")), "versions/1.2.4");
  assert.equal(readFileSync(data, "utf8"), "preserved");
  const foreign = join(current, "unrelated");
  writeFileSync(foreign, "protect");
  assert.throws(() => removeInstallation(prefix, state), /changed/);
  assert.ok(existsSync(bin));
  unlinkSync(foreign);
  removeInstallation(prefix, state);
  assert.ok(!existsSync(bin));
  assert.equal(readFileSync(data, "utf8"), "preserved");
});

test("the installer refuses a conflicting path, a concurrent switch, a failed build and a replaced tag", async (t) => {
  const { root, bin, apply, stage, current } = fixture(t);
  mkdirSync(dirname(bin));
  writeFileSync(bin, "existing");
  await assert.rejects(apply(stage()), /unrelated/);
  assert.equal(readFileSync(bin, "utf8"), "existing");
  unlinkSync(bin);
  mkdirSync(join(root, ".switch"));
  await assert.rejects(apply(stage()), /Another installation/);
  rmSync(join(root, ".switch"), { recursive: true });
  await apply(stage());
  const broken = stage("1.2.4");
  writeFileSync(join(broken, "core/bin/aeolus"), "#!/bin/sh\nexit 1\n");
  await assert.rejects(apply(broken), /version check/);
  // An earlier release has other scripts. Only the page knows them.
  const page = stage("1.2.5");
  unlinkSync(join(page, "core/web/_expo/index-0.js"));
  await assert.rejects(apply(page), /Incomplete release/);
  await assert.rejects(
    apply(stage("1.2.3", 12, "e".repeat(40))),
    /different contents/,
  );
  assert.equal(readlinkSync(current), "versions/1.2.3");
  assert.equal(existsSync(join(root, ".switch")), false);
});

test("uninstall and rollback preserve edits with the original size and timestamp", async (t) => {
  const { root, prefix, state, apply, stage, current, bin } = fixture(t);
  const first = stage();
  const stamp = 1_700_000_000;
  utimesSync(join(first, "core/LICENSE"), stamp, stamp);
  await apply(first);
  await apply(stage("1.2.4"));
  const modified = join(root, "previous/LICENSE");
  writeFileSync(modified, "locally");
  utimesSync(modified, stamp, stamp);
  assert.throws(() => rollback(root, state), /changed/);
  assert.throws(() => removeInstallation(prefix, state), /changed/);
  assert.equal(readFileSync(modified, "utf8"), "locally");
  assert.ok(existsSync(bin));
  assert.equal(readlinkSync(current), "versions/1.2.4");
});

test("a multi-line or partial descriptor never selects a release", async (t) => {
  const { apply, stage, current } = fixture(t);
  for (const malformed of [
    (s: string) => s + "extra\n",
    (s: string) => s.replace(/ 10 10\n$/, "\n"),
    (s: string) => s.replace(/ 10 10\n$/, " -1 10\n"),
  ]) {
    const path = stage();
    const file = join(path, "release.txt");
    writeFileSync(file, malformed(readFileSync(file, "utf8")));
    await assert.rejects(apply(path), /Invalid release descriptor/);
    assert.equal(existsSync(current), false);
  }
});

test("running and detached work, unsupported databases and foreign links cannot be replaced", async (t) => {
  const { root, bin, state, apply, stage, current, database } = fixture(t);
  await apply(stage("1.0.0", 10));
  const socket = join(state, "aeolusd.sock");
  writeFileSync(socket, "");
  await assert.rejects(apply(stage()), /stop the daemon/);
  unlinkSync(socket);
  const db = database();
  for (const status of [
    "queued",
    "running",
    "uncertain",
    "waiting",
    "delegated",
    "waiting_quota",
  ]) {
    db.prepare("INSERT INTO runs VALUES (?)").run(JSON.stringify({ status }));
    assert.throws(() => idle(state), /Unsettled/);
    db.exec("DELETE FROM runs");
  }
  db.exec('INSERT INTO runs VALUES (\'{"status":"completed"}\')');
  await apply(stage());
  assert.throws(() => rollback(root, state), /cannot read/);
  assert.equal(db.prepare("PRAGMA user_version").get()?.user_version, 12);
  assert.equal(readlinkSync(current), "versions/1.2.3");
  db.exec("PRAGMA user_version=99");
  await assert.rejects(apply(stage("1.2.4")), /cannot read/);
  assert.equal(readlinkSync(current), "versions/1.2.3");
  unlinkSync(bin);
  symlinkSync("someone-else", bin);
  await assert.rejects(apply(stage()), /unrelated/);
  assert.equal(readlinkSync(bin), "someone-else");
});

test("the offline bootstrap rejects corrupt bytes, traversal, links and mismatched versions before activation", (t) => {
  const { tmp, root, prefix } = fixture(t);
  const archive = join(tmp, "aeolus-linux-x86_64.tar.gz");
  const release = (hash: string) =>
    writeFileSync(
      join(tmp, "release.txt"),
      ["1.2.3", "a".repeat(40), hash, "b".repeat(64), "1.9.1", 20, 20].join(
        " ",
      ) + "\n",
    );
  const run = (...args: string[]) => {
    const r = spawnSync(
      "sh",
      [
        resolve("scripts/distribution/install.sh"),
        "--from",
        tmp,
        "--prefix",
        prefix,
        ...args,
      ],
      {
        encoding: "utf8",
        env: { HOME: tmp, PATH: process.env.PATH },
        timeout: 8000,
      },
    );
    assert.notEqual(r.status, 0);
    assert.deepEqual(readdirSync(root), []);
    return r.stderr;
  };
  release("c".repeat(64));
  writeFileSync(archive, "corrupt");
  assert.match(run("--version", "2.0.0"), /Unexpected release version/);
  assert.match(run(), /Checksum mismatch/);
  writeFileSync(join(tmp, "one"), "harmless");
  symlinkSync("one", join(tmp, "link"));
  for (const args of [["link"], ["--transform=s|one|../escape|", "one"]]) {
    execFileSync("tar", ["-czf", archive, "-C", tmp, ...args]);
    release(createHash("sha256").update(readFileSync(archive)).digest("hex"));
    assert.match(run(), /Unsafe archive|Unsupported archive/);
  }
  assert.ok(!existsSync(join(root, "escape")));
});
