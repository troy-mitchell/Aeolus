import {
  closeSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import { dirname, join } from "node:path";
import type { Encoder } from "./encoder.ts";

type Tokenizer = {
  normalizeText(text: string): string;
  metaspace(text: string): string;
  MARK: string;
};
type Model = { vocab: [string, number][]; unk_id: number };
const dimensions = 256;
const bytes = dimensions * Float32Array.BYTES_PER_ELEMENT;

// Viterbi decoding over the packaged unigram vocabulary. An absent prefix
// ends a search immediately, avoiding a scan to the maximum token length
// at every character of every historical message.
function decoder({ vocab, unk_id }: Model) {
  const prefixes = new Map<string, number | null>();
  const costs = Float64Array.from(vocab, ([, cost]) => cost);
  for (let id = 0; id < vocab.length; id++) {
    const token = vocab[id][0];
    for (let end = 1; end < token.length; end++) {
      const prefix = token.slice(0, end);
      if (!prefixes.has(prefix)) prefixes.set(prefix, null);
    }
    prefixes.set(token, id);
  }
  return (input: string) => {
    const previous = new Uint32Array(input.length + 1);
    const tokens = new Uint32Array(input.length + 1);
    const scores = new Float64Array(input.length + 1).fill(-Infinity);
    scores[0] = 0;
    function offer(start: number, end: number, id: number) {
      const score = scores[start] + costs[id];
      if (score > scores[end]) {
        scores[end] = score;
        previous[end] = start;
        tokens[end] = id;
      }
    }
    for (let start = 0; start < input.length; start++) {
      if (scores[start] === -Infinity) continue;
      let found = false;
      for (let end = start + 1; end <= input.length; end++) {
        const id = prefixes.get(input.slice(start, end));
        if (id === undefined) break;
        if (id === null) continue;
        found = true;
        offer(start, end, id);
      }
      if (!found)
        offer(
          start,
          start + (input.codePointAt(start)! > 0xffff ? 2 : 1),
          unk_id,
        );
    }
    const ids: number[] = [];
    for (let at = input.length; at; at = previous[at])
      if (tokens[at] !== unk_id) ids.push(tokens[at]);
    return ids.reverse();
  };
}

const require = createRequire(import.meta.url);
function vocabulary(dir: string) {
  const {
    normalizeText,
    metaspace,
    MARK,
  }: Tokenizer = require("leanvec/tokenizer");
  const { model }: { model: Model } = JSON.parse(
    readFileSync(join(dir, "leanvec.tokenizer.json"), "utf8"),
  );
  const decode = decoder(model);
  const marker = model.vocab.findIndex(([key]) => key === MARK);
  return {
    marker,
    size: model.vocab.length * bytes,
    tokenize: (text: string) => decode(metaspace(normalizeText(text))),
  };
}

// Multiple console instances can share the immutable vocabulary. Keep file
// descriptors, row caches and user data private to each open encoder.
let bundled: ReturnType<typeof vocabulary> | undefined;
export function openTable(directory?: string): Encoder {
  const dir =
    directory ?? join(dirname(require.resolve("leanvec/package.json")), "dist");
  const { marker, size, tokenize } =
    directory !== undefined ? vocabulary(dir) : (bundled ??= vocabulary(dir));
  const fd = openSync(join(dir, "leanvec.f32"), "r");
  try {
    if (marker < 0 || fstatSync(fd).size !== size)
      throw Error("Incompatible local vector table");
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  // Cache numeric vocabulary rows only. No input strings survive here.
  const cache = new Map<number, Float32Array>();
  const swap = os.endianness() === "BE";
  function row(id: number) {
    let vector = cache.get(id);
    if (!vector) {
      const buffer = Buffer.alloc(bytes);
      if (readSync(fd, buffer, 0, bytes, id * bytes) !== bytes)
        throw Error("Incomplete vector row");
      if (swap) buffer.swap32();
      vector = new Float32Array(buffer.buffer, buffer.byteOffset, dimensions);
      if (cache.size === 4096) cache.delete(cache.keys().next().value!);
      cache.set(id, vector);
    }
    return vector;
  }
  return {
    embed(text) {
      const ids = tokenize(text);
      if (!ids.some((id) => id !== marker)) return null;
      const value = new Float32Array(dimensions);
      for (const id of ids) {
        const v = row(id);
        for (let i = 0; i < dimensions; i++) value[i] += v[i];
      }
      let square = 0;
      for (const n of value) square += n * n;
      if (!Number.isFinite(square) || !square) return null;
      const length = Math.sqrt(square);
      for (let i = 0; i < dimensions; i++) value[i] /= length;
      return value;
    },
    close() {
      cache.clear();
      closeSync(fd);
    },
  };
}
