import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { installer } from "./releases.ts";

// Real shell, tar and checksum operations. Stop at the call into the
// downloaded runtime and record the selected pair without executing Node.
function release(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "ae architectures-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const file = (name: string) => join(home, name);
  const program = (path: string, body: string) =>
    writeFileSync(file(path), "#!/bin/sh\nset -eu\n" + body + "\n", {
      mode: 0o700,
    });
  program("uname", 'echo "$HOST_OS"');
  program(
    "curl",
    `while [ "$#" -gt 0 ]; do
  case $1 in
    https://*) url=$1 ;;
    -o) shift; dest=$1 ;;
  esac
  shift
done
echo "$url" >> "$HOME/urls"
cp "$HOME/$(basename "$url")" "$dest"`,
  );
  const commit = "a".repeat(40);
  const lines = [
    "# aeolus-release 1",
    "# version 1.2.3",
    "# commit " + commit,
    "# pi 1.9.1",
  ];
  const descriptors = new Map<string, string>();
  for (const arch of ["x86_64", "arm64"]) {
    const hashes = [];
    for (const part of ["core", "pi"]) {
      const pkg =
        (part === "core" ? "aeolus-" : "aeolus-pi-") +
        "linux-" +
        arch +
        ".tar.gz";
      const dir = file(arch + "/" + part);
      mkdirSync(join(dir, "runtime"), { recursive: true });
      writeFileSync(join(dir, "arch"), arch + "\n");
      const paths = ["arch"];
      if (part === "core") {
        program(
          arch + "/core/runtime/node",
          `echo "$4 $5"
cat "$3/release.txt"
if [ "$4" != pi ]; then cat "$3/core/arch"; fi
if [ "$4" != core ]; then cat "$3/pi/arch"; fi`,
        );
        paths.push("runtime/node");
      }
      execFileSync("tar", ["-czf", file(pkg), "-C", dir, ...paths]);
      const digest = createHash("sha256")
        .update(readFileSync(file(pkg)))
        .digest("hex");
      hashes.push(digest);
      lines.push(
        "# size " + pkg + " " + (arch === "arm64" ? 30 : 10),
        digest + "  " + pkg,
      );
    }
    descriptors.set(
      arch,
      [
        "1.2.3",
        commit,
        ...hashes,
        "1.9.1",
        ...(arch === "arm64" ? [30, 30] : [10, 10]),
      ].join(" "),
    );
  }
  writeFileSync(file("release.txt"), descriptors.get("x86_64") + "\n");
  const manifest = lines.join("\n") + "\n";
  const put = (s: string) => writeFileSync(file("SHA256SUMS"), s);
  put(manifest);
  const run = (host: string, args: string[]) => {
    writeFileSync(file("urls"), "");
    const result = spawnSync("/bin/sh", [installer, ...args], {
      env: { HOME: home, HOST_OS: host, PATH: home + ":/usr/bin:/bin" },
      encoding: "utf8",
      timeout: 8000,
    });
    const root = file(".local/lib/aeolus");
    if (existsSync(root))
      assert.ok(
        !readdirSync(root).some((name) => name.startsWith(".install.")),
      );
    return {
      ...result,
      urls: readFileSync(file("urls"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((url) => url.split("/releases/")[1]),
    };
  };
  return { home, file, run, manifest, descriptors, put };
}

test("Linux installer selects the host pair offline and pins all downloads to one tag", (t) => {
  const { home, file, run, descriptors } = release(t);
  for (const [host, arch] of [
    ["Linux aarch64", "arm64"],
    ["Linux arm64", "arm64"],
    ["Linux x86_64", "x86_64"],
  ]) {
    const offline = run(host, ["--from", home, "--with-pi"]);
    assert.equal(offline.status, 0, offline.stderr);
    assert.deepEqual(offline.urls, []);
    assert.ok(
      offline.stdout.endsWith(
        `both linux-${arch}\n${descriptors.get(arch)}\n${arch}\n${arch}\n`,
      ),
    );
    const online = run(host, []);
    assert.equal(online.status, 0, online.stderr);
    assert.deepEqual(online.urls, [
      "latest/download/SHA256SUMS",
      `download/v1.2.3/aeolus-linux-${arch}.tar.gz`,
    ]);
  }
  const tagged = run("Linux aarch64", ["--with-pi", "--version", "1.2.3"]);
  assert.equal(tagged.status, 0, tagged.stderr);
  assert.deepEqual(tagged.urls, [
    "download/v1.2.3/SHA256SUMS",
    "download/v1.2.3/aeolus-linux-arm64.tar.gz",
    "download/v1.2.3/aeolus-pi-linux-arm64.tar.gz",
  ]);
  const current = file(".local/lib/aeolus/current/runtime");
  mkdirSync(current, { recursive: true });
  writeFileSync(
    join(current, "node"),
    readFileSync(file("arm64/core/runtime/node")),
    { mode: 0o700 },
  );
  const pi = run("Linux arm64", ["--pi-only", "--version", "v1.2.3"]);
  assert.equal(pi.status, 0, pi.stderr);
  assert.ok(
    pi.stdout.endsWith(`pi linux-arm64\n${descriptors.get("arm64")}\narm64\n`),
  );
  assert.deepEqual(pi.urls, [
    "download/v1.2.3/SHA256SUMS",
    "download/v1.2.3/aeolus-pi-linux-arm64.tar.gz",
  ]);
});

test("unsupported machines and incomplete or ambiguous ARM64 manifests fail before fetching a package", (t) => {
  const { home, file, run, manifest, put } = release(t);
  for (const host of [
    "Linux armv7l",
    "Darwin arm64",
    "Linux riscv64",
    "Linux amd64-extra",
  ]) {
    const result = run(host, []);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Expected Linux/);
    assert.deepEqual(result.urls, []);
    assert.ok(!existsSync(file(".local")));
  }
  const missing = manifest
    .split("\n")
    .filter((line) => !line.includes("arm64"))
    .join("\n");
  const pinned = ["--with-pi", "--version", "1.2.3"];
  const absent = /This release has no linux-arm64 packages/;
  for (const broken of [
    missing,
    manifest.replace("# aeolus-release 1", "# aeolus-release 2"),
    manifest.replace("# version 1.2.3", "# version 1.2.4"),
    manifest + "# size aeolus-linux-arm64.tar.gz 30\n",
    manifest + "b".repeat(64) + "  aeolus-linux-arm64.tar.gz\n",
    manifest.replace(/# size aeolus-pi-linux-arm64\.tar\.gz 30\n/, ""),
    manifest.replace(
      "aeolus-linux-arm64.tar.gz 30",
      "aeolus-linux-arm64.tar.gz 0",
    ),
    manifest.replace("  aeolus-pi-linux-arm64", "  ../aeolus-pi-linux-arm64"),
    "b".repeat(64) + "  aeolus-linux-x86_64.tar.gz\n",
  ]) {
    put(broken);
    const result = run("Linux arm64", pinned);
    assert.notEqual(result.status, 0, broken);
    // Only a release without them says so. A damaged one is no reason to
    // look for another release.
    assert.equal(
      absent.test(result.stderr),
      broken === missing || !broken.startsWith("#"),
      result.stderr,
    );
    assert.deepEqual(result.urls, ["download/v1.2.3/SHA256SUMS"]);
  }
  rmSync(file("SHA256SUMS"));
  assert.match(run("Linux aarch64", ["--from", home]).stderr, absent);
  assert.equal(run("Linux x86_64", ["--from", home]).status, 0);
  const legacy = createHash("sha256")
    .update(readFileSync(file("release.txt")))
    .digest("hex");
  put(legacy + "  release.txt\n");
  assert.equal(run("Linux x86_64", ["--from", home]).status, 0);
  put("e".repeat(64) + "  release.txt\n");
  assert.match(
    run("Linux x86_64", ["--from", home]).stderr,
    /does not match its checksum/,
  );
  put(manifest);
  writeFileSync(
    file("aeolus-pi-linux-arm64.tar.gz"),
    readFileSync(file("aeolus-pi-linux-x86_64.tar.gz")),
  );
  assert.match(
    run("Linux arm64", ["--from", home, "--with-pi"]).stderr,
    /Checksum mismatch/,
  );
});
