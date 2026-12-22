import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
// @ts-expect-error Shared modules run directly without a compilation step.
import * as theme from "../client/theme.js";

const files = readdirSync("client")
  .filter((f) => f.endsWith(".js"))
  .map((f) => "client/" + f);

// Compile against the language alone. A page, a timer or a request is an
// unknown name there, so a client has to pass it in.
test("shared modules use no platform and import only each other", () => {
  assert(files.includes("client/model.js"));
  const compile = (names: string[], text?: string) => {
    const options: ts.CompilerOptions = {
      allowJs: true,
      checkJs: true,
      noEmit: true,
      lib: ["lib.es2023.d.ts"],
      types: [],
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      target: ts.ScriptTarget.ES2023,
    };
    const host = ts.createCompilerHost(options);
    if (text !== undefined) {
      const { getSourceFile } = host;
      host.getSourceFile = (name, version) =>
        names.includes(name)
          ? ts.createSourceFile(name, text, version)
          : getSourceFile(name, version);
    }
    const unknown = [2304, 2552, 2580, 2584, 2585, 2591];
    return ts
      .createProgram(names, options, host)
      .getSemanticDiagnostics()
      .filter((d) => unknown.includes(d.code))
      .map((d) => d.file?.fileName + ": " + d.messageText);
  };
  assert.deepEqual(compile(files), []);
  for (const use of ["document.body", "fetch('/')", "setTimeout(() => 1)"])
    assert.equal(compile(["client/sample.js"], "export const x = " + use).length, 1);
  for (const file of files)
    for (const [, name] of readFileSync(file, "utf8").matchAll(
      /(?:\bfrom |\bimport\(|^import )"([^"]+)"/gm,
    ))
      assert.match(name, /^\.\/[\w-]+\.js$/, file);
});

test("the browser shows the shared colors", () => {
  const css = readFileSync("web/style.css", "utf8");
  const full = (color: string) =>
    color.length > 5 ? color : color.replace(/[\da-f]/g, "$&$&");
  const [light, dark] = [2, 3].map((i) =>
    Object.fromEntries(
      Array.from(
        css.matchAll(/--([a-z]+): light-dark\((#[\da-f]+), (#[\da-f]+)\);/g),
        (m) => [m[1], full(m[i])],
      ),
    ),
  );
  assert(Object.keys(light).length > 10);
  assert.deepEqual({ ...theme.light }, light);
  assert.deepEqual({ ...theme.dark }, dark);
});
