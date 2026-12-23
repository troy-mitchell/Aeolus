import { test } from "node:test";
import {
  readFileSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
  readdirSync,
} from "node:fs";
import assert from "node:assert/strict";
import { config } from "../src/core/config.ts";
test("language is optional and invalid settings fail before startup", (t) => {
  const dir = mkdtempSync("/tmp/aeolus-lang-");
  t.after(() => rmSync(dir, { recursive: true }));
  const file = dir + "/config.json";
  assert.equal(config(file).ui, undefined);
  for (const language of ["en", "zh-CN"]) {
    writeFileSync(file, JSON.stringify({ ui: { language } }));
    assert.equal(config(file).ui?.language, language);
  }
  for (const ui of [
    { messageMarkerColor: "#ff007E" },
    { messageMarkerColor: "#000000", language: "en" },
  ]) {
    writeFileSync(file, JSON.stringify({ ui }));
    assert.deepEqual(config(file).ui, ui);
  }
  for (const messageMarkerColor of [
    null,
    false,
    [],
    12,
    "",
    "red",
    "#123",
    "#FFFFFG",
    "00FF00",
    "#000000\n",
  ]) {
    writeFileSync(file, JSON.stringify({ ui: { messageMarkerColor } }));
    assert.throws(() => config(file), /messageMarkerColor/);
  }
  for (const ui of [
    null,
    {},
    [],
    { language: "other" },
    { language: "en", unexpected: true },
  ]) {
    writeFileSync(file, JSON.stringify({ ui }));
    assert.throws(() => config(file), /language/);
  }
});
test("every presentation client has translations for every literal lookup", () => {
  const zh = JSON.parse(readFileSync("ui/zh-CN.json", "utf8"));
  let count = 0;
  for (const root of ["tui/src", "src/server", "client", "app/src"]) {
    const before = count;
    for (const file of readdirSync(root, {
      recursive: true,
      encoding: "utf8",
    })) {
      if (!/\.(rs|js|tsx?)$/.test(file)) continue;
      const text = readFileSync(root + "/" + file, "utf8");
      for (const [, key] of text.matchAll(/\btr\(\s*"([^"\n]+)"/g)) {
        assert.ok(zh[key]?.trim(), file + ": " + key);
        count++;
      }
    }
    assert.ok(count > before, root);
  }
  assert.ok(count > 100);
});
