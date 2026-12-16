import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openTable } from "../src/modules/topics/table.ts";
import { LocalEncoder } from "../src/modules/topics/encoder.ts";

test("the packaged table can compare short passages without a connection", (t) => {
  const encoder = new LocalEncoder();
  t.after(() => encoder.close());
  const vec = encoder.embed("Reduce concurrent compilation workers")!;
  assert(vec && Math.abs(Math.hypot(...vec) - 1) < 0.001);
  const similarity = (text: string) =>
    encoder.embed(text)!.reduce((sum, n, i) => sum + n * vec[i], 0);
  assert(
    similarity("Limit parallel build jobs on the compiler host") >
      similarity("Paint the green cupboard"),
  );
  assert.equal(encoder.embed("  "), null);
  encoder.close();
  assert.equal(encoder.embed("example"), null);
});

test("encoder failure releases resources and falls back once without exposing text", (t) => {
  const log = t.mock.method(console, "error", () => {});
  let calls = 0,
    closed = 0;
  const encoder = new LocalEncoder(() => {
    calls++;
    return {
      embed() {
        throw Error("sensitive input");
      },
      close() {
        closed++;
      },
    };
  });
  assert.equal(encoder.embed(""), null);
  assert.equal(calls, 0);
  assert.equal(encoder.embed("private text"), null);
  assert.equal(encoder.embed("new text"), null);
  encoder.close();
  assert.deepEqual([calls, closed], [1, 1]);
  const missing = new LocalEncoder(() => {
    throw Error("private path");
  });
  assert.equal(missing.embed("example"), null);
  assert.equal(log.mock.callCount(), 2);
  assert.doesNotMatch(
    JSON.stringify(log.mock.calls.map((c) => c.arguments)),
    /private|sensitive/,
  );
});

test("closing one encoder leaves the shared vocabulary usable by another console", (t) => {
  const first = new LocalEncoder();
  const second = new LocalEncoder();
  t.after(() => {
    first.close();
    second.close();
  });
  const expected = first.embed("Measure the temperature");
  assert(expected);
  assert(second.embed("Compare the results"));
  first.close();
  assert.deepEqual(second.embed("Measure the temperature"), expected);
  assert(second.embed("Check the coolant level"));
});

test("prefix decoding agrees with the reference table for normalized and unknown tokens", async (t) => {
  const { createRequire } = await import("node:module");
  const { dirname } = await import("node:path");
  const require = createRequire(import.meta.url);
  const dir = dirname(require.resolve("leanvec/package.json"));
  const reference = require("leanvec").loadLeanvec({
    table: join(dir, "dist", "leanvec.f32"),
    tokenizer: join(dir, "dist", "leanvec.tokenizer.json"),
  });
  const local = new LocalEncoder();
  t.after(() => {
    reference.close();
    local.close();
  });
  for (const input of [
    "",
    " \t",
    "🌔",
    "Keyboard shortcuts in the viewer",
    "Re-test the UTF-8 file: buffer_82!",
    "A  long\n multiword sentence.",
    "Rotate 90° 🌎 in the 3D viewport",
    "reuse ".repeat(32),
    "x".repeat(201),
  ]) {
    const actual = local.embed(input),
      expected: Float32Array | null = reference.embed(input);
    if (!actual || !expected) assert.equal(actual, expected);
    else
      assert(actual.every((value, i) => Math.abs(value - expected[i]) < 1e-6));
  }
});

test("incompatible, empty and truncated vector tables fail without returning partial evidence", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aeolus-table-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "leanvec.f32");
  const rows = Buffer.alloc(3 * 256 * 4);
  const vocab = [
    ["<unk>", -2],
    ["▁", -1],
    ["x", -1],
  ];
  writeFileSync(
    join(dir, "leanvec.tokenizer.json"),
    JSON.stringify({ model: { vocab, unk_id: 0 } }),
  );
  writeFileSync(file, rows.subarray(1));
  assert.throws(() => openTable(dir), /Incompatible/);
  writeFileSync(file, rows);
  const empty = openTable(dir);
  try {
    assert.equal(empty.embed("x"), null);
  } finally {
    empty.close();
  }
  rows.writeFloatLE(1, 2 * 256 * 4);
  writeFileSync(file, rows);
  const table = openTable(dir);
  t.after(() => table.close());
  truncateSync(file, rows.length - 1);
  assert.throws(() => table.embed("x"), /Incomplete/);
});

test("opposite byte order and vocabulary row eviction preserve the pooled vector", async (t) => {
  const { default: os } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "aeolus-rows-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const keys = Array.from(
    { length: 4097 },
    (_, i) => "row" + String(i).padStart(4, "0"),
  );
  const vocab = ["<unk>", "▁", ...keys].map((key) => [key, -1]);
  const rows = new Float32Array(256 * vocab.length);
  rows.set([3, 4], 2 * 256);
  const file = join(dir, "leanvec.f32");
  // Store the fixture opposite to the host byte order, so the conversion
  // must run before a typed array can interpret either coordinate.
  writeFileSync(file, Buffer.from(rows.buffer).swap32());
  writeFileSync(
    join(dir, "leanvec.tokenizer.json"),
    JSON.stringify({ model: { vocab, unk_id: 0 } }),
  );
  t.mock.method(os, "endianness", () => "BE");
  const table = openTable(dir);
  t.after(() => table.close());
  const result = table.embed(keys.join(" "))!;
  assert(result);
  assert(Math.abs(result[0] - 0.6) < 1e-6 && Math.abs(result[1] - 0.8) < 1e-6);
  truncateSync(file, 0);
  assert.throws(() => table.embed(keys[0]), /Incomplete/);
});
