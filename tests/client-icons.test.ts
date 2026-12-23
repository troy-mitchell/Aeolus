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

// The types allow any name, and an unknown one silently draws the wind mark.
test("the clients ask only for icons that exist", () => {
  const files = (dir: string, extension: string) =>
    readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(extension))
      .map((file) => dir + "/" + file);
  const used = [...files("app/src", ".tsx"), ...files("client", ".js")]
    .flatMap((file) => [
      ...readFileSync(file, "utf8").matchAll(
        /(?:\bicon|<Icon\s+name)(?:=|: )(?:"([\w-]+)"|\{([^}]*)\})/g,
      ),
    ])
    .flatMap(([, name, choice = ""]) => [
      ...(name ? [name] : []),
      ...Array.from(choice.matchAll(/[?:]\s*"([\w-]+)"/g), (m) => m[1]),
    ]);
  assert(new Set(used).size > 20, String(used));
  for (const name of ["sun", "moon", "copy", "send"])
    assert(used.includes(name), name);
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
