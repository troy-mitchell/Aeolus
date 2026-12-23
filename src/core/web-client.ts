import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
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

/**
 * Identify the sources of the browser client. scripts/build-web.sh records
 * the result in web/build.json. It depends on names, contents and the
 * version only, not on the checkout's path, times or directory order.
 */
export function inputDigest(root: string) {
  const below = (dir: string) =>
    readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(root, join(entry.parentPath, entry.name)));
  const directly = (dir: string, extension: string) =>
    readdirSync(join(root, dir))
      .filter((name) => name.endsWith(extension))
      .map((name) => dir + "/" + name);
  const paths = [
    ...configuration.map((name) => "app/" + name),
    ...below("app/src"),
    ...below("app/public"),
    ...directly("client", ".js"),
    ...directly("ui", ".json"),
  ].sort();
  const { version } = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  );
  const hash = createHash("sha256").update(JSON.stringify(version));
  // The length keeps two files from passing for one.
  for (const path of paths) {
    const body = readFileSync(join(root, path));
    hash.update(JSON.stringify([path, body.length])).update(body);
  }
  return hash.digest("hex");
}

/** A checkout builds its browser client by hand, so it can lack or outlive it. */
export function clientIssue(
  root = sourceRoot,
): "missing" | "outdated" | undefined {
  if (packaged) return;
  const web = join(root, "web");
  if (!existsSync(join(web, "index.html"))) return "missing";
  try {
    const { inputs } = JSON.parse(
      readFileSync(join(web, "build.json"), "utf8"),
    );
    if (inputs === inputDigest(root)) return;
  } catch {
    // An unreadable record or source cannot confirm the build.
  }
  return "outdated";
}
