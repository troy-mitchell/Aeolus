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
    assert.equal(
      compile(["client/sample.js"], "export const x = " + use).length,
      1,
    );
  for (const file of files)
    for (const [, name] of readFileSync(file, "utf8").matchAll(
      /(?:\bfrom |\bimport\(|^import )"([^"]+)"/gm,
    ))
      assert.match(name, /^\.\/[\w-]+\.js$/, file);
});

// The page shows these before the script runs. Another value would flash.
test("the browser's page repeats the shared colors", () => {
  const css = readFileSync("app/public/page.css", "utf8");
  const found = [
    ...css.matchAll(/--([a-z]+): light-dark\((#[\da-f]+), (#[\da-f]+)\);/g),
  ];
  assert.deepEqual(
    found.map(([, name]) => name).sort(),
    [
      ...new Set([...css.matchAll(/var\(--([a-z]+)\)/g)].map((m) => m[1])),
    ].sort(),
  );
  assert(found.some(([, name]) => name === "bg"));
  for (const [, name, light, dark] of found)
    assert.deepEqual(
      [light, dark],
      [theme.light[name], theme.dark[name]],
      name,
    );
  assert.match(css, /background: var\(--bg\)/);
  assert.match(css, /color-scheme: light dark;/);
});

test("the reading palette and primary controls keep text contrast in both schemes", () => {
  function luminance(hex: string) {
    assert.match(hex, /^#[0-9a-f]{6}$/);
    const [r, g, b] = hex
      .slice(1)
      .match(/../g)!
      .map((component) => {
        const part = Number.parseInt(component, 16) / 255;
        return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
      });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  for (const colors of [theme.light, theme.dark]) {
    const check = (fg: string, bg: string) => {
      const a = luminance(fg) + 0.05,
        b = luminance(bg) + 0.05;
      assert(Math.max(a, b) / Math.min(a, b) >= 4.5, fg + " on " + bg);
    };
    assert.deepEqual(Object.keys(colors), Object.keys(theme.light));
    // The title, connection, search and project labels can sit directly
    // over the lights at the top, even without a pane behind them.
    for (const bg of [
      colors.paper,
      colors.sheet,
      colors.bg,
      colors.raised,
      colors.bubble,
      colors.skyBlue,
      colors.skyLilac,
      colors.skyRose,
    ]) {
      for (const fg of [
        colors.ink,
        colors.body,
        colors.mid,
        colors.muted,
        colors.green,
        colors.accent,
        colors.red,
        colors.amber,
      ])
        check(fg, bg);
    }
    check(colors.onPrimary, colors.primary);
  }
});
