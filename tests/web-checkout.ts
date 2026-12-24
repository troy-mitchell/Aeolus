import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { configuration } from "../src/core/web-client.ts";

// Takes the place of the bundler. It writes what a real build leaves behind:
// a page, a script named after its content and a record of the sources.
const bundler = String.raw`
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as client from "./src/core/web-client.ts";

const root = import.meta.dirname, here = (name) => root + "/" + name;
fs.appendFileSync(here("builds"), process.pid + "\n");
const pause = () => new Promise((done) => setTimeout(done, 20));
while (fs.existsSync(here("hold"))) await pause();
if (fs.existsSync(here("fail"))) {
  console.error("Cannot resolve ./Missing.tsx");
  process.exit(1);
}
// One build at a time, like the real script.
for (;;) {
  try {
    fs.mkdirSync(here("lock"));
    break;
  } catch {
    await pause();
  }
}
try {
  if (client.clientIssue(root)) {
    const inputs = client.inputDigest(root);
    const code = "console.log(" + JSON.stringify(inputs) + ")\n";
    const name = "index-" + createHash("md5").update(code).digest("hex") + ".js";
    const next = here(".web.next");
    fs.mkdirSync(next + "/_expo", { recursive: true });
    fs.writeFileSync(next + "/_expo/" + name, code);
    fs.writeFileSync(next + "/page.css", "body{}");
    fs.writeFileSync(next + "/font.woff2", "wOF2");
    fs.writeFileSync(
      next + "/index.html",
      '<!doctype html>\n<html lang="en"><link rel="stylesheet" href="/page.css" />' +
        '<script src="/_expo/' + name + '" defer></script></html>\n',
    );
    const outputs = client.outputDigest?.(next);
    fs.writeFileSync(next + "/build.json", JSON.stringify({ inputs, outputs }));
    fs.rmSync(here("web"), { recursive: true, force: true });
    fs.renameSync(next, here("web"));
    console.log("Built " + here("web"));
  }
} finally {
  fs.rmdirSync(here("lock"));
}
`;

/**
 * Copy the sources into `root` with a build script that needs no network.
 * Tests that start the command line with the browser client enabled must use
 * such a copy, because a start in the real checkout would run the real build.
 */
export function checkout(root: string) {
  for (const name of ["bin", "src", "client", "ui", "package.json", "LICENSE"])
    cpSync(name, join(root, name), { recursive: true });
  for (const name of ["src", "public", ...configuration])
    cpSync("app/" + name, join(root, "app", name), { recursive: true });
  symlinkSync(resolve("node_modules"), join(root, "node_modules"));
  mkdirSync(join(root, "scripts"));
  mkdirSync(join(root, "tui"));
  writeFileSync(join(root, "bundle.mjs"), bundler);
  writeFileSync(
    join(root, "scripts/build-web.sh"),
    `#!/bin/sh\nexec '${process.execPath}' '${root}/bundle.mjs'\n`,
    { mode: 0o700 },
  );
  const path = (name: string) => join(root, name);
  const read = (name: string) => readFileSync(path(name));
  let changes = 0;
  return {
    root,
    read,
    /** How often a build ran. */
    builds: () =>
      existsSync(path("builds"))
        ? String(read("builds")).trim().split("\n").length
        : 0,
    /** Change a source of the browser client. */
    change: () =>
      writeFileSync(path("app/src/changed.ts"), `export default ${++changes};`),
    /** Stop every build before it writes, or let it fail. */
    set(control: "hold" | "fail", on: boolean) {
      if (on) writeFileSync(path(control), "");
      else rmSync(path(control), { force: true });
    },
    script: () => /src="([^"]+)"/.exec(String(read("web/index.html")))![1],
  };
}

export async function eventually(check: () => unknown, what: string) {
  for (let i = 0; i < 400; i++) {
    if (await check()) return;
    await wait(25);
  }
  throw Error("timeout: " + what);
}
