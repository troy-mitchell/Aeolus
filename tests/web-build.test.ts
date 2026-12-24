import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import {
  clientIssue,
  configuration,
  inputDigest,
  outputDigest,
} from "../src/core/web-client.ts";

const limit = { timeout: 30000 };

/** Find a program like a shell does, without the stubs of this file. */
function program(name: string) {
  for (const dir of process.env.PATH!.split(delimiter))
    if (dir && existsSync(join(dir, name))) return join(dir, name);
  throw Error(name + " is not installed");
}
const mv = program("mv");

// Installs an exporter like the real one: app/node_modules is not in Git.
const pnpm = `#!/usr/bin/env bash
echo "install $PWD $*" >> "$STUB/log"
if [[ -e $STUB/install ]]; then . "$STUB/install"; fi
mkdir -p node_modules/.bin
cp "$STUB/expo" node_modules/.bin/expo
`;
// The page, its assets and one script named after its content.
const expo = `#!/usr/bin/env bash
echo "export $PWD $*" >> "$STUB/log"
env > "$STUB/environment"
out=\${!#}
js=$out/_expo/static/js/web
mkdir -p "$js"
cp -R public/. "$out"
cat src/App.tsx > "$js/new.js"
if [[ -e $STUB/export ]]; then . "$STUB/export"; fi
read -r hash _ < <(md5sum "$js/new.js")
mv "$js/new.js" "$js/index-$hash.js"
echo "<html ><script src=\\"/_expo/static/js/web/index-$hash.js\\"></script></html>" > "$out/index.html"
echo '{}' > "$out/metadata.json"
if [[ -e $STUB/exported ]]; then . "$STUB/exported"; fi
echo "Exported: $out"
`;

type Result = {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
};

/** A checkout with the script, the smallest set of sources and stub tools. */
class Checkout {
  dir: string;
  root: string;
  stub: string;
  env: NodeJS.ProcessEnv;
  children: ChildProcess[] = [];
  constructor(t: TestContext) {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), "ae web-")));
    this.root = join(this.dir, "a checkout");
    this.stub = join(this.dir, "stub");
    t.after(() => {
      for (const { pid } of this.children)
        try {
          process.kill(-pid!, "SIGKILL");
        } catch {
          // It has ended.
        }
      for (const pid of this.pids()) if (alive(pid)) process.kill(pid, 9);
      rmSync(this.dir, { recursive: true, force: true });
    });
    this.write(this.stub, { "bin/pnpm": pnpm, expo, log: "" });
    for (const name of ["bin/pnpm", "expo"])
      chmodSync(join(this.stub, name), 0o755);
    this.write(this.root, {
      "package.json": '{"type":"module","version":"1.2.3"}',
      "client/model.js": "1",
      "ui/zh-CN.json": "{}",
      "app/src/App.tsx": "first",
      "app/public/index.html": "template",
      "app/public/fonts/a font.woff2": "font",
      ...Object.fromEntries(configuration.map((name) => ["app/" + name, name])),
    });
    for (const name of [
      "scripts/build-web.sh",
      "src/core/web-client.ts",
      "src/core/runtime.ts",
    ]) {
      mkdirSync(dirname(join(this.root, name)), { recursive: true });
      cpSync(name, join(this.root, name));
    }
    this.env = {
      HOME: this.dir,
      STUB: this.stub,
      PATH: [join(this.stub, "bin"), dirname(process.execPath)]
        .concat(process.env.PATH!)
        .join(delimiter),
    };
  }
  write(root: string, files: Record<string, string>) {
    for (const [name, text] of Object.entries(files)) {
      const path = join(root, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
  }
  source(text: string) {
    this.write(this.root, { "app/src/App.tsx": text });
  }
  /** Shell code that a stub runs: in pnpm, before or after an export. */
  hook(at: "install" | "export" | "exported", code?: string) {
    if (code) this.write(this.stub, { [at]: code });
    else rmSync(join(this.stub, at), { force: true });
  }
  /** Stop an export until go(), and record the process that waits. */
  hold() {
    rmSync(join(this.stub, "go"), { force: true });
    this.hook(
      "export",
      'echo $$ >> "$STUB/pids"\nwhile [[ ! -e $STUB/go ]]; do sleep 0.02; done\n',
    );
  }
  go() {
    this.write(this.stub, { go: "" });
    this.hook("export");
  }
  pids() {
    const file = join(this.stub, "pids");
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8").trim().split("\n").map(Number);
  }
  async held(count = 1) {
    await until(() => this.pids().length >= count);
    return this.pids()[count - 1];
  }
  /** How often each tool ran since the last call. */
  ran() {
    const file = join(this.stub, "log");
    const lines = readFileSync(file, "utf8").split("\n");
    writeFileSync(file, "");
    const count = (name: string) =>
      lines.filter((line) => line.startsWith(name + " ")).length;
    return { installs: count("install"), exports: count("export") };
  }
  run(command: string, args: string[], env = {}) {
    const child = spawn(command, args, {
      // The script and the helper must not look at the directory.
      cwd: this.dir,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...this.env, ...env },
    });
    this.children.push(child);
    const output = { stdout: "", stderr: "" };
    for (const name of ["stdout", "stderr"] as const)
      child[name].setEncoding("utf8").on("data", (d) => (output[name] += d));
    const done = once(child, "close").then(([status, signal]): Result => ({
      status,
      signal,
      ...output,
    }));
    return { child, output, done };
  }
  script(args: string[] = [], env = {}) {
    return this.run(join(this.root, "scripts/build-web.sh"), args, env);
  }
  /** Call the helper in its own process, as the command line does. */
  helper(env = {}) {
    const module = pathToFileURL(resolve("src/cli/web-build.ts")).href;
    const code = `
      const { buildWebClient, WebBuildError } = await import(${JSON.stringify(module)});
      try {
        console.log(JSON.stringify(await buildWebClient(process.argv[1])));
      } catch (error) {
        if (!(error instanceof WebBuildError)) throw error;
        console.log(JSON.stringify({ error: error.message }));
      }`;
    return this.run(
      process.execPath,
      ["--input-type=module", "-e", code, this.root],
      env,
    );
  }
  async build(env = {}) {
    const { status, stdout, stderr } = await this.helper(env).done;
    assert.equal(status, 0, stderr);
    // One value and nothing else, as a command with --json needs it.
    return JSON.parse(stdout) as "current" | "built" | { error: string };
  }
  async refused(env = {}) {
    const result = await this.build(env);
    assert(typeof result === "object", JSON.stringify(result));
    return result.error.split("\n");
  }
  /** Every entry of web/ with its content, or undefined without web/. */
  web(dir = join(this.root, "web")) {
    if (!existsSync(dir)) return;
    return Object.fromEntries(
      readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => !entry.isDirectory())
        .map((entry) => join(entry.parentPath, entry.name))
        .sort()
        .map((path) => [
          path.slice(dir.length + 1),
          lstatSync(path).isSymbolicLink()
            ? "link to " + readlinkSync(path)
            : readFileSync(path, "utf8"),
        ]),
    );
  }
  scripts() {
    return Object.entries(this.web() ?? {})
      .filter(([name]) => name.endsWith(".js"))
      .map(([, text]) => text);
  }
  /** Temporary directories of builds beside web/. */
  leftovers(dir = this.root) {
    return readdirSync(dir).filter(
      (name) => name.startsWith(".web") && name !== ".web.lock",
    );
  }
  unlocked() {
    const lock = join(this.root, ".web.lock");
    return spawnSync("flock", ["-n", lock, "true"]).status === 0;
  }
}
async function until(ready: () => boolean) {
  // The limit of a test alone would leave this loop and its process running.
  const deadline = Date.now() + 15000;
  while (!ready()) {
    assert(Date.now() < deadline, "Nothing happened: " + ready);
    await wait(10);
  }
}
function alive(pid: number) {
  try {
    // A container without an init process keeps the entry of an ended process.
    return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
  } catch {
    return false;
  }
}

test(
  "a build runs once for each change that reaches the client",
  limit,
  async (t) => {
    const c = new Checkout(t);
    const first = await c.helper().done;
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.stdout, '"built"\n');
    assert.match(first.stderr, /^Installing .+\nExporting .+\nBuilt .+\n$/);
    assert.match(
      readFileSync(join(c.stub, "log"), "utf8"),
      /^install (.+)\/app install --frozen-lockfile --ignore-scripts --prod=false\nexport \1\/app export --platform web --output-dir \1\/\.web\.\w{8}\/web\n$/,
    );
    assert.deepEqual(c.ran(), { installs: 1, exports: 1 });
    assert.equal(clientIssue(c.root), undefined);
    assert.deepEqual(c.scripts(), ["first"]);
    const web = c.web()!;
    assert.equal(web["fonts/a font.woff2"], "font");
    assert(!("metadata.json" in web));
    // An older version reads the first value and ignores the second.
    assert.deepEqual(JSON.parse(web["build.json"]), {
      inputs: inputDigest(c.root),
      outputs: outputDigest(join(c.root, "web")),
    });
    assert.deepEqual(c.leftovers(), []);

    // Without a reason to build, the helper starts nothing at all.
    const script = join(c.root, "scripts/build-web.sh");
    renameSync(script, script + ".away");
    assert.equal(await c.build(), "current");
    c.write(c.root, {
      "src/daemon.ts": "changed",
      "app/tests/web.mjs": "changed",
      "package.json": '{"type":"module","version":"1.2.3","scripts":{}}',
    });
    const cached = await c.helper().done;
    assert.deepEqual([cached.stdout, cached.stderr], ['"current"\n', ""]);
    renameSync(script + ".away", script);
    const quiet = await c.script(["--if-needed"]).done;
    assert.deepEqual(quiet, {
      status: 0,
      signal: null,
      stdout: "",
      stderr: "",
    });
    assert.deepEqual(c.ran(), { installs: 0, exports: 0 });

    const { inputs } = JSON.parse(web["build.json"]);
    const page = join(c.root, "web/index.html");
    const changes: Record<string, () => void> = {
      source: () => c.source("second"),
      lockfile: () => c.write(c.root, { "app/pnpm-lock.yaml": "changed" }),
      "missing directory": () => rmSync(dirname(page), { recursive: true }),
      "missing page": () => rmSync(page),
      "missing font": () =>
        rmSync(join(c.root, "web/fonts"), { recursive: true }),
      "damaged page": () =>
        writeFileSync(page, readFileSync(page, "utf8").replace("html", "htmk")),
      "added file": () => c.write(c.root, { "web/stray.js": "" }),
      "missing record": () =>
        writeFileSync(
          join(c.root, "web/build.json"),
          JSON.stringify({ inputs }),
        ),
    };
    for (const [name, change] of Object.entries(changes)) {
      change();
      assert.notEqual(clientIssue(c.root), undefined, name);
      assert.equal(await c.build(), "built", name);
      assert.equal(clientIssue(c.root), undefined, name);
      assert.deepEqual(c.ran(), { installs: 1, exports: 1 }, name);
      assert.deepEqual(c.scripts(), ["second"], name);
      assert.deepEqual(c.leftovers(), [], name);
    }

    // By hand, the command always builds.
    const manual = await c.script().done;
    assert.equal(manual.status, 0);
    assert.deepEqual(c.ran(), { installs: 1, exports: 1 });
  },
);

test("several starts at once build exactly once", limit, async (t) => {
  const c = new Checkout(t);
  c.hold();
  const first = c.helper();
  await c.held();
  const others = [c.helper(), c.helper(), c.helper()];
  const script = c.script(["--if-needed"]);
  await until(() =>
    [...others, script].every(({ output }) =>
      (output.stderr + output.stdout).includes("Waiting for another build"),
    ),
  );
  assert(!c.unlocked());
  c.go();
  assert.equal((await first.done).stdout, '"built"\n');
  for (const { done } of others)
    assert.equal((await done).stdout, '"current"\n');
  assert.equal((await script.done).status, 0);
  assert.deepEqual(c.ran(), { installs: 1, exports: 1 });
  assert(c.unlocked());
  assert.deepEqual(c.leftovers(), []);
});

test(
  "a killed build frees the lock and the next one cleans up",
  limit,
  async (t) => {
    const c = new Checkout(t);
    await c.build();
    const before = c.web();
    c.source("second");
    c.hold();
    const { child, done } = c.script();
    const tool = await c.held();
    child.kill("SIGKILL");
    assert.equal((await done).signal, "SIGKILL");
    assert.deepEqual(c.web(), before);
    assert.equal(c.leftovers().length, 1);
    if (spawnSync("setpriv", ["--pdeathsig", "KILL", "true"]).status === 0)
      await until(() => !alive(tool));
    else t.diagnostic("setpriv cannot end the tools of a killed script");
    // Only the kernel has to notice. Nobody judges the age of a file.
    assert(c.unlocked());
    assert(existsSync(join(c.root, ".web.lock")));

    // A name that no build uses stays.
    c.write(c.root, { ".web.notes/mine": "kept" });
    c.go();
    c.ran();
    assert.equal(await c.build(), "built");
    assert.deepEqual(c.ran(), { installs: 1, exports: 1 });
    assert.deepEqual(c.scripts(), ["second"]);
    assert.deepEqual(c.leftovers(), [".web.notes"]);
  },
);

test(
  "a process that a tool leaves behind keeps neither the lock nor the caller",
  limit,
  async (t) => {
    const c = new Checkout(t);
    c.hook("exported", 'sleep 60 &\necho $! >> "$STUB/pids"\n');
    assert.equal(
      await Promise.race([c.build(), wait(15000, "still waiting")]),
      "built",
    );
    assert(alive(c.pids()[0]));
    assert(c.unlocked());
  },
);

test(
  "a signal stops the tools and keeps the earlier client",
  limit,
  async (t) => {
    const c = new Checkout(t);
    await c.build();
    const before = c.web();
    c.source("second");
    let count = 0;
    // Only the script gets it, for example from kill.
    for (const [signal, status] of [
      ["SIGHUP", 129],
      ["SIGINT", 130],
      ["SIGTERM", 143],
    ] as const) {
      c.hold();
      const { child, done } = c.script();
      const tool = await c.held(++count);
      child.kill(signal);
      assert.equal((await done).status, status);
      assert(!alive(tool), signal);
      assert.deepEqual(c.web(), before);
      assert.deepEqual(c.leftovers(), []);
      assert(c.unlocked());
    }
    // The command line gets it and passes it on to every process of the build.
    for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"] as const) {
      c.hold();
      const { child, done } = c.helper();
      const tool = await c.held(++count);
      child.kill(signal);
      const result = await done;
      assert.equal(result.signal, signal);
      assert.equal(result.stdout, "", "The caller must not go on");
      assert(!alive(tool), signal);
      assert.deepEqual(c.web(), before);
      assert.deepEqual(c.leftovers(), []);
      assert(c.unlocked());
    }
    // A waiting build can be stopped as well, and the other one goes on.
    c.hold();
    const first = c.script();
    await c.held(++count);
    const second = c.script(["--if-needed"]);
    await until(() => second.output.stdout.includes("Waiting"));
    second.child.kill("SIGTERM");
    assert.equal((await second.done).status, 143);
    c.go();
    assert.equal((await first.done).status, 0);
    assert.deepEqual(c.scripts(), ["second"]);
  },
);

test(
  "an interruption between the two renames restores the earlier client",
  limit,
  async (t) => {
    const c = new Checkout(t);
    await c.build();
    const before = c.web();
    // Act right after the earlier client was moved away.
    const stub = join(c.stub, "bin/mv");
    writeFileSync(
      stub,
      `#!/usr/bin/env bash
if [[ -e $STUB/refuse ]]; then rm "$STUB/refuse"; exit 1; fi
${mv} "$@" || exit
if [[ \${!#} == */previous && -e $STUB/moved ]]; then
  code=$(< "$STUB/moved")
  rm "$STUB/moved"
  eval "$code"
fi
`,
    );
    chmodSync(stub, 0o755);
    const interrupt = (code: string) => c.write(c.stub, { moved: code });
    c.source("second");
    interrupt("kill -KILL $PPID");
    const killed = await c.script().done;
    assert.equal(killed.signal, "SIGKILL");
    assert.equal(c.web(), undefined);
    assert.equal(c.leftovers().length, 1);
    // The restored client is what these sources need. Nothing is built.
    c.source("first");
    c.ran();
    assert.equal(await c.build(), "current");
    assert.deepEqual(c.ran(), { installs: 0, exports: 0 });
    assert.deepEqual(c.web(), before);
    assert.deepEqual(c.leftovers(), []);

    c.source("second");
    interrupt("kill -TERM $PPID");
    assert.equal((await c.script().done).status, 143);
    assert.deepEqual(c.web(), before);
    assert.deepEqual(c.leftovers(), []);

    // The second rename fails.
    interrupt('touch "$STUB/refuse"');
    const failed = await c.script().done;
    assert.equal(failed.status, 1);
    assert(!existsSync(join(c.stub, "refuse")));
    assert.deepEqual(c.web(), before);
    assert.deepEqual(c.leftovers(), []);
    assert.equal(await c.build(), "built");
    assert.deepEqual(c.scripts(), ["second"]);
  },
);

test(
  "a change during a build is never recorded as current",
  limit,
  async (t) => {
    const c = new Checkout(t);
    await c.build();
    const before = c.web();
    c.ran();
    c.source("second");
    const once = 'echo -n third > src/App.tsx\nrm "$STUB/export"\n';
    c.hook("export", once);
    const { status, stdout, stderr } = await c.script().done;
    assert.equal(status, 75);
    assert.match(stderr, /The sources .+ changed during the build\n$/);
    assert.doesNotMatch(stdout, /Built/);
    assert.deepEqual(c.web(), before);
    assert.deepEqual(c.leftovers(), []);

    c.source("second");
    c.ran();
    c.hook("export", once);
    assert.equal(await c.build(), "built");
    assert.deepEqual(c.ran(), { installs: 2, exports: 2 });
    assert.deepEqual(c.scripts(), ["third"]);
    assert.equal(clientIssue(c.root), undefined);

    // The change can also be why a tool fails.
    c.source("fourth");
    c.hook(
      "install",
      'echo -n fifth > src/App.tsx\nrm "$STUB/install"\nexit 1\n',
    );
    assert.equal(await c.build(), "built");
    assert.deepEqual(c.ran(), { installs: 2, exports: 1 });
    assert.deepEqual(c.scripts(), ["fifth"]);

    const kept = c.web();
    c.source("sixth");
    c.hook("export", "echo -n . >> src/App.tsx\n");
    const [reason, ...rest] = await c.refused();
    assert.match(reason, /sources .+ changed during each of 3 builds/);
    assert.deepEqual(rest, []);
    assert.deepEqual(c.ran(), { installs: 3, exports: 3 });
    assert.deepEqual(c.web(), kept);
  },
);

test("an incomplete export never replaces a client", limit, async (t) => {
  const c = new Checkout(t);
  await c.build();
  const before = c.web();
  c.source("second");
  const script = '"$js/index-$hash.js"';
  for (const [damage, missing] of [
    ['rm "$out/index.html"', "index.html"],
    [`rm ${script}`, /_expo\/static\/js\/web\/index-\w{32}\.js/],
    [`: > ${script}`, /_expo\/static\/js\/web\/index-\w{32}\.js/],
    ['echo "<html >" > "$out/index.html"', "a script"],
    ['rm -r "$out/fonts"', "fonts/a font.woff2"],
    ['echo -n fon > "$out/fonts/a font.woff2"', "fonts/a font.woff2"],
    ['rm -r "$out"', "index.html"],
  ] as const) {
    c.hook("exported", damage);
    const [reason] = await c.refused();
    const [sentence, name] = reason.split(": ");
    assert.equal(sentence, "The export of the browser client is incomplete");
    if (typeof missing === "string") assert.equal(name, missing);
    else assert.match(name, missing);
    assert.deepEqual(c.web(), before);
    assert.deepEqual(c.leftovers(), []);
  }
  assert.equal(clientIssue(c.root), "outdated");
});

test(
  "a failure names its reason and shows the end of the output",
  limit,
  async (t) => {
    const c = new Checkout(t);
    await c.build();
    const before = c.web();
    c.source("second");
    c.hook("install", "echo -e '\\e[31mNo network\\e[0m'\nexit 1");
    assert.deepEqual(await c.refused(), [
      "Cannot install the dependencies of the browser client",
      "No network",
    ]);
    c.hook("install");
    c.hook(
      "export",
      "seq 1 500\necho 'Unable to resolve a module' >&2\nexit 1",
    );
    const lines = await c.refused();
    assert.equal(lines[0], "Cannot export the browser client");
    assert.equal(lines.at(-1), "Unable to resolve a module");
    assert.equal(lines.at(-2), "500");
    assert(lines.length <= 21, String(lines.length));
    c.hook("export", "kill -KILL $PPID");
    assert.match((await c.refused())[0], /was stopped by SIGKILL$/);
    c.hook("export");
    assert.deepEqual(c.web(), before);

    // Only what the script calls, so that no other pnpm can be found.
    const bin = join(c.dir, "tools");
    mkdirSync(bin);
    const tools = "bash cat dirname flock ls mkdir mktemp mv node rm setpriv";
    for (const name of tools.split(" "))
      if (
        name !== "setpriv" ||
        spawnSync("setpriv", ["--version"]).status === 0
      )
        symlinkSync(program(name), join(bin, name));
    const env = program("env");
    const bare = async () => {
      // Its first line would search the usual directories for env.
      const script = join(c.root, "scripts/build-web.sh");
      const { status, stderr } = await c.run(env, ["bash", script], {
        PATH: bin,
      }).done;
      assert.equal(status, 1);
      return stderr;
    };
    assert.match(await bare(), /^pnpm is not installed\. .+\n$/);
    rmSync(join(bin, "flock"));
    assert.match(await bare(), /^flock is not installed\. .+\n$/);
    // Without a reason to build, no tool is missing.
    c.source("first");
    assert.equal(await c.build({ PATH: bin }), "current");
    assert.deepEqual(c.web(), before);
    rmSync(join(c.root, "scripts/build-web.sh"));
    c.source("second");
    assert.deepEqual(await c.refused(), [
      "Cannot run scripts/build-web.sh: ENOENT",
    ]);
  },
);

test("files that no build created stay", limit, async (t) => {
  const c = new Checkout(t);
  const web = join(c.root, "web");
  const target = join(c.dir, "elsewhere");
  const problem = web + " holds files that no build created. Move them first.";
  for (const create of [
    // An older version keeps the sources of its client there.
    () => c.write(web, { "index.html": "<html>", "app.js": "source" }),
    () => writeFileSync(web, "a file"),
    () => symlinkSync(target, web),
  ]) {
    create();
    const before = lstatSync(web).isDirectory() ? c.web() : undefined;
    assert.deepEqual(await c.refused(), [problem]);
    assert.deepEqual(c.ran(), { installs: 0, exports: 0 });
    if (before) assert.deepEqual(c.web(), before);
    else assert(!lstatSync(web).isDirectory());
    rmSync(web, { recursive: true });
  }
  // They can also appear while a build runs.
  c.hook("exported", "mkdir ../web\necho -n source > ../web/app.js\n");
  assert.deepEqual((await c.refused())[0], problem);
  assert.deepEqual(c.web(), { "app.js": "source" });
  assert.deepEqual(c.leftovers(), []);
  c.hook("exported");
  rmSync(web, { recursive: true });
  mkdirSync(web);
  assert.equal(await c.build(), "built");
});

test(
  "switches and local settings do not reach the export",
  limit,
  async (t) => {
    const c = new Checkout(t);
    c.write(c.root, { "app/.env": "EXPO_PUBLIC_LOCAL=1" });
    const kept = {
      HTTPS_PROXY: "http://127.0.0.1:9",
      npm_config_registry: "http://127.0.0.1:9/",
    };
    assert.equal(
      await c.build({
        ...kept,
        BABEL_ENV: "development",
        BROWSERSLIST: "ie 11",
        BROWSERSLIST_ENV: "development",
        CDPATH: "/",
        CI: "0",
        EXPO_BASE_URL: "/elsewhere",
        EXPO_NO_DOTENV: "0",
        EXPO_PUBLIC_AEOLUS_GALLERY: "1",
        EXPO_PUBLIC_FOLDER: "other",
        METRO_SWITCH: "1",
        NODE_ENV: "production",
        __EXPO_EAGER_BUNDLE_OPTIONS: "{}",
      }),
      "built",
    );
    const environment = readFileSync(join(c.stub, "environment"), "utf8")
      .split("\n")
      .filter((line) =>
        /^(BABEL|BROWSERSLIST|CI|EXPO|METRO|NODE_ENV|__EXPO|HTTPS|npm_)/.test(
          line,
        ),
      );
    assert.deepEqual(environment.sort(), [
      "CI=1",
      "EXPO_NO_DOTENV=1",
      "EXPO_NO_TELEMETRY=1",
      "EXPO_OFFLINE=1",
      "HTTPS_PROXY=" + kept.HTTPS_PROXY,
      "npm_config_registry=" + kept.npm_config_registry,
    ]);
  },
);

test("a release builds into its own directory", limit, async (t) => {
  const c = new Checkout(t);
  const dir = join(c.dir, "a release");
  // It can belong to a build of another checkout, which has another lock.
  c.write(dir, { ".web.AbCdEf12/web/index.html": "running" });
  c.write(c.root, { "app/scripts/packages.mjs": "console.log('[]')" });
  c.hook(
    "exported",
    'if [[ $* == *--source-maps* ]]; then echo "{}" > "$js/a.map"; fi',
  );
  const out = join(dir, "web");
  const packages = join(dir, "packages.json");
  const { status, stderr } = await c.script([out, packages]).done;
  assert.equal(status, 0, stderr);
  assert.deepEqual(c.ran(), { installs: 1, exports: 2 });
  assert.equal(readFileSync(packages, "utf8"), "[]\n");
  assert.deepEqual(readdirSync(dir).sort(), [
    ".web.AbCdEf12",
    "packages.json",
    "web",
  ]);
  assert.equal(c.web(), undefined);
  // The same inputs give the same files, wherever and however they are built.
  assert.equal(await c.build(), "built");
  assert.deepEqual(c.web(out), c.web());

  for (const args of [
    ["--if-needed", out],
    ["--other"],
    ["relative"],
    [out, "relative"],
    [out, packages, "extra"],
  ]) {
    const refused = await c.script(args).done;
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /^usage: /);
  }
});
