// List the packages inside a bundle with their license texts, as JSON. The
// bundler's source maps name the modules that ship. node_modules holds many
// more. Works for the browser's and a phone's bundle.
// Usage: node packages.mjs SOURCE_MAP...
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const app = join(import.meta.dirname, "..");

function texts(dir) {
  return readdirSync(dir)
    .filter((name) => /^(licen[cs]e|copying|notice|copyright)/i.test(name))
    .sort()
    .map((name) => join(dir, name));
}

const packages = new Map();
for (const file of process.argv.slice(2)) {
  const map = JSON.parse(readFileSync(file, "utf8"));
  for (const part of map.sections?.map((section) => section.map) ?? [map])
    for (const source of part.sources) {
      const match = /^.*\bnode_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/.exec(source);
      if (!match) continue;
      // Expo names a module from the project, Metro from the root directory.
      const dir = [join(app, match[0]), match[0]].find((path) =>
        existsSync(join(path, "package.json")),
      );
      if (!dir) throw Error(`Unknown package of ${source}`);
      const { name, version, license } = JSON.parse(
        readFileSync(join(dir, "package.json"), "utf8"),
      );
      const id = name + "@" + version;
      if (packages.has(id)) continue;
      let files = texts(dir);
      // These come from React Native's repository and leave its text out.
      if (!files.length && name.startsWith("@react-native/"))
        files = texts(join(app, "node_modules/react-native"));
      if (!license || !files.length) throw Error(`No license text in ${id}`);
      packages.set(id, { name, version, license, files });
    }
}
if (!packages.size) throw Error("The source maps name no package");
console.log(
  JSON.stringify(
    [...packages.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([, p]) => p),
    null,
    2,
  ),
);
