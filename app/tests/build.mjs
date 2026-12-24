// Build the browser client like a release and check what the daemon would
// serve. Needs pnpm and the daemon's dependencies.
// Usage from the checkout root: node app/tests/build.mjs EMPTY_DIRECTORY
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inputDigest, outputDigest } from "../../src/core/web-client.ts";
import { webFiles } from "../../src/server/web-files.ts";

const dir = process.argv[2] && resolve(process.argv[2]);
assert(dir, "usage: build.mjs EMPTY_DIRECTORY");
const script = resolve("scripts/build-web.sh");
const out = join(dir, "web");
const packages = join(dir, "packages.json");

mkdirSync(join(dir, "other"), { recursive: true });
writeFileSync(join(dir, "other/notes"), "kept");
for (const [args, problem] of [
  [["relative"], /usage/],
  [[out, "relative"], /usage/],
  [[out, packages, "extra"], /usage/],
  [["--if-needed", out], /usage/],
  [[join(dir, "other")], /no build created/],
]) {
  const { status, stderr } = spawnSync(script, args, { encoding: "utf8" });
  assert.equal(status, 1);
  assert.match(stderr, problem);
}
assert.equal(readFileSync(join(dir, "other/notes"), "utf8"), "kept");
console.log("ok only an earlier build is replaced");

// A leftover of the build before, and switches meant for a test export.
mkdirSync(out, { recursive: true });
for (const name of ["build.json", "stale.js"])
  writeFileSync(join(out, name), "");
execFileSync(script, [out, packages], {
  stdio: "inherit",
  env: {
    ...process.env,
    EXPO_PUBLIC_AEOLUS_GALLERY: "1",
    EXPO_PUBLIC_AEOLUS_ADDRESS: "1",
    EXPO_NO_DOTENV: "0",
    EXPO_BASE_URL: "/elsewhere",
    NODE_ENV: "development",
    BABEL_ENV: "development",
    BROWSERSLIST: "ie 11",
  },
});
assert.deepEqual(
  readdirSync(dir).filter((name) => name.startsWith(".")),
  [],
);
const names = readdirSync(out, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name).slice(out.length));
const scripts = names.filter((name) => name.endsWith(".js"));
const assets = readdirSync("app/public").map((name) => "/" + name);
assert(assets.includes("/mark.svg") && assets.includes("/geist.woff2"));
assert(assets.includes("/mark-waiting.svg"));
assert(assets.includes("/geist-license.txt"));
assert(assets.includes("/instrument-license.txt"));
assert(assets.includes("/instrument.woff2"));
assert.equal(
  readFileSync(out + "/instrument.woff2").toString("ascii", 0, 4),
  "wOF2",
);
assert.deepEqual(names.sort(), [...assets, ...scripts, "/build.json"].sort());
for (const name of assets)
  if (name !== "/index.html")
    assert.deepEqual(
      readFileSync(out + name),
      readFileSync("app/public" + name),
      name,
    );
console.log("ok the output has the page, its assets and one record");

// The page loads exactly the files that exist, under the listener's names.
const page = readFileSync(join(out, "index.html"), "utf8");
copyFileSync("LICENSE", join(dir, "LICENSE"));
const { files } = webFiles(dir);
const loaded = [...page.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
assert.deepEqual(
  loaded.filter((name) => name.endsWith(".js")).sort(),
  scripts.sort(),
);
for (const name of loaded) assert(files.has(name), name);
for (const name of scripts) {
  assert.equal(files.get(name).immutable, true, name);
  const hash = createHash("md5")
    .update(readFileSync(out + name))
    .digest("hex");
  assert(name.includes(hash), "The name must change with the content");
}
assert.doesNotMatch(page, /<style|style=|<script(?![^>]* src=)/);
console.log("ok the page loads each script from this origin");

for (const name of names) {
  const text = readFileSync(out + name, "latin1");
  for (const path of [resolve("."), dir, homedir(), tmpdir() + "/"])
    assert(!text.includes(path), name + " names " + path);
  assert(!text.includes("sourceMappingURL"), name);
}
const code = scripts.map((name) => readFileSync(out + name, "utf8")).join("");
assert(code.includes("Read web.token") || code.includes("Access token"));
assert(!code.includes("Build report"), "A normal build has no gallery");
assert.deepEqual(JSON.parse(readFileSync(out + "/build.json", "utf8")), {
  inputs: inputDigest(resolve(".")),
  outputs: outputDigest(out),
});
console.log("ok no path, source map or development screen is in the output");

const bundled = JSON.parse(readFileSync(packages, "utf8"));
const known = bundled.map((p) => p.name);
for (const name of ["react", "react-dom", "react-native-web", "marked"])
  assert(known.includes(name), name);
// Installed for the build or for phones only.
for (const name of ["typescript", "metro", "react-native", "expo-sqlite"]) {
  assert(existsSync("app/node_modules/" + name), name);
  assert(!known.includes(name), name);
}
for (const { name, version, license, files } of bundled) {
  assert(version && license && files.length, name);
  assert(
    files.every((file) => readFileSync(file).length > 100),
    name,
  );
}
console.log(`ok ${bundled.length} bundled packages have a license text`);
