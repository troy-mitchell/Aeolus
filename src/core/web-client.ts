import { createHash, type Hash } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { packaged, sourceRoot } from "./runtime.ts";

// The files directly in app/ that the export depends on.
export const configuration = [
  "app.config.js",
  "index.ts",
  "metro.config.js",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.json",
  "version.js",
];

function filesBelow(root: string, dir = ".") {
  return readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)));
}
type File = readonly [path: string, body: Uint8Array];
function addFiles(hash: Hash, files: Iterable<File>) {
  const sorted = [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  // The length keeps two files from passing for one.
  for (const [path, body] of sorted)
    hash.update(JSON.stringify([path, body.length])).update(body);
  return hash.digest("hex");
}
const read = (root: string, paths: string[]) =>
  paths.map((path): File => [path, readFileSync(join(root, path))]);

/**
 * Identify the sources of the browser client. scripts/build-web.sh records
 * the result in web/build.json. It depends on names, contents and the
 * version only, not on the checkout's path, times or directory order.
 */
export function inputDigest(root: string) {
  const directly = (dir: string, extension: string) =>
    readdirSync(join(root, dir))
      .filter((name) => name.endsWith(extension))
      .map((name) => dir + "/" + name);
  const paths = [
    ...configuration.map((name) => "app/" + name),
    ...filesBelow(root, "app/src"),
    ...filesBelow(root, "app/public"),
    ...directly("client", ".js"),
    ...directly("ui", ".json"),
  ];
  const { version } = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  );
  return addFiles(
    createHash("sha256").update(JSON.stringify(version)),
    read(root, paths),
  );
}

/**
 * Identify the files of a build by their paths below web/, such as
 * "index.html", and their exact bytes. The build's own record is not one of
 * them. Equal to `outputs` in web/build.json for an undamaged build.
 */
export function filesDigest(files: Iterable<File>) {
  return addFiles(
    createHash("sha256"),
    [...files].filter(([path]) => path !== "build.json"),
  );
}
export function outputDigest(web: string) {
  return filesDigest(read(web, filesBelow(web)));
}

/**
 * Name what an export lacks. It needs a page, the files that the page loads
 * and an exact copy of everything else in app/public.
 */
function missingOutput(root: string, web: string) {
  if (!existsSync(join(web, "index.html"))) return "index.html";
  const page = readFileSync(join(web, "index.html"), "utf8");
  const loaded = [...page.matchAll(/\b(?:src|href)="\/([^"]+)"/g)].map(
    (match) => decodeURI(match[1]),
  );
  if (!loaded.some((path) => path.endsWith(".js"))) return "a script";
  const present = new Set(filesBelow(web));
  const source = join(root, "app/public");
  const copied = filesBelow(source).filter((path) => path !== "index.html");
  return (
    loaded.find(
      (path) => !present.has(path) || !statSync(join(web, path)).size,
    ) ??
    copied.find(
      (path) =>
        !present.has(path) ||
        !readFileSync(join(web, path)).equals(readFileSync(join(source, path))),
    )
  );
}

/**
 * Finish an export for scripts/build-web.sh, which read `inputs` before it. The
 * record makes it a build. Without one, the result says why it cannot be used.
 * Older versions read only the first digest.
 */
export function recordBuild(root: string, web: string, inputs: string) {
  let now: string | undefined;
  try {
    now = inputDigest(root);
  } catch {
    // A file disappeared.
  }
  if (now !== inputs) return "changed";
  const missing = missingOutput(root, web);
  if (missing) return "incomplete: " + missing;
  const outputs = outputDigest(web);
  writeFileSync(
    join(web, "build.json"),
    JSON.stringify({ inputs, outputs }) + "\n",
  );
}

/**
 * Compare the browser client of a checkout with its sources and with the files
 * that the build wrote. A build from before the second digest counts as
 * outdated. The daemon never builds. The command line does it before a start,
 * see src/cli/web-build.ts.
 */
export function clientIssue(
  root = sourceRoot,
): "missing" | "outdated" | "damaged" | undefined {
  if (packaged) return;
  const web = join(root, "web");
  if (!existsSync(join(web, "index.html"))) return "missing";
  try {
    const { inputs, outputs } = JSON.parse(
      readFileSync(join(web, "build.json"), "utf8"),
    );
    if (inputs !== inputDigest(root) || typeof outputs !== "string")
      return "outdated";
    return outputs === outputDigest(web) ? undefined : "damaged";
  } catch {
    // An unreadable record, source or output cannot confirm the build.
    return "outdated";
  }
}
