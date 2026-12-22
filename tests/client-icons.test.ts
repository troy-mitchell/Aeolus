import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
// @ts-expect-error Shared modules run directly without a compilation step.
import { agentMark, icon } from "../client/icons.js";

const elements: Record<string, string[]> = {
  path: ["d"],
  circle: ["cx", "cy", "r"],
  rect: ["width", "height", "x", "y", "rx", "ry"],
  line: ["x1", "x2", "y1", "y2"],
  polyline: ["points"],
};
const names = [
  ...readFileSync("client/icons.js", "utf8").matchAll(/^  "?([\w-]+)"?: \[/gm),
].map((m) => m[1]);

// Both renderers pass attributes on without a check. An unknown element
// would crash the app, and an unknown attribute would be ignored there.
test("every icon has only shapes that both clients can draw", () => {
  assert(names.length > 30, String(names.length));
  for (const name of names) {
    const shapes = icon(name);
    assert(shapes.length, name);
    if (name !== "wind") assert.notEqual(shapes, icon("wind"), name);
    for (const [element, attributes] of shapes) {
      assert(elements[element], `${name}: ${element}`);
      for (const [key, value] of Object.entries(attributes)) {
        assert(elements[element].includes(key), `${name}: ${key}`);
        assert.equal(typeof value, "string");
      }
    }
  }
});

test("an unknown icon is the wind mark", () => {
  for (const name of ["none", "", undefined, "constructor", "__proto__"])
    assert.equal(icon(name), icon("wind"));
});

test("the browser asks only for icons that exist", () => {
  const used = readdirSync("web")
    .filter((file) => file.endsWith(".js"))
    .flatMap((file) => [
      ...readFileSync("web/" + file, "utf8").matchAll(/\bicon\("([\w-]+)"\)/g),
    ])
    .map((m) => m[1]);
  assert(used.length > 10, String(used.length));
  assert.deepEqual(
    used.filter((name) => !names.includes(name)),
    [],
  );
});

test("only known architects have a mark", () => {
  for (const id of ["claude", "codex", "agy"]) {
    const mark = agentMark(id);
    assert(mark.paths.length, id);
    for (const { d, angle } of mark.paths) {
      assert.match(d, /^M/i, id);
      assert(angle >= 0 && angle < 360, id);
    }
  }
  for (const id of ["other", "", undefined, "constructor"])
    assert.equal(agentMark(id), undefined);
});
