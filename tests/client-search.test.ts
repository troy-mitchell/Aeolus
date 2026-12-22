import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Shared modules run directly without a compilation step.
import { search } from "../client/search.js";

test("search lists projects before messages and visits neither", () => {
  const state = {
    subjects: ["one", "two", "three"].map((id) => ({
      id,
      title: "Project " + id,
      cwd: "/work/" + id,
      adapter: "claude",
    })),
    entries: [
      ...Array.from({ length: 70 }, (_, i) => ({
        id: "e" + i,
        subject: "one",
        text: "Work item " + i + "!".repeat(200),
      })),
      { id: "e69", subject: "main", text: "work" },
      { subject: "gone", text: "WORK" },
    ],
  };
  const found = search(state, "  Work ");
  assert.equal(found.length, 3 + 60);
  assert.deepEqual(found[0], {
    key: "subject-three",
    kind: "project",
    title: "Project three",
    text: "/work/three",
    open: { id: "three" },
  });
  assert.deepEqual(
    found.slice(3, 6).map((r: any) => [r.title, r.open]),
    [
      ["Subject", { id: "gone", entry: undefined }],
      ["Console", { id: "main", entry: "e69" }],
      ["Project one", { id: "one", entry: "e69" }],
    ],
  );
  assert.equal(found[5].text.length, 140);
  const [lines] = search(
    { subjects: [], entries: [{ subject: "main", text: "First\n\n- last\n" }] },
    "last",
  );
  assert.equal(lines.text, "First - last");
  assert.equal(new Set(found.map((r: any) => r.key)).size, found.length);
  assert.deepEqual(search(state, " \n"), []);
  assert.deepEqual(search(state, "missing"), []);
});
