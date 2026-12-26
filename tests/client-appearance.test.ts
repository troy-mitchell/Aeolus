import { test } from "node:test";
import assert from "node:assert/strict";
import { subjectIcons, subjectColors } from "../src/core/appearance.ts";
// @ts-expect-error The app type-checks the shared ES modules.
import * as appearance from "../client/appearance.js";
// @ts-expect-error Plain shared modules.
import { gradients } from "../client/theme.js";
// @ts-expect-error Plain shared modules.
import { icon } from "../client/icons.js";

const { identity, choices, editable, appearanceRequest, marks, tints } =
  appearance;
const subject = {
  id: "same-project",
  title: "New",
  cwd: "/work",
  adapter: "test",
};

test("each wire choice has a local Lucide mark, label and palette", () => {
  assert.deepEqual(marks, subjectIcons);
  assert.deepEqual(tints, subjectColors);
  assert.deepEqual(Object.keys(gradients), tints);
  const view = choices(subject, {});
  assert.equal(view.icons.length, marks.length + 1);
  assert.equal(view.colors.length, tints.length + 1);
  for (const { key, label, selected } of [...view.icons, ...view.colors]) {
    assert.equal(selected, key === null);
    assert(label.length);
    if (key && marks.includes(key)) assert.notEqual(icon(key), icon("wind"));
    if (key && tints.includes(key)) {
      assert.equal(gradients[key].length, 2);
      for (const shade of gradients[key]) assert.match(shade, /^#[a-f0-9]{6}$/);
    }
  }
});
test("automatic marks survive rename and rotation and ignore unfamiliar data", () => {
  const original = identity(subject);
  assert.deepEqual(
    identity({
      ...subject,
      title: "Another",
      adapter: "different",
      cwd: "/elsewhere",
    }),
    original,
  );
  for (const raw of [
    "__proto__",
    "constructor",
    "file:///a",
    "",
    "yellow",
    null,
    [],
    {},
  ]) {
    assert.deepEqual(
      identity({
        ...subject,
        titleIcon: raw,
        appearance: { icon: raw, color: raw },
      }),
      original,
    );
  }
  const variants = new Set(
    Array.from({ length: 128 }, (_, i) =>
      JSON.stringify(identity({ ...subject, id: String(i) })),
    ),
  );
  assert(variants.size > 32);
  const manual = {
    ...subject,
    titleIcon: "cloud",
    appearance: { color: "mint", icon: "orbit" },
  };
  assert.deepEqual(identity(manual), manual.appearance);
  assert.deepEqual(identity(manual, { icon: null }), {
    color: "mint",
    icon: "cloud",
  });
  assert.deepEqual(identity(manual, { color: null }), {
    color: original.color,
    icon: "orbit",
  });
  assert.deepEqual(identity(manual, { icon: "database", color: "grape" }), {
    color: "grape",
    icon: "database",
  });
});
test("the picker requires a live subject and capability, and saves only touched fields", () => {
  for (const features of [{}, { subjects: ["configure"] }]) {
    assert.equal(
      editable({ subjects: [subject], features }, subject.id),
      undefined,
    );
  }
  const state = {
    features: { subjects: ["configure", "appearance"] },
    subjects: [subject],
  };
  assert.equal(editable(state, subject.id), subject);
  assert.equal(editable(state, "gone"), undefined);
  const other = { ...subject, appearance: { icon: "radio", color: "azure" } };
  assert.equal(appearanceRequest(subject, { icon: null }), undefined);
  assert.equal(appearanceRequest(other, { color: "azure" }), undefined);
  for (const edit of [
    { icon: "book" },
    { color: "mint" },
    { color: null },
    { icon: null, color: "slate" },
  ]) {
    assert.deepEqual(appearanceRequest(other, edit), {
      path: "subjects/same-project/configure",
      body: { appearance: edit },
    });
  }
});
