import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// Synthetic releases around the real installer and the real command line
// client. Only the runtime, the terminal and Pi are stand-ins.
const checkout = fileURLToPath(new URL("..", import.meta.url));
export const installer = join(checkout, "install.sh");
// Installing ends with a program of this machine, so describe its packages.
const target = process.arch === "arm64" ? "linux-arm64" : "linux-x86_64";
export const core = `aeolus-${target}.tar.gz`;
export const addon = `aeolus-pi-${target}.tar.gz`;
export const sums = "SHA256SUMS";
const releases = "https://github.com/troy-mitchell/Aeolus/releases/";
export const downloads = releases + "download/";
export const latest = releases + "latest/download/";
// The last release that described itself in release.txt. It asks under the
// former name of the GitHub account, which GitHub redirects.
export const legacy = "v0.1.6";
export const former = "https://github.com/TroyMitchell911/Aeolus/releases/";
export const tagged =
  spawnSync("git", ["cat-file", "-e", legacy + "^{commit}"], { cwd: checkout })
    .status === 0;

export const sha256 = (file: string) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

// Emit the client as a release does, from this checkout or from a tag.
export async function compile(dir: string, tag?: string) {
  let source = checkout;
  if (tag) {
    source = join(dir, "source");
    mkdirSync(source, { recursive: true });
    execFileSync("sh", [
      "-c",
      'git -C "$1" archive "$2" src scripts tsconfig.json package.json | tar -x -C "$3"',
      "sh",
      checkout,
      tag,
      source,
    ]);
    symlinkSync(join(checkout, "node_modules"), join(source, "node_modules"));
  }
  const app = join(dir, "app");
  await promisify(execFile)(process.execPath, [
    join(checkout, "node_modules/typescript/bin/tsc"),
    ...["-p", join(source, "scripts/distribution"), "--outDir", app],
  ]).catch((error) => {
    throw Error(error.stdout + error.stderr);
  });
  // The packages that the installation commands load, without their sources.
  for (const name of ["smol-toml", "yaml", "zod"])
    cpSync(
      join(checkout, "node_modules", name),
      join(dir, "node_modules", name),
      {
        recursive: true,
        dereference: true,
        filter: (file) => !/\.(c?ts|map)$|\/zod\/src$/.test(file),
      },
    );
  return {
    dir,
    // Whether the release describes itself in release.txt.
    old: Boolean(tag),
    installer: tag
      ? readFileSync(join(source, "scripts/distribution/install.sh"), "utf8")
      : readFileSync(installer, "utf8"),
  };
}
export type Client = Awaited<ReturnType<typeof compile>>;

export type Build = {
  version: string;
  commit?: string;
  schema?: number;
  // Anything that makes two builds of one version differ.
  note?: string;
  broken?: boolean;
};

const flags =
  "--session --session-id --session-dir --agent-dir --model --thinking --extension --no-tools --print --offline --no-approve --no-skills --no-context-files --no-prompt-templates --no-extensions --no-mcp --no-session --append-system-prompt";

export function environment(t: TestContext) {
  const tmp = mkdtempSync(join(tmpdir(), "ae release-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const home = join(tmp, "home");
  const mirror = join(tmp, "mirror");
  const tools = join(tmp, "tools");
  const prefix = join(home, ".local");
  const root = join(prefix, "lib/aeolus");
  for (const dir of [home, mirror, tools]) mkdirSync(dir);
  const tool = (name: string, body: string) =>
    writeFileSync(join(tools, name), "#!/bin/sh\n" + body, { mode: 0o755 });
  // Serve the mirror in place of GitHub and accept only HTTPS requests.
  // "cut" ends a download halfway and "hold" keeps it waiting.
  tool(
    "curl",
    `url= out= secure=
while [ $# -gt 0 ]; do
  case $1 in
    -o) out=$2; shift ;;
    --proto|--proto-redir) [ "$2" = =https ] || exit 2; secure=$secure+; shift ;;
    --connect-timeout|--max-time) shift ;;
    -*) ;;
    *) url=$1 ;;
  esac
  shift
done
[ "$secure" = ++ ] || exit 2
echo "$url" >> "$MIRROR/requests"
case $url in ${former}*) url=${releases}\${url#${former}} ;; esac
case $url in
  ${latest}*) file=v$(cat "$MIRROR/latest")/\${url##*/} ;;
  ${downloads}*) file=\${url#${downloads}} ;;
  *) exit 3 ;;
esac
[ -f "$MIRROR/$file" ] || exit 22
if [ -e "$MIRROR/cut" ] && grep -Fqx "\${url##*/}" "$MIRROR/cut"; then
  head -c 40 "$MIRROR/$file" > "$out"
  exit 18
fi
while [ -e "$MIRROR/hold" ] && grep -Fqx "\${url##*/}" "$MIRROR/hold"; do
  : > "$MIRROR/held"
  sleep 0.05
done
exec cp "$MIRROR/$file" "$out"
`,
  );
  const env = {
    HOME: home,
    MIRROR: mirror,
    PATH: tools + ":/usr/bin:/bin",
    TMPDIR: tmp,
  };

  function pack(archive: string, files: Record<string, string>, from?: string) {
    const dir = mkdtempSync(join(tmp, "package-"));
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), content, { mode: 0o755 });
    }
    if (from)
      for (const name of ["app", "node_modules"])
        cpSync(join(from, name), join(dir, name), { recursive: true });
    const names = readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(dir, join(entry.parentPath, entry.name)));
    execFileSync("tar", ["-I", "gzip -1", "-cf", archive, "-T", "-"], {
      cwd: dir,
      input: names.join("\n") + "\n",
    });
    rmSync(dir, { recursive: true });
  }

  // Write the files of one release. The format is the one its client reads.
  function release(client: Client, build: Build, out?: string) {
    const { version, note = "", broken } = build;
    const commit = build.commit ?? "a".repeat(40);
    const dir = out ?? join(mirror, "v" + version);
    const pi = "1.9.1";
    mkdirSync(dir, { recursive: true });
    const info = { version, commit, pi, target };
    const common = {
      "runtime/node": `#!/bin/sh\nexec '${process.execPath}' "$@"\n`,
      "package.json": JSON.stringify({ version, type: "module" }),
      LICENSE: note,
    };
    pack(
      join(dir, core),
      {
        ...common,
        "bin/aeolus": broken
          ? "#!/bin/sh\nexit 1\n"
          : `#!/bin/sh
root=$(dirname "$(dirname "$(readlink -f "$0")")")
exec "$root/runtime/node" "$root/app/cli/main.js" "$@"
`,
        "build-info.json": JSON.stringify({
          ...info,
          component: "aeolus",
          schema: build.schema ?? 12,
        }),
        "runtime/aeolus-tui": "",
        "runtime/install.sh": client.installer,
        "web/index.html": '<script src="/_expo/index-0.js" defer></script>',
        "web/_expo/index-0.js": "",
        "ui/zh-CN.json": "{}",
      },
      client.dir,
    );
    pack(join(dir, addon), {
      ...common,
      "bin/pi": `#!/bin/sh
case $1 in --version) echo ${pi} ;; --help) echo "${flags}" ;; esac
`,
      "build-info.json": JSON.stringify({
        ...info,
        component: "pi",
        schema: 12,
      }),
    });
    const line = (name: string) => sha256(join(dir, name)) + "  " + name + "\n";
    const descriptor =
      [version, commit, sha256(join(dir, core)), sha256(join(dir, addon))]
        .concat(pi, "2000", "20")
        .join(" ") + "\n";
    if (client.old) {
      writeFileSync(join(dir, "release.txt"), descriptor);
      writeFileSync(
        join(dir, "install.sh"),
        client.installer.replace("@AEOLUS_RELEASE@", descriptor.trim()),
      );
      writeFileSync(
        join(dir, sums),
        [core, addon, "release.txt", "install.sh"].map(line).join(""),
      );
    } else {
      writeFileSync(join(dir, "aeolus-android.apk"), "apk " + version);
      writeFileSync(
        join(dir, sums),
        `# aeolus-release 1
# version ${version}
# commit ${commit}
# pi ${pi}
# size ${core} 2000
# size ${addon} 20
${[core, addon, "aeolus-android.apk"].map(line).join("")}`,
      );
    }
    return { dir, descriptor };
  }

  const publish = (version: string) =>
    writeFileSync(join(mirror, "latest"), version);
  // Take the requests since the last call.
  function requests() {
    const file = join(mirror, "requests");
    if (!existsSync(file)) return [];
    const urls = readFileSync(file, "utf8").trim().split("\n");
    rmSync(file);
    return urls;
  }
  function run(command: string, args: string[], input?: string) {
    const { status, stdout, stderr } = spawnSync(command, args, {
      cwd: tmp,
      env,
      encoding: "utf8",
      input,
    });
    return { status, stdout, stderr, output: stdout + stderr };
  }
  const install = (...args: string[]) => run("sh", [installer, ...args]);
  const begin = (...args: string[]) =>
    spawn("sh", [installer, ...args], { cwd: tmp, env, stdio: "ignore" });
  const cli = (...args: string[]) => run(join(prefix, "bin/aeolus"), args);
  // Everything a failed attempt must leave as it was.
  function snapshot() {
    return spawnSync(
      "find",
      [root, join(prefix, "bin"), "-printf", "%p %y %l %s\n"],
      { encoding: "utf8" },
    )
      .stdout.split("\n")
      .sort()
      .join("\n");
  }
  return {
    ...{ tmp, home, mirror, prefix, root, env, tool, release, publish },
    ...{ requests, run, install, begin, cli, snapshot },
    current: join(root, "current"),
    previous: join(root, "previous"),
    mode: (file: string) => statSync(file).mode & 0o777,
  };
}
