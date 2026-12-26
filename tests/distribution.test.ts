import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { promisify } from "node:util";
import { entry, nodeCommand, packaged } from "../src/core/runtime.ts";
import { outputDigest } from "../src/core/web-client.ts";
import { freeAddress } from "./client-fixture.ts";

const exec = promisify(execFile);
test(
  "packaging refuses unrelated files and corrupt cached inputs before extraction",
  { skip: process.platform !== "linux" && "Linux only" },
  async (t) => {
    const tmp = mkdtempSync(join(tmpdir(), "ae build-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    const out = join(tmp, "artifacts");
    const build = (path: string, ...target: string[]) =>
      exec("scripts/distribution/build.sh", [path, ...target], {
        env: { ...process.env, AEOLUS_BUILD_CACHE: tmp },
      });
    await assert.rejects(build(out, "armv7l"), /x86_64 or ARM64/);
    assert.deepEqual(readdirSync(tmp), []);
    const inputs = readFileSync("scripts/distribution/inputs.tsv", "utf8");
    for (const [arch, machine, cpu] of [
      ["arm64", "aarch64", "arm64"],
      ["x86_64", "x86_64", "x64"],
    ]) {
      const cache = join(tmp, machine);
      mkdirSync(cache);
      const files = new Set<string>();
      for (const line of inputs.trim().split("\n")) {
        const [platform, sha, file, url] = line.split(/\s+/);
        if (platform !== arch && platform !== "all") continue;
        assert.match(sha, /^[a-f0-9]{64}$/);
        assert.ok(url.endsWith("/" + file) || platform === "all");
        if (file.endsWith(".apk")) assert.ok(url.includes("/" + machine + "/"));
        assert.ok(!files.has(file));
        files.add(file);
        writeFileSync(join(cache, file), "corrupt");
      }
      assert.ok(files.has(`node-v24.23.0-linux-${cpu}-musl.tar.xz`));
      assert.equal(files.size, 7);
      await assert.rejects(build(tmp, arch), /must be empty/);
      await assert.rejects(
        build(out, arch),
        (error: Error & { stdout: string }) => {
          assert.match(error.message, /checksum did NOT match/);
          assert.ok(error.stdout.includes(cache + "/node-"));
          return true;
        },
      );
      assert.deepEqual(readdirSync(out), []);
    }
  },
);

test(
  "a refused, dropped or shortened download is repeated and a wrong file is not kept",
  { skip: process.platform !== "linux" && "Linux only" },
  async (t) => {
    const tmp = mkdtempSync(join(tmpdir(), "ae fetch-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    const cache = join(tmp, "cache");
    mkdirSync(cache);
    const [key, cert] = ["key.pem", "cert.pem"].map((name) => join(tmp, name));
    execFileSync(
      "openssl",
      // prettier-ignore
      ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
        "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
        "-keyout", key, "-out", cert],
      { stdio: "ignore" },
    );
    writeFileSync(join(tmp, ".curlrc"), `cacert = "${cert}"\n`);
    const body = Buffer.alloc(100_000, "input");
    const requests: string[] = [];
    const server = createServer(
      { key: readFileSync(key), cert: readFileSync(cert) },
      (request, response) => {
        requests.push(request.url!);
        const attempt = requests.filter((url) => url === request.url).length;
        if (request.url === "/wrong") return void response.end("other");
        if (attempt === 1) return void response.writeHead(503).end();
        if (attempt === 2) return void request.socket.destroy();
        response.writeHead(200, { "content-length": body.length });
        if (attempt > 3) return void response.end(body);
        response.write(body.subarray(0, 50_000), () =>
          request.socket.destroy(),
        );
      },
    );
    await new Promise<void>((done) =>
      server.listen(0, "127.0.0.1", () => done()),
    );
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const { port } = server.address() as { port: number };
    const fetch = (lines: string) => {
      const run = exec("scripts/distribution/fetch.sh", [cache], {
        env: { PATH: process.env.PATH, HOME: tmp },
      });
      run.child.stdin!.end(lines);
      return run;
    };
    const sha = createHash("sha256").update(body).digest("hex");
    const line = (name: string) =>
      `${sha}  ${name}  https://localhost:${port}/${name}\n`;
    await fetch(line("good"));
    assert.equal(requests.length, 4);
    assert.deepEqual(readFileSync(join(cache, "good")), body);
    await assert.rejects(fetch(line("wrong")), /checksum did NOT match/);
    assert.deepEqual(readdirSync(cache), ["good"]);
    await fetch(line("good"));
    assert.deepEqual(requests.slice(4), ["/wrong"]);
  },
);

test(
  "the license texts of the inputs need no download",
  { skip: process.platform !== "linux" && "Linux only" },
  async (t) => {
    const tmp = mkdtempSync(join(tmpdir(), "ae license-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    // Nothing listens there, so any download would fail.
    const proxy = "http://" + (await freeAddress());
    writeFileSync(join(tmp, ".curlrc"), `proxy = "${proxy}"\n`);
    const cache = join(tmp, "cache");
    mkdirSync(cache);
    const rows = readFileSync("scripts/distribution/inputs.tsv", "utf8")
      .split("\n")
      .filter((row) => row.startsWith("all "))
      .map((row) => row.split(/\s+/).slice(1));
    const run = exec("scripts/distribution/fetch.sh", [cache], {
      env: { PATH: process.env.PATH, HOME: tmp },
    });
    run.child.stdin!.end(rows.map((row) => row.join("  ") + "\n").join(""));
    await run;
    const names = rows.map(([, name]) => name).sort();
    assert.equal(names.length, 3);
    assert.deepEqual(readdirSync(cache).sort(), names);
    // A text without a row would have neither an origin nor a checksum.
    assert.deepEqual(
      readdirSync("scripts/distribution/licenses").sort(),
      names,
    );
  },
);

test("a failed toolchain download is repeated a few times only", async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "ae retry-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const log = join(tmp, "log");
  writeFileSync(join(tmp, "sleep"), '#!/bin/sh\necho "sleep $1" >> "$LOG"\n', {
    mode: 0o755,
  });
  // Succeeds once the log has as many attempts as its first argument asks for.
  const tool = join(tmp, "some tool");
  writeFileSync(
    tool,
    '#!/bin/sh\necho "$2" >> "$LOG"\n[ "$(grep -c "^a b$" "$LOG")" -ge "$1" ] || exit 7\n',
    { mode: 0o755 },
  );
  const attempts = async (needed: number) => {
    rmSync(log, { force: true });
    const code = await exec(".github/retry.sh", [tool, String(needed), "a b"], {
      env: { PATH: tmp + ":" + process.env.PATH, LOG: log },
    }).then(
      () => 0,
      (error) => error.code,
    );
    return [code, readFileSync(log, "utf8").trim().split("\n")];
  };
  assert.deepEqual(await attempts(1), [0, ["a b"]]);
  assert.deepEqual(await attempts(3), [
    0,
    ["a b", "sleep 5", "a b", "sleep 15", "a b"],
  ]);
  const [code, lines] = await attempts(9);
  assert.equal(code, 7);
  assert.equal(lines.filter((line: string) => line === "a b").length, 5);
});

test("archives retain the matching native helpers and reject foreign ELF files", async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "ae tree-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const list = async () =>
    (
      await exec("python3", [
        "scripts/distribution/tree.py",
        tmp,
        "unused",
        "unused",
      ])
    ).stdout.split("\0");
  const elf = (machine: number) => {
    const bytes = Buffer.alloc(20);
    bytes.set([0x7f, 69, 76, 70, 2, 1]);
    bytes.writeUInt16LE(machine, 18);
    return bytes;
  };
  for (const [target, cpu, machine] of [
    ["linux-arm64", "arm64", 183],
    ["linux-x86_64", "x64", 62],
  ] as const) {
    writeFileSync(
      join(tmp, "build-info.json"),
      JSON.stringify({ target, component: "pi", commit: "a".repeat(40) }),
    );
    const addon = `node_modules/@koromix/koffi-linux-${cpu}`;
    for (const libc of ["linux", "musl"]) {
      const dir = join(tmp, addon, libc + "_" + cpu);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "koffi.node"), elf(machine));
    }
    const sdk = `node_modules/@microsoft/copilot-sdk-linuxmusl-${cpu}`;
    for (const tool of ["ripgrep", "tgrep"]) {
      for (const build of ["linux-x64", "linuxmusl-" + cpu]) {
        const dir = join(tmp, sdk, tool, "bin", build);
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          join(dir, "search"),
          elf(build === "linux-x64" ? 62 : machine),
        );
      }
    }
    const pi = "node_modules/@earendil-works/pi-tui/native";
    for (const os of ["linux", "win32", "darwin"]) {
      for (const arch of ["x64", "arm64"]) {
        const dir = join(tmp, pi, os, "prebuilds", os + "-" + arch);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "helper.node"), elf(arch === "x64" ? 62 : 183));
      }
    }
    const paths = await list();
    assert.deepEqual(
      paths.filter((path) => path.startsWith(pi)),
      [`${pi}/linux/prebuilds/linux-${cpu}/helper.node`],
    );
    for (const tool of ["ripgrep", "tgrep"]) {
      assert.ok(paths.includes(`${sdk}/${tool}/bin/linuxmusl-${cpu}/search`));
      assert.ok(!paths.includes(`${sdk}/${tool}/bin/linux-x64/search`));
    }
    assert.ok(paths.includes(`${addon}/musl_${cpu}/koffi.node`));
    assert.ok(!paths.includes(`${addon}/linux_${cpu}/koffi.node`));
    writeFileSync(
      join(tmp, addon, "runtime.node"),
      elf(machine === 62 ? 183 : 62),
    );
    await assert.rejects(list(), /Wrong ELF architecture.*runtime\.node/);
    rmSync(join(tmp, "node_modules"), { recursive: true });
  }
});

test("the archive carries the license of adopted source and refuses to miss it", async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "ae notice-"));
  const archive = join(tmp, "archive");
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  mkdirSync(join(archive, "notices"), { recursive: true });
  const [crates, bundled] = ["crates.json", "bundled.json"].map((name) =>
    join(tmp, name),
  );
  writeFileSync(crates, JSON.stringify({ packages: [] }));
  writeFileSync(bundled, "[]");
  writeFileSync(
    join(archive, "build-info.json"),
    JSON.stringify({
      target: "linux-x86_64",
      component: "aeolus",
      commit: "a".repeat(40),
    }),
  );
  const list = () =>
    exec("python3", ["scripts/distribution/tree.py", archive, crates, bundled]);
  // Copy what the build copies, line by line.
  const build = readFileSync("scripts/distribution/build.sh", "utf8");
  const copies = [
    ...build.matchAll(/install -m644 (\S+LICENSE) "\$dst\/(notices\/\S+)"/g),
  ];
  assert.deepEqual(
    copies.map(([, , to]) => to),
    ["notices/markdown.LICENSE", "notices/redact.LICENSE"],
  );
  for (const [, from, to] of copies) {
    await assert.rejects(list(), (error: { stderr: string }) =>
      error.stderr.includes("Missing license: " + to),
    );
    copyFileSync(from, join(archive, to));
  }
  const files = (await list()).stdout.split("\0");
  const notices = readFileSync(join(archive, "THIRD-PARTY-NOTICES"), "utf8");
  for (const [, , to] of copies) {
    assert.ok(files.includes(to));
    assert.ok(notices.split("\n").some((line) => line.endsWith(": " + to)));
  }
  assert.match(
    readFileSync(join(archive, "notices/redact.LICENSE"), "utf8"),
    /hermes-agent\nCommit: [\da-f]{40}\n[^]*Copyright \(c\) 2025 Nous Research\n\nPermission is hereby granted[^]*AS IS/,
  );
});

test("entry points follow the parent module, including paths with spaces", () => {
  assert.equal(packaged, false);
  assert.equal(nodeCommand, process.execPath);
  for (const suffix of ["ts", "js"]) {
    const parent = pathToFileURL("/example.ts 1/#/app." + suffix);
    assert.equal(
      entry(parent.href, "./worker.ts"),
      "/example.ts 1/#/worker." + suffix,
    );
  }
});

test("emitted CLI starts the matching daemon and terminal without Git or Cargo", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ae dist-"));
  const home = join(root, "state");
  const app = join(root, "app");
  const bin = join(root, "runtime");
  const cli = (...args: string[]) =>
    exec(process.execPath, [join(app, "cli/main.js"), ...args], {
      cwd: tmpdir(),
      env: { HOME: root, AEOLUS_HOME: home, PATH: bin },
      timeout: 12000,
    });
  t.after(async () => {
    await cli("daemon", "stop").catch(() => {});
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, "node"));
  symlinkSync(resolve("node_modules"), join(root, "node_modules"));
  const version = "1.2.3-dev";
  const info = { version, commit: "abcdef01".repeat(5) };
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ type: "module", version }),
  );
  const manifest = join(root, "build-info.json");
  writeFileSync(manifest, JSON.stringify(info));
  await exec(process.execPath, [
    resolve("node_modules/typescript/bin/tsc"),
    "-p",
    "scripts/distribution",
    "--outDir",
    app,
  ]).catch((e) => {
    throw Error(e.stdout + e.stderr);
  });
  assert.equal((await cli("-V")).stdout, "aeolus 1.2.3-dev (abcdef0)\n");
  const foreign = process.arch === "arm64" ? "linux-x86_64" : "linux-arm64";
  await assert.rejects(
    exec(process.execPath, [
      join(app, "cli/installation.js"),
      root,
      home,
      "core",
      foreign,
    ]),
    /architecture does not match the host/,
  );
  await assert.rejects(cli("tui", "--debug"), /source checkout/);
  writeFileSync(
    join(bin, "aeolus-tui"),
    '#!/bin/sh\nprintf "%s" "$AEOLUS_SOCKET"\n',
    { mode: 0o700 },
  );
  assert.equal((await cli("tui")).stdout, join(home, "aeolusd.sock"));
  assert.deepEqual(JSON.parse((await cli("daemon", "status")).stdout), {
    ok: true,
    version,
    commit: "abcdef0",
    dirty: false,
  });
  await cli("daemon", "stop");
  // Only a checkout has sources to compare the browser client with. The
  // emitted app/ directory must not pass for them.
  mkdirSync(join(root, ".config/aeolus"), { recursive: true });
  writeFileSync(
    join(root, ".config/aeolus/config.json"),
    JSON.stringify({ web: { enabled: true } }),
  );
  // It has no sources either, so it serves what it contains and builds nothing.
  const listen = await freeAddress();
  copyFileSync("LICENSE", join(root, "LICENSE"));
  writeFileSync(
    join(root, ".config/aeolus/config.json"),
    JSON.stringify({ web: { enabled: true, listen } }),
  );
  const client = async () =>
    JSON.parse((await cli("web", "status", "--json")).stdout).client;
  assert.equal((await cli("daemon", "start")).stderr, "");
  const { state, reason, action } = await client();
  assert.deepEqual([state, action], ["missing", undefined]);
  assert.match(reason, /Reinstall Aeolus/);
  const install = (code: string) => {
    mkdirSync(join(root, "web"), { recursive: true });
    writeFileSync(
      join(root, "web/index.html"),
      '<script src="/a.js"></script>',
    );
    writeFileSync(join(root, "web/a.js"), code);
    const inputs = createHash("sha256").update(code).digest("hex");
    const outputs = outputDigest(join(root, "web"));
    writeFileSync(
      join(root, "web/build.json"),
      JSON.stringify({ inputs, outputs }),
    );
  };
  install("first");
  assert.equal((await cli("daemon", "restart")).stderr, "");
  assert.equal((await client()).state, "current");
  // An update replaces the files below the running daemon.
  install("second");
  assert.equal((await client()).state, "restart");
  await cli("daemon", "restart");
  assert.equal((await client()).state, "current");
  await cli("daemon", "stop");

  const { stdout } = await cli("doctor", "--json").catch((e) => e);
  const ids = JSON.parse(stdout).checks.map((c: { id: string }) => c.id);
  assert(ids.includes("web") && !ids.includes("web.client"), String(ids));
  for (const bad of [
    { ...info, version: "other" },
    { ...info, commit: "not-a-commit" },
  ]) {
    writeFileSync(manifest, JSON.stringify(bad));
    await assert.rejects(cli("--version"), /Invalid build metadata/);
  }
});
