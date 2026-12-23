import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readdirSync,
  readSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, dirname, resolve, basename } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { home, identity } from "../core/config.ts";
import { packaged, sourceRoot } from "../core/runtime.ts";
import { supportedSchema } from "../core/schema.ts";
import { checkPi } from "../modules/executors/pi/binary.ts";

type Part = "core" | "pi";
type Release = {
  version: string;
  commit: string;
  pi: string;
  coreHash: string;
  piHash: string;
};
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const managed = ".aeolus-release";
const inventory = ".aeolus-files";
const executable = "../lib/aeolus/current/bin/aeolus";
const stat = (file: string) => lstatSync(file, { throwIfNoEntry: false });

function release(text: string): Release {
  const fields = text.slice(0, -1).split(" ");
  const [version, commit, coreHash, piHash, pi, coreSize, piSize] = fields;
  if (
    !text.endsWith("\n") ||
    fields.length !== 7 ||
    ![coreSize, piSize].every((size) => /^[1-9]\d{0,6}$/.test(size)) ||
    !stable.test(version) ||
    !stable.test(pi) ||
    !/^[a-f0-9]{40}$/.test(commit) ||
    ![coreHash, piHash].every((value) => /^[a-f0-9]{64}$/.test(value))
  )
    throw Error("Invalid release descriptor");
  return { version, commit, coreHash, piHash, pi };
}

function ownDirectory(path: string) {
  const st = stat(path);
  if (!st?.isDirectory() || st.uid !== process.getuid?.() || st.mode & 0o022)
    throw Error(
      "Use an installation directory owned by you without group or public write access",
    );
}

function link(path: string) {
  if (!stat(path)) return;
  const value = readlinkSync(path);
  if (!value.startsWith("versions/") || !stable.test(value.slice(9)))
    throw Error("Refusing to replace an unknown installation link");
  return value;
}

function swap(path: string, value?: string) {
  if (!value) {
    if (stat(path)) unlinkSync(path);
    return;
  }
  const next = path + "." + randomUUID();
  symlinkSync(value, next);
  try {
    renameSync(next, path);
  } finally {
    if (stat(next)) unlinkSync(next);
  }
}

// A stopped daemon can still have detached workers. Do not acquire the
// store, migrate it or replay work while replacing a program.
export function idle(state: string, schema = supportedSchema) {
  if (stat(join(state, "aeolusd.sock")))
    throw Error(
      "Check active work and stop the daemon before switching versions",
    );
  const file = join(state, "state.sqlite");
  if (!stat(file)) return;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (Number(db.prepare("PRAGMA user_version").get()?.user_version) > schema)
      throw Error(
        "This build cannot read the current database. No rollback performed.",
      );
    const owner = db.prepare("SELECT pid,birth FROM owner").get();
    if (owner && identity(Number(owner.pid)) === owner.birth)
      throw Error("Stop the daemon before switching versions");
    if (
      db
        .prepare(
          "SELECT 1 FROM runs WHERE json_extract(body,'$.status') IN ('running','queued','delegated','uncertain','waiting','waiting_quota') LIMIT 1",
        )
        .get()
    )
      throw Error(
        "Unsettled work. Reconnect to the current daemon and finish or resolve it first.",
      );
  } finally {
    db.close();
  }
}

function nativeTarget() {
  if (process.arch === "x64") return "linux-x86_64";
  if (process.arch === "arm64") return "linux-arm64";
  throw Error("Expected Linux x86_64 or ARM64");
}

function validate(path: string, part: Part, expected: Release) {
  ownDirectory(path);
  const info = JSON.parse(readFileSync(join(path, "build-info.json"), "utf8"));
  if (
    info.component !== (part === "pi" ? "pi" : "aeolus") ||
    info.version !== expected.version ||
    info.commit !== expected.commit ||
    info.target !== nativeTarget() ||
    info.pi !== expected.pi ||
    !Number.isSafeInteger(info.schema) ||
    info.schema < 1
  )
    throw Error("Package identity does not match the release");
  return info.schema as number;
}

function verifyCore(path: string, release: Release) {
  const probe = spawnSync(join(path, "bin/aeolus"), ["-V"], {
    cwd: path,
    timeout: 10000,
    encoding: "utf8",
    env: { HOME: path, PATH: "/usr/bin:/bin" },
  });
  if (probe.status !== 0 || probe.stdout.trim() !== "aeolus " + release.version)
    throw Error("Installed build failed its version check");
  const check = (name: string) => {
    if (!stat(join(path, name))?.isFile()) throw Error("Incomplete release");
  };
  for (const name of [
    "runtime/aeolus-tui",
    "app/daemon.js",
    "web/index.html",
    "ui/zh-CN.json",
    "LICENSE",
  ])
    check(name);
  // The page names its own script, in this and in every earlier release.
  const page = readFileSync(join(path, "web/index.html"), "utf8");
  for (const [, name] of page.matchAll(/<script\b[^>]*\bsrc="(\/[^"]+)"/g))
    check("web" + name);
}

function lock<T>(root: string, action: () => T) {
  ownDirectory(root);
  const guard = join(root, ".switch");
  try {
    mkdirSync(guard, { mode: 0o700 });
  } catch {
    throw Error(
      "Another installation is switching versions. Check the .switch lock.",
    );
  }
  try {
    return action();
  } finally {
    rmdirSync(guard);
  }
}

function verifyManaged(path: string, part: Part) {
  const text = readFileSync(join(path, managed), "utf8");
  const expected = release(text);
  if (basename(path) !== expected.version)
    throw Error("Unknown installation directory");
  const schema = validate(path, part, expected);
  return { text, expected, schema };
}

// Guard cleanup even if a user has put data or edited files inside the
// distribution. Never follow links or delete an unrecognized directory.
function fileSet(dir: string) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(128 * 1024);
  function visit(base: string) {
    for (const file of readdirSync(base).sort()) {
      if (base === dir && file === inventory) continue;
      const path = join(base, file);
      const info = lstatSync(path, { bigint: true });
      hash.update(
        JSON.stringify([
          path.slice(dir.length),
          String(info.size),
          String(info.mtimeNs),
          String(info.mode),
        ]),
      );
      if (info.isDirectory()) {
        visit(path);
        continue;
      }
      if (!info.isFile() || info.nlink !== 1n)
        throw Error("Unexpected file in installation");
      // Checkout and backup tools can restore an old timestamp after
      // editing a file. Compare bytes before rolling back or removing it.
      const fd = openSync(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const file = fstatSync(fd, { bigint: true });
        if (!file.isFile() || file.dev !== info.dev || file.ino !== info.ino)
          throw Error("Release files changed during verification");
        for (;;) {
          const count = readSync(fd, buffer);
          if (!count) break;
          hash.update(buffer.subarray(0, count));
        }
      } finally {
        closeSync(fd);
      }
    }
  }
  visit(dir);
  return hash.digest("hex");
}

function unchanged(path: string) {
  if (fileSet(path) !== readFileSync(join(path, inventory), "utf8"))
    throw Error(
      "Release files changed. Preserve local files before continuing.",
    );
}

export async function activate(
  prefix: string,
  stage: string,
  mode: string,
  state = home,
) {
  const root = resolve(prefix, "lib/aeolus");
  if (
    dirname(resolve(stage)) !== root ||
    !basename(stage).startsWith(".install.") ||
    !["core", "pi", "both"].includes(mode)
  )
    throw Error("Invalid installation staging directory");
  ownDirectory(root);
  ownDirectory(stage);
  const text = readFileSync(join(stage, "release.txt"), "utf8");
  const expected = release(text);
  const parts: Part[] = mode === "both" ? ["pi", "core"] : [mode as Part];
  for (const part of parts) {
    const dir = join(stage, part);
    validate(dir, part, expected);
    if (part === "core") verifyCore(dir, expected);
    else {
      const check = await checkPi(join(dir, "bin/pi"), 15000);
      if (check.status !== "compatible" || check.version !== expected.pi)
        throw Error("Selected Pi did not pass its offline compatibility check");
    }
  }

  const bin = resolve(prefix, "bin/aeolus");
  const target = "versions/" + expected.version;
  lock(root, () => {
    mkdirSync(dirname(bin), { recursive: true, mode: 0o755 });
    ownDirectory(dirname(bin));
    const present = stat(bin);
    if (
      present &&
      (!present.isSymbolicLink() || readlinkSync(bin) !== executable)
    )
      throw Error("Refusing to replace an unrelated executable");
    if (mode === "pi" && (!present || !link(join(root, "current"))))
      throw Error("Install Aeolus first");
    const changes: { path: string; previous?: string }[] = [];
    const change = (path: string, value: string) => {
      const previous = link(path);
      if (value === previous) return;
      swap(path, value);
      changes.push({ path, previous });
    };
    try {
      for (const part of parts) {
        const base = part === "pi" ? join(root, "pi") : root;
        mkdirSync(base, { recursive: true, mode: 0o700 });
        ownDirectory(base);
        const versions = join(base, "versions");
        mkdirSync(versions, { recursive: true, mode: 0o700 });
        ownDirectory(versions);
        const current = join(base, "current");
        const old = link(current);
        if (old) verifyManaged(join(base, old), part);
        const dest = join(base, target);
        if (stat(dest)) {
          if (verifyManaged(dest, part).text !== text)
            throw Error("This version already has different contents");
          unchanged(dest);
          if (part === "core") verifyCore(dest, expected);
        } else {
          const from = join(stage, part);
          writeFileSync(join(from, managed), text, { flag: "wx", mode: 0o600 });
          writeFileSync(join(from, inventory), fileSet(from), {
            flag: "wx",
            mode: 0o600,
          });
          if (part === "core") idle(state, validate(from, part, expected));
          renameSync(from, dest);
        }
        if (old !== target) {
          if (part === "core") idle(state, validate(dest, part, expected));
          if (old) change(join(base, "previous"), old);
          change(current, target);
        }
      }
      if (!present) symlinkSync(executable, bin);
      if (mode !== "pi") verifyCore(join(root, target), expected);
    } catch (error) {
      for (const item of changes.reverse()) swap(item.path, item.previous);
      if (
        !present &&
        stat(bin)?.isSymbolicLink() &&
        readlinkSync(bin) === executable
      )
        unlinkSync(bin);
      throw error;
    }
  });
  if (mode !== "pi") {
    console.log("Installed Aeolus " + expected.version + " at " + bin);
    if (!(process.env.PATH ?? "").split(":").includes(dirname(bin)))
      console.log("Add " + dirname(bin) + " to PATH.");
    console.log(
      "Run aeolus setup or aeolus doctor. A stopped daemon stays stopped.",
    );
  }
  if (mode !== "core")
    console.log(
      "Private Pi " +
        expected.pi +
        " installed. Existing executor bindings were preserved.",
    );
}

function installedPrefix() {
  if (!packaged)
    throw Error(
      "This command needs an installed build. Update source checkouts through Git.",
    );
  const root = join(sourceRoot, "../..");
  if (
    link(join(root, "current")) !== "versions/" + basename(sourceRoot) ||
    realpathSync(join(root, "current")) !== sourceRoot
  )
    throw Error("Use the active installation to manage versions");
  verifyManaged(sourceRoot, "core");
  return resolve(root, "../..");
}

export function rollback(root: string, state = home) {
  lock(root, () => {
    ownDirectory(join(root, "versions"));
    const current = join(root, "current");
    const previous = join(root, "previous");
    const old = link(current);
    const to = link(previous);
    if (!old || !to || old === to) throw Error("No previous release");
    const { schema, expected } = verifyManaged(join(root, to), "core");
    unchanged(join(root, to));
    idle(state, schema);
    verifyCore(join(root, to), expected);
    swap(current, to);
    try {
      swap(previous, old);
    } catch (error) {
      swap(current, old);
      throw error;
    }
    console.log(
      "Activated Aeolus " +
        expected.version +
        ". Database and settings were preserved.",
    );
  });
}

export function removeInstallation(prefix: string, state = home) {
  const root = join(prefix, "lib/aeolus");
  lock(root, () => {
    idle(state);
    const bin = join(prefix, "bin/aeolus");
    ownDirectory(dirname(bin));
    ownDirectory(join(root, "versions"));
    const active = link(join(root, "current"));
    const prior = link(join(root, "previous"));
    if (!active || readlinkSync(bin) !== executable)
      throw Error("Unrecognized installation");
    const targets = new Set([active, ...(prior ? [prior] : [])]);
    for (const name of targets) {
      verifyManaged(join(root, name), "core");
      unchanged(join(root, name));
    }
    unlinkSync(bin);
    unlinkSync(join(root, "current"));
    if (prior) unlinkSync(join(root, "previous"));
    for (const name of targets) rmSync(join(root, name), { recursive: true });
    console.log(
      "Removed the selected releases. Kept settings, state, private Pi and other archived versions.",
    );
  });
}

export function installation(command: string, args: string[]) {
  const prefix = installedPrefix();
  if (command === "uninstall") {
    if (args.length !== 1 || args[0] !== "--yes")
      throw Error(
        "Run aeolus uninstall --yes to remove the active and previous builds. Configuration, data and Pi will remain.",
      );
    return removeInstallation(prefix);
  }
  if (command === "rollback") {
    if (args.length) throw Error("usage: aeolus rollback");
    return rollback(join(prefix, "lib/aeolus"));
  }
  const pi = args[0] === "pi";
  if (command === "install" && !pi)
    throw Error("usage: aeolus install pi [--from DIRECTORY]");
  if (pi) args = args.slice(1);
  const flags: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--with-pi" && !pi) flags.push(flag);
    else if (
      (flag === "--from" || (flag === "--version" && command === "update")) &&
      args[i + 1]
    )
      flags.push(flag, args[++i]);
    else
      throw Error(
        "usage: aeolus update [pi|--with-pi] [--version VERSION] [--from DIRECTORY]",
      );
  }
  if (pi) flags.push("--pi-only");
  if (command === "install") flags.push("--version", basename(sourceRoot));
  const result = spawnSync(
    "/bin/sh",
    [join(sourceRoot, "runtime/install.sh"), "--prefix", prefix, ...flags],
    { stdio: "inherit" },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

if (import.meta.main) {
  try {
    // An older installer omits the target. A foreign executable can still
    // start under binfmt, so compare with the host selected by the shell.
    if (process.argv[5] !== undefined && process.argv[5] !== nativeTarget())
      throw Error("Package architecture does not match the host");
    await activate(process.argv[2], process.argv[3], process.argv[4]);
  } catch (error) {
    console.error("Installation failed: " + (error as Error).message);
    process.exitCode = 1;
  }
}
