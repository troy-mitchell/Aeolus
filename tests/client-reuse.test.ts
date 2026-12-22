import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Shared modules run directly without a compilation step.
import { reuse } from "../client/reuse.js";

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const state = () => ({
  language: "en",
  runs: [
    { id: "a", usage: { tokens: 1 }, tools: ["x", "y"] },
    { id: "b", usage: { tokens: 2 }, tools: [] },
    { id: "c", usage: null, tools: [] },
  ],
});

test("an equal snapshot is the previous one", () => {
  const previous = state();
  assert.equal(reuse(previous, copy(previous)), previous);
});

test("a change replaces only the parts that contain it", () => {
  const previous = state();
  const next = copy(previous);
  next.runs[1].usage!.tokens = 3;
  const result = reuse(previous, next);
  assert.deepEqual(result, next);
  assert.notEqual(result, previous);
  assert.notEqual(result.runs, previous.runs);
  assert.notEqual(result.runs[1], previous.runs[1]);
  assert.equal(result.runs[1].tools, previous.runs[1].tools);
  assert.equal(result.runs[0], previous.runs[0]);
  assert.equal(result.runs[2], previous.runs[2]);
  assert.equal(previous.runs[1].usage!.tokens, 2);
});

test("rows keep their identity when others come, go or move", () => {
  const previous = state();
  const [a, b, c] = previous.runs;
  const added = { id: "n", usage: null, tools: [] };
  for (const rows of [
    [added, a, b, c],
    [b, c],
    [c, a, b],
    [a, added, c],
  ]) {
    const next = { ...copy(previous), runs: copy(rows) };
    const result = reuse(previous, next);
    assert.deepEqual(result, next);
    assert.notEqual(result, previous);
    for (const [i, row] of rows.entries())
      if (row !== added) assert.equal(result.runs[i], row);
  }
  const keyed = [
    { key: 1, id: "x" },
    { key: 2, id: "x" },
  ];
  assert.equal(reuse(keyed, copy(keyed).reverse())[0], keyed[1]);
});

test("shorter, longer and different values are never taken for equal", () => {
  const pairs: [unknown, unknown][] = [
    [[1, 2], [1]],
    [[1], [1, 2]],
    [[], {}],
    [{}, []],
    [{ a: undefined }, {}],
    [{}, { a: undefined }],
    [{ a: undefined }, { b: undefined }],
    [{ a: 1 }, null],
    [null, { a: 1 }],
    ["1", 1],
    [0, false],
  ];
  for (const [previous, next] of pairs)
    assert.deepStrictEqual(reuse(previous, next), next);
  const constructed = new Map();
  assert.equal(reuse(new Map(), constructed), constructed);
});
