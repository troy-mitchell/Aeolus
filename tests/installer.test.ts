import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import {
  addon,
  compile,
  core,
  downloads,
  environment,
  former,
  installer,
  latest,
  legacy,
  sha256,
  sums,
  tagged,
  type Client,
} from "./releases.ts";

const dir = mkdtempSync(join(tmpdir(), "ae client-"));
// v0.1.6 has packages for x86_64 only.
const foreign = process.arch === "arm64" && "Linux x86_64 only";
const old = {
  skip: foreign || (!tagged && "git tag " + legacy + " is unavailable"),
};
let client: Client;
let earlier: Client;
before(async () => {
  [client, earlier] = await Promise.all([
    compile(join(dir, "current")),
    compile(join(dir, "earlier"), tagged ? legacy : undefined),
  ]);
});
after(() => rmSync(dir, { recursive: true, force: true }));

function fixture(t: TestContext) {
  const env = environment(t);
  const done = (result: { status: number | null; output: string }) =>
    assert.equal(result.status, 0, result.output);
  const refused = (result: ReturnType<typeof env.install>, reason: RegExp) => {
    assert.notEqual(result.status, 0, result.output);
    assert.match(result.stderr, reason);
  };
  const active = () => readlinkSync(env.current);
  const record = (version: string) =>
    readFileSync(
      join(env.root, "versions", version, ".aeolus-release"),
      "utf8",
    );
  return { ...env, done, refused, active, record };
}

test("the latest release installs from its checksum file and its own tag", (t) => {
  const f = fixture(t);
  const { descriptor } = f.release(client, { version: "1.2.3" });
  f.publish("1.2.3");
  f.done(f.install());
  // One description, then only the archive that was asked for.
  assert.deepEqual(f.requests(), [latest + sums, downloads + "v1.2.3/" + core]);
  assert.equal(f.cli("-V").stdout, "aeolus 1.2.3\n");
  assert.equal(f.record("1.2.3"), descriptor);
  assert.ok(!existsSync(join(f.root, "pi")));
  const before = f.snapshot();
  f.done(f.install());
  assert.equal(f.snapshot(), before);
  f.requests();
  f.done(f.install("--with-pi"));
  assert.deepEqual(f.requests(), [
    latest + sums,
    downloads + "v1.2.3/" + core,
    downloads + "v1.2.3/" + addon,
  ]);
  assert.equal(readlinkSync(join(f.root, "pi/current")), "versions/1.2.3");
  assert.ok(!existsSync(join(f.prefix, "bin/pi")));
});

test("a release that appears during an installation cannot mix two versions", async (t) => {
  const f = fixture(t);
  f.release(client, { version: "1.2.3" });
  f.release(client, { version: "1.2.4" });
  f.publish("1.2.3");
  writeFileSync(join(f.mirror, "hold"), sums);
  const running = f.begin();
  const ended = once(running, "exit");
  while (!existsSync(join(f.mirror, "held"))) await wait(20);
  // The stand-in answers from the old file only after it was released.
  cpSync(join(f.mirror, "v1.2.3", sums), join(f.mirror, "v1.2.4", sums));
  f.publish("1.2.4");
  rmSync(join(f.mirror, "hold"));
  assert.deepEqual(await ended, [0, null]);
  assert.equal(f.active(), "versions/1.2.3");
  assert.equal(f.requests().at(-1), downloads + "v1.2.3/" + core);
});

test("a pinned version names every file and must match its description", (t) => {
  const f = fixture(t);
  f.release(client, { version: "1.2.3" });
  f.release(client, { version: "1.2.4" });
  f.publish("1.2.4");
  f.done(f.install("--version", "v1.2.3"));
  assert.deepEqual(f.requests(), [
    downloads + "v1.2.3/" + sums,
    downloads + "v1.2.3/" + core,
  ]);
  assert.equal(f.active(), "versions/1.2.3");
  const before = f.snapshot();
  cpSync(join(f.mirror, "v1.2.4"), join(f.mirror, "v1.2.5"), {
    recursive: true,
  });
  f.refused(f.install("--version", "1.2.5"), /Unexpected release version/);
  f.refused(f.install("--version", "1.2.6"), /Download failed/);
  f.refused(f.install("--version", "1.2.4-dev"), /Expected a stable version/);
  assert.equal(f.snapshot(), before);
});

test("extra platforms and unknown notes in the checksum file are ignored", (t) => {
  const f = fixture(t);
  const { dir } = f.release(client, { version: "1.2.3" });
  const file = join(dir, sums);
  const other = "aeolus-linux-riscv64.tar.gz";
  const lines = readFileSync(file, "utf8").trim().split("\n");
  lines.splice(2, 0, "# channel stable, for later", "#", "#plain");
  lines.splice(4, 0, "# size " + other + " 12");
  lines.push("f".repeat(64) + "  " + other);
  writeFileSync(file, lines.join("\n") + "\n");
  f.done(f.install("--from", dir));
  assert.equal(f.active(), "versions/1.2.3");
  // sha256sum itself accepts the file. It skips the description.
  writeFileSync(join(dir, other), "");
  const check = f.run("sh", [
    "-c",
    'cd "$1" && sha256sum -c --ignore-missing ' + sums,
    "sh",
    dir,
  ]);
  assert.match(check.stdout, new RegExp(core + ": OK"));
});

test("a doubtful checksum file never selects a release", (t) => {
  const f = fixture(t);
  const { dir } = f.release(client, { version: "1.2.3" });
  f.publish("1.2.3");
  const file = join(dir, sums);
  const good = readFileSync(file, "utf8");
  const without = (part: string) =>
    good
      .split("\n")
      .filter((line) => !line.includes(part))
      .join("\n");
  const again = (part: string) =>
    good + good.split("\n").find((line) => line.includes(part)) + "\n";
  const hash = "f".repeat(64);
  const marker = join(f.tmp, "ran");
  const run = "$(touch${IFS}'" + marker + "')";
  for (const [name, bad] of Object.entries({
    empty: "",
    "no line end": "# aeolus-release 1",
    "format only": "# aeolus-release 1\n",
    "no version": without("# version"),
    "no commit": without("# commit"),
    "no Pi version": without("# pi"),
    "no size": without("# size " + core),
    "no Pi size": without("# size " + addon),
    "no archive": without("  " + core),
    "no Pi archive": without("  " + addon),
    "second version": again("# version"),
    "other second version": good + "# version 1.2.4\n",
    "second commit": again("# commit"),
    "second size": again("# size " + core),
    "second hash": again("  " + core),
    "other second hash": good + hash + "  " + core + "\n",
    "size without a file": good + "# size aeolus-missing.tar.gz 4\n",
    "long version": good.replace("# version 1.2.3", "# version 1.2.3 4"),
    "development version": good.replace("1.2.3", "1.2.3-dev"),
    "version with a path": good.replace("1.2.3", "../1.2.3"),
    "command as a version": good.replace("1.2.3", run),
    "short commit": good.replace("a".repeat(40), "a".repeat(39)),
    "command as a commit": good.replace("a".repeat(40), run),
    "Pi preview": good.replace("# pi 1.9.1", "# pi 1.9.1-rc"),
    "size zero": good.replace(core + " 2000", core + " 0"),
    "size as a sum": good.replace(core + " 2000", core + " 1+1"),
    "huge size": good.replace(core + " 2000", core + " 20000000"),
    "short hash": good + hash.slice(1) + "  other.tar.gz\n",
    "long hash": good + hash + "f  other.tar.gz\n",
    "upper case hash": good + hash.toUpperCase() + "  other.tar.gz\n",
    "binary mark": good + hash + " *other.tar.gz\n",
    "absolute path": good + hash + "  /etc/passwd\n",
    "relative path": good + hash + "  ../other.tar.gz\n",
    "hidden file": good + hash + "  .profile\n",
    option: good + hash + "  -c\n",
    space: good + hash + "  other file\n",
    "Windows line ends": good.replaceAll("\n", "\r\n"),
    "blank line": good + "\n",
    "text line": good + "Aeolus\n",
  })) {
    writeFileSync(file, bad);
    const result = f.install();
    assert.notEqual(result.status, 0, name);
    assert.match(result.stderr, /^Aeolus: |sha256sum/m, name);
    assert.ok(
      f.requests().every((url) => !url.endsWith(".gz")),
      name,
    );
    assert.deepEqual(readdirSync(f.root), [], name);
  }
  assert.ok(!existsSync(marker));
  writeFileSync(file, good.replace("aeolus-release 1", "aeolus-release 2"));
  f.refused(f.install(), /needs a newer installer/);
  writeFileSync(file, good);
  f.done(f.install());
});

test("a wrong platform, a full disk and a foreign command stop before a download", (t) => {
  const f = fixture(t);
  f.release(client, { version: "1.2.3" });
  f.publish("1.2.3");
  f.tool("uname", "echo Linux armv7l\n");
  f.refused(f.install(), /Expected Linux x86_64 or ARM64/);
  assert.ok(!existsSync(f.root));
  f.tool("uname", 'exec /usr/bin/uname "$@"\n');
  f.tool("df", "echo Filesystem; echo disk 20000 2000 17000 9% /\n");
  f.refused(f.install(), /Insufficient space/);
  assert.deepEqual(f.requests(), [latest + sums]);
  f.tool("df", 'exec /usr/bin/df "$@"\n');
  mkdirSync(join(f.prefix, "bin"));
  writeFileSync(join(f.prefix, "bin/aeolus"), "mine");
  f.refused(f.install(), /Existing aeolus command/);
  assert.deepEqual(f.requests(), []);
  assert.equal(readFileSync(join(f.prefix, "bin/aeolus"), "utf8"), "mine");
  f.refused(f.install("--prefix", "relative"), /usage/);
  f.refused(f.install("--from", "relative"), /usage/);
  f.refused(f.install("--unknown"), /usage/);
});

test("a cut, changed or hostile download leaves the active version alone", (t) => {
  const f = fixture(t);
  f.release(client, { version: "1.2.3" });
  const { dir } = f.release(client, { version: "1.2.4" });
  f.publish("1.2.3");
  f.done(f.install("--with-pi"));
  f.publish("1.2.4");
  const before = f.snapshot();
  const kept = (reason: RegExp, ...args: string[]) => {
    f.refused(f.install(...args), reason);
    assert.equal(f.snapshot(), before);
    assert.equal(f.cli("-V").stdout, "aeolus 1.2.3\n");
  };
  for (const name of [sums, core, addon]) {
    writeFileSync(join(f.mirror, "cut"), name);
    kept(/Download failed\. No version was switched/, "--with-pi");
  }
  rmSync(join(f.mirror, "cut"));
  const file = join(dir, sums);
  const good = readFileSync(file, "utf8");
  const archive = join(dir, core);
  const seal = () =>
    writeFileSync(
      file,
      good.replace(/^[0-9a-f]{64}(?=  aeolus-linux)/m, sha256(archive)),
    );
  writeFileSync(archive, "changed");
  kept(/Checksum mismatch/);
  seal();
  kept(/tar|gzip/);
  const files = join(f.tmp, "hostile");
  mkdirSync(files);
  writeFileSync(join(files, "one"), "harmless");
  symlinkSync("one", join(files, "link"));
  for (const [args, reason] of [
    [["link"], /Unsupported archive member/],
    [["."], /Unsafe archive paths/],
    [["one", "one"], /Unsafe archive paths/],
    [["--transform=s|one|../escape|", "one"], /Unsafe archive paths/],
    [["-P", "--transform=s|one|/tmp/escape|", "one"], /Unsafe archive paths/],
  ] as [string[], RegExp][]) {
    execFileSync("tar", ["-czf", archive, "-C", files, ...args], {
      stdio: "ignore",
    });
    seal();
    kept(reason);
  }
  // Complete and correctly described, but it does not start.
  f.release(client, { version: "1.2.4", broken: true });
  kept(/failed its version check/);
  // The archive of one release behind the description of another.
  f.release(client, { version: "1.2.4", commit: "b".repeat(40) });
  writeFileSync(
    file,
    readFileSync(file, "utf8").replace("b".repeat(40), "c".repeat(40)),
  );
  kept(/identity does not match/);
});

test("one version never changes its contents", (t) => {
  const f = fixture(t);
  f.release(client, { version: "1.2.3" });
  f.publish("1.2.3");
  f.done(f.install("--with-pi"));
  const before = f.snapshot();
  f.release(client, { version: "1.2.3", note: "rebuilt" });
  f.refused(f.install(), /already has different contents/);
  f.refused(f.cli("update"), /already has different contents/);
  f.refused(f.cli("update", "pi"), /already has different contents/);
  assert.equal(f.snapshot(), before);
});

test("two installers at once end with one complete version", async (t) => {
  const f = fixture(t);
  f.release(client, { version: "1.2.3" });
  f.publish("1.2.3");
  const running = [1, 2, 3].map(() => f.begin());
  const codes = await Promise.all(
    running.map(async (child) => (await once(child, "exit"))[0]),
  );
  assert.ok(codes.includes(0), String(codes));
  assert.equal(f.cli("-V").stdout, "aeolus 1.2.3\n");
  assert.deepEqual(readdirSync(f.root).sort(), ["current", "versions"]);
  assert.deepEqual(readdirSync(join(f.root, "versions")), ["1.2.3"]);
  f.done(f.install());
});

test("an interrupted installer removes its files and changes nothing", async (t) => {
  const f = fixture(t);
  f.release(client, { version: "1.2.3" });
  f.release(client, { version: "1.2.4" });
  f.publish("1.2.3");
  f.done(f.install());
  f.publish("1.2.4");
  const before = f.snapshot();
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    writeFileSync(join(f.mirror, "hold"), core);
    const running = f.begin();
    const ended = once(running, "exit");
    while (!existsSync(join(f.mirror, "held"))) await wait(20);
    running.kill(signal);
    // A shell handles the signal after the current download has ended.
    rmSync(join(f.mirror, "hold"));
    rmSync(join(f.mirror, "held"));
    const [code] = await ended;
    assert.notEqual(code, 0, signal);
    assert.equal(f.snapshot(), before, signal);
  }
});

test("a script that ends early does nothing", (t) => {
  const f = fixture(t);
  const script = readFileSync(installer, "utf8");
  f.release(client, { version: "1.2.3" });
  f.publish("1.2.3");
  const last = script.lastIndexOf("}");
  const cuts = [...script.slice(0, last).matchAll(/\n/g)].map((m) => m.index);
  for (let i = script.lastIndexOf("\n}\n#"); i <= last; i++) cuts.push(i);
  // One shell checks them all. A process for each would take minutes.
  const parts = join(f.tmp, "parts");
  mkdirSync(parts);
  cuts.forEach((cut, i) =>
    writeFileSync(join(parts, String(i)), script.slice(0, cut)),
  );
  f.run("sh", ["-c", 'for file in "$1"/*; do sh < "$file"; done', "sh", parts]);
  assert.ok(cuts.length > 150);
  assert.deepEqual(f.requests(), []);
  assert.ok(!existsSync(f.root));
  f.done(f.run("sh", ["-s", "--", "--with-pi"], script));
  assert.ok(existsSync(join(f.root, "pi/current")));
});

test("the offline files of a release install without a request", (t) => {
  const f = fixture(t);
  const { dir } = f.release(client, { version: "1.2.3" });
  // The archive carries the installer for a computer without a network.
  const script = execFileSync("tar", [
    ...["-xOzf", join(dir, core), "runtime/install.sh"],
  ]);
  assert.deepEqual(script, readFileSync(installer));
  rmSync(join(dir, "aeolus-android.apk"));
  const pi = join(f.tmp, addon);
  cpSync(join(dir, addon), pi);
  rmSync(join(dir, addon));
  f.refused(f.install("--from", dir, "--with-pi"), /Missing aeolus-pi-linux/);
  assert.deepEqual(readdirSync(f.root), []);
  f.done(f.install("--from", dir));
  f.refused(f.cli("install", "pi", "--from", dir), /Missing aeolus-pi-linux/);
  cpSync(pi, join(dir, addon));
  f.done(f.cli("install", "pi", "--from", dir));
  assert.ok(existsSync(join(f.root, "pi/current/bin/pi")));
  f.refused(
    f.install("--from", dir, "--version", "1.2.4"),
    /Unexpected release version/,
  );
  rmSync(join(dir, sums));
  f.refused(f.install("--from", dir), /Missing SHA256SUMS/);
  assert.deepEqual(f.requests(), []);
});

test("installed updates use the script of the active version and keep Pi apart", (t) => {
  const f = fixture(t);
  for (const version of ["1.2.3", "1.2.4", "1.2.5"])
    f.release(client, { version });
  f.publish("1.2.3");
  f.done(f.install());
  f.requests();
  const pi = () => readlinkSync(join(f.root, "pi/current"));
  f.done(f.cli("install", "pi"));
  assert.deepEqual(f.requests(), [
    downloads + "v1.2.3/" + sums,
    downloads + "v1.2.3/" + addon,
  ]);
  f.publish("1.2.4");
  f.done(f.cli("update"));
  assert.deepEqual(f.requests(), [latest + sums, downloads + "v1.2.4/" + core]);
  assert.deepEqual([f.active(), pi()], ["versions/1.2.4", "versions/1.2.3"]);
  f.done(f.cli("update", "pi"));
  assert.deepEqual(f.requests(), [
    latest + sums,
    downloads + "v1.2.4/" + addon,
  ]);
  assert.equal(pi(), "versions/1.2.4");
  f.done(f.cli("update", "--with-pi", "--version", "1.2.5"));
  assert.deepEqual([f.active(), pi()], ["versions/1.2.5", "versions/1.2.5"]);
  f.done(f.cli("rollback"));
  // Pi has its own history. A rollback of Aeolus leaves it alone.
  assert.deepEqual([f.active(), pi()], ["versions/1.2.4", "versions/1.2.5"]);
  f.done(f.cli("update", "--from", join(f.mirror, "v1.2.5")));
  assert.equal(f.active(), "versions/1.2.5");
});

test("a rollback that cannot start the earlier version keeps the current one", (t) => {
  const f = fixture(t);
  for (const version of ["1.2.3", "1.2.4"]) f.release(client, { version });
  f.done(f.install("--version", "1.2.3"));
  f.refused(f.cli("rollback"), /No previous release/);
  f.done(f.cli("update", "--version", "1.2.4"));
  const file = join(f.previous, "web/index.html");
  const page = readFileSync(file);
  writeFileSync(file, "changed");
  const before = f.snapshot();
  f.refused(f.cli("rollback"), /Release files changed/);
  assert.equal(f.snapshot(), before);
  assert.equal(f.cli("-V").stdout, "aeolus 1.2.4\n");
  writeFileSync(file, page);
  // The time of the file changed as well, which counts as an edit.
  f.refused(f.cli("rollback"), /Release files changed/);
  assert.equal(f.active(), "versions/1.2.4");
});

test("the released format of v0.1.6 still installs, online and offline", (t) => {
  if (foreign) return t.skip(foreign);
  const f = fixture(t);
  // The client is the current one here. Only the description is old.
  const { dir, descriptor } = f.release(
    { ...client, old: true },
    { version: "0.1.6" },
  );
  f.publish("0.1.6");
  f.done(f.install());
  assert.deepEqual(f.requests(), [
    latest + sums,
    latest + "release.txt",
    downloads + "v0.1.6/" + core,
  ]);
  assert.equal(f.record("0.1.6"), descriptor);
  f.done(f.install("--version", "0.1.6", "--with-pi"));
  assert.deepEqual(f.requests(), [
    downloads + "v0.1.6/" + sums,
    downloads + "v0.1.6/release.txt",
    downloads + "v0.1.6/" + core,
    downloads + "v0.1.6/" + addon,
  ]);
  const before = f.snapshot();
  const file = join(dir, "release.txt");
  writeFileSync(file, descriptor.replace(" 20\n", " 21\n"));
  f.refused(f.install(), /does not match its checksum/);
  f.refused(f.install("--from", dir), /does not match its checksum/);
  assert.equal(f.snapshot(), before);
  writeFileSync(file, descriptor);
  f.done(f.install("--from", dir));
  // The offline instructions of v0.1.6 did not need the checksum file.
  rmSync(join(dir, sums));
  f.done(f.install("--from", dir));
  assert.equal(f.snapshot(), before);
  for (const bad of [
    descriptor + "extra\n",
    descriptor.replace("0.1.6", "0.1.6-dev"),
    descriptor.replace(" 20\n", "\n"),
    descriptor.replace("a".repeat(40), "$(id)"),
  ]) {
    writeFileSync(file, bad);
    f.refused(f.install("--from", dir), /Invalid release/);
  }
  assert.equal(f.snapshot(), before);
});

test(
  "v0.1.6 cannot update itself, and the installer moves it both ways",
  old,
  (t) => {
    const f = fixture(t);
    // Its own sources, installer and record. Only the packages are stand-ins.
    const { dir, descriptor } = f.release(earlier, { version: "0.1.6" });
    f.release(client, { version: "0.1.7" });
    f.publish("0.1.6");
    f.done(f.run("sh", [join(dir, "install.sh")]));
    f.done(f.cli("install", "pi"));
    const state = join(f.home, ".local/state/aeolus");
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, "note"), "a conversation");
    const pi = () => readlinkSync(join(f.root, "pi/current"));
    assert.equal(f.record("0.1.6"), descriptor);

    // The next release has no release.txt. The old updater stops before it
    // changes anything, and it can still add Pi for its own version.
    f.publish("0.1.7");
    const before = f.snapshot();
    f.requests();
    for (const args of [
      ["update"],
      ["update", "--with-pi"],
      ["update", "pi"],
    ]) {
      f.refused(f.cli(...args), /Download failed\. No version was switched/);
      assert.deepEqual(f.requests(), [former + "latest/download/release.txt"]);
    }
    const next = join(f.mirror, "v0.1.7");
    assert.notEqual(f.cli("update", "--from", next).status, 0);
    assert.equal(f.snapshot(), before);
    assert.equal(f.cli("-V").stdout, "aeolus 0.1.6\n");
    f.done(f.cli("install", "pi"));

    // The command from the README, first without and then with Pi.
    f.done(f.install());
    assert.equal(f.cli("-V").stdout, "aeolus 0.1.7\n");
    assert.deepEqual([f.active(), pi()], ["versions/0.1.7", "versions/0.1.6"]);
    f.done(f.install("--with-pi"));
    assert.equal(pi(), "versions/0.1.7");
    f.done(f.cli("update"));

    // Each side reads the record that the other one wrote.
    f.done(f.cli("rollback"));
    assert.equal(f.cli("-V").stdout, "aeolus 0.1.6\n");
    f.done(f.cli("rollback"));
    assert.equal(f.cli("-V").stdout, "aeolus 0.1.7\n");
    f.done(f.cli("update", "--version", "0.1.6", "--with-pi"));
    assert.deepEqual([f.active(), pi()], ["versions/0.1.6", "versions/0.1.6"]);
    f.done(f.install("--from", next, "--with-pi"));
    assert.deepEqual([f.active(), pi()], ["versions/0.1.7", "versions/0.1.7"]);
    assert.equal(readFileSync(join(state, "note"), "utf8"), "a conversation");
    assert.deepEqual(readdirSync(state), ["note"]);
  },
);
