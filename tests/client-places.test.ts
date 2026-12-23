import { test } from "node:test";
import assert from "node:assert/strict";
import { places } from "../app/src/screens/ConversationPlaces.ts";

// The app's conversation list. The scenarios in app/tests/ check what the
// scroll view does with these numbers.
const rows = (...keys: string[]) => keys.map((key) => ({ key, guess: 100 }));

test("rows count with their measured height or with a guess", () => {
  const at = places();
  at.set(rows("a", "b", "c", "d"));
  assert.equal(at.total, 400);
  at.measure("b", 350);
  at.measure("missing", 1000);
  assert.deepEqual(
    [0, 1, 2, 3].map((i) => [at.key(i), at.top(i), at.height(i)]),
    [
      ["a", 0, 100],
      ["b", 100, 350],
      ["c", 450, 100],
      ["d", 550, 100],
    ],
  );
  assert.equal(at.total, 650);
  // Two sources of one layout differ in their last digits.
  at.measure("b", 350.00001);
  assert.equal(at.total, 650);
  at.measure("b", 350.4);
  assert.equal(at.total, 650.4);
});

test("a known height stays with its row while others come and go", () => {
  const at = places();
  at.set(rows("b", "c"));
  at.measure("c", 30);
  at.set(rows("a", "b", "c", "d"));
  assert.deepEqual([at.index("c"), at.top(2), at.height(2)], [2, 200, 30]);
  at.set(rows("d"));
  assert.equal(at.index("c"), undefined);
  at.set(rows("c", "d"));
  assert.equal(at.height(0), 30);
  // Another width breaks the lines elsewhere.
  at.forget();
  assert.equal(at.height(0), 100);
});

test("a position belongs to one row, also outside of all rows", () => {
  const at = places();
  at.set(rows("a", "b", "c"));
  assert.deepEqual(
    [-50, 0, 99, 100, 299, 300, 5000].map((y) => at.at(y)),
    [0, 0, 0, 1, 2, 2, 2],
  );
  assert.deepEqual(at.range(-500, 5000), { first: 0, end: 3 });
  assert.deepEqual(at.range(150, 199), { first: 1, end: 2 });
  assert.deepEqual(at.range(150, 200), { first: 1, end: 3 });
});

test("the held row begins on screen unless one fills the upper half", () => {
  const at = places();
  at.set(rows("a", "b", "c", "d"));
  at.measure("b", 1000);
  const held = (y: number) => at.key(at.anchor(y, 600));
  assert.equal(held(0), "a");
  // Only the end of a is left. What the reader sees begins with b.
  assert.equal(held(40), "b");
  assert.equal(held(100), "b");
  assert.equal(held(700), "b");
  // c begins at 1100, in the lower and then in the upper half.
  assert.equal(held(790), "b");
  assert.equal(held(810), "c");
  assert.equal(held(1250), "d");
});

test("an empty conversation has no rows to mount", () => {
  const at = places();
  assert.equal(at.total, 0);
  assert.deepEqual(at.range(-100, 900), { first: 0, end: 0 });
  assert.equal(at.key(at.anchor(0, 600)), undefined);
});
