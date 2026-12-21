import { setImmediate } from "node:timers/promises";
import { LocalEncoder, type Encoder } from "./encoder.ts";
import { prose, summary, word, type Memory, type Passage } from "./memory.ts";

// Limit the evidence disclosed per turn, not the population searched.
export const shortlist = 6;
// find() sets topical. It is false when only the project label or short
// common fragments qualified a subject.
export type Match = {
  subjectId: string;
  terms: string[];
  project?: string;
  topical?: boolean;
};
type Features = { words: string[]; vector: Float32Array | null };
type Hit = {
  score: number;
  topical: boolean;
  subjectId: string;
  project?: string;
  details?: Features;
  passage?: string;
  vector: Features["vector"];
};
// Vector similarity that counts without shared terms: for short queries in
// ranking, and always for topical evidence, since unrelated text in the
// same language can reach 0.3 to 0.4.
const strict = 0.5;
const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
const ideograph = /^\p{Ideographic}$/u;

function terms(text: string) {
  // Two compounds may share a distinctive character even when the word
  // boundaries disagree. Keep it as secondary evidence, never a label.
  const out = new Set(text.match(/\p{Ideographic}/gu) ?? []);
  // Word segmentation can separate a part number from its family name.
  for (const [id] of text.matchAll(/[a-z0-9]+(?:[-._][a-z0-9]+)+/gi))
    if (id.length <= 32 && /[a-z]/i.test(id) && /\d/.test(id))
      out.add(id.toLowerCase());
  let single = "";
  for (const { segment, isWordLike } of segmenter.segment(text)) {
    if (!isWordLike || segment.length > 32 || !/\p{L}/u.test(segment)) {
      single = "";
      continue;
    }
    const word = segment.toLowerCase();
    // ICU can split a name in unspaced text into individual characters.
    // Preserve adjacent pairs without turning all single letters into hits.
    if (word.length === 1) {
      if (single) out.add(single + word);
      single = word;
    } else {
      out.add(word);
      single = "";
    }
  }
  return [...out];
}

function similarity(a: Float32Array | null, b: Float32Array | null) {
  if (!a || !b) return 0;
  let score = 0;
  for (let i = 0; i < a.length; i++) score += a[i] * b[i];
  return score;
}

function* passages(memory: Memory) {
  yield memory.title;
  yield* memory.history;
}

// Keep the closest two alternatives in case the user needs to distinguish
// them. For the remaining places, penalize near-duplicates of earlier hits.
function select(hits: Hit[]) {
  hits.sort((a, b) => b.score - a.score);
  if (hits.length <= shortlist) return hits;
  const picked = [hits.shift()!];
  const ranks = hits.map((h) => h.score);
  while (picked.length < shortlist) {
    const chosen = picked.at(-1)!;
    let best = 0;
    for (let i = 0; i < hits.length; i++) {
      const h = hits[i];
      // Defer exact repeats until distinct evidence runs out. The two
      // strongest hits keep their positions even when the text is identical.
      if (
        h.passage &&
        h.passage === chosen.passage &&
        h.project === chosen.project
      )
        ranks[i] = -Infinity;
      else {
        const overlap = similarity(h.vector, chosen.vector);
        ranks[i] = Math.min(
          ranks[i],
          h.score - 0.35 * Math.max(0, overlap - 0.5),
        );
      }
      if (picked.length > 1 && ranks[i] > ranks[best]) best = i;
    }
    picked.push(hits.splice(best, 1)[0]);
    ranks.splice(best, 1);
  }
  return picked;
}

// Short common fragments contribute less than distinctive identifiers.
// Only compare scores within a turn. They are not probabilities.
function weight(word: string) {
  return word.length >= 4 || /[^a-z]/u.test(word) ? 1 : 0.45;
}

function evidence(
  features: Features,
  query: Features,
  weights: Map<string, number>,
  floor: number,
  scale = 1,
) {
  const cosine = similarity(query.vector, features.vector);
  let overlap = 0,
    partial = 0;
  for (const term of features.words) {
    const rarity = weights.get(term);
    if (!rarity) continue;
    if (ideograph.test(term)) partial += rarity * rarity;
    else overlap += rarity;
  }
  // A single shared character cannot qualify a passage or count twice
  // alongside an exact match of the same compound.
  if (overlap < 0.6 && cosine < floor) return 0;
  const lexical = Math.min(1, overlap);
  return (
    Math.max(cosine * scale, 0.47 * lexical) +
    Math.max(0.19 * lexical, 0.15 * Math.min(1, partial))
  );
}

// A small or unrelated population gives even a generic word full rarity.
// Keep it useful for ranking, but require corroboration for a topic hint.
// An exact part number can identify a topic on its own.
function substantive(
  features: Features,
  query: Features,
  weights: Map<string, number>,
) {
  if (similarity(query.vector, features.vector) >= strict) return true;
  let overlap = 0;
  let shared = 0;
  for (const term of features.words) {
    const score = weights.get(term);
    if (!score || ideograph.test(term) || weight(term) !== 1) continue;
    if (score >= 0.6 && /\p{N}/u.test(term) && /\p{L}/u.test(term)) return true;
    // Both the query and each passage have distinct terms.
    overlap += score;
    if (++shared >= 2 && overlap >= 0.6) return true;
  }
  return false;
}

// Pass a few terms in canonical order, never a verbatim history snippet.
function labels(
  features: Features,
  weights: Map<string, number>,
  counts: Map<string, number>,
) {
  function relevance(term: string) {
    const exact = weights.get(term);
    if (exact) return 2 + exact;
    let partial = 0;
    for (const ch of term) partial = Math.max(partial, weights.get(ch) ?? 0);
    // Boilerplate from repeated reports is a poor way to distinguish two
    // candidates, even when their final replies are very similar.
    return (1 + partial) / Math.sqrt(counts.get(term)!);
  }
  return features.words
    .filter((w) => !ideograph.test(w) && w.length <= 20 && weight(w) === 1)
    .sort((a, b) => relevance(b) - relevance(a) || b.length - a.length)
    .slice(0, 5)
    .sort();
}

export class TopicSearch {
  private readonly encoder: Encoder;
  private readonly indexed = new WeakMap<Passage | Memory, Features>();

  constructor(encoder: Encoder = new LocalEncoder()) {
    this.encoder = encoder;
  }

  close() {
    this.encoder.close();
  }

  private features(p: Passage | Memory) {
    let features = this.indexed.get(p);
    if (!features) {
      const text = "text" in p ? p.text : summary(p);
      const words = terms(text);
      features = {
        words,
        vector: words.length ? this.encoder.embed(text) : null,
      };
      this.indexed.set(p, features);
    }
    return features;
  }

  // Count each subject once. A long discussion repeating a term cannot
  // crowd other conversations out of the results.
  private async weights(
    query: Features,
    subjects: readonly Memory[],
    signal: AbortSignal,
  ) {
    const counts = new Map<string, number>();
    let slice = performance.now();
    for (const memory of subjects) {
      const present = new Set<string>();
      if (query.vector && memory.history.length > 1)
        for (const term of this.features(memory).words) present.add(term);
      for (const p of passages(memory)) {
        for (const word of this.features(p).words) present.add(word);
        // Give the daemon time to handle other turns while building cold
        // vectors. All the inputs belong to this exchange's snapshot.
        if (performance.now() - slice > 10) {
          await setImmediate();
          signal.throwIfAborted();
          slice = performance.now();
        }
      }
      for (const term of present) counts.set(term, (counts.get(term) ?? 0) + 1);
    }
    const weights = new Map<string, number>();
    for (const word of query.words) {
      const count = counts.get(word);
      if (!count) continue;
      const rarity =
        Math.log1p(subjects.length / count) / Math.log1p(subjects.length);
      weights.set(word, weight(word) * rarity);
    }
    return { weights, counts };
  }

  // Rank only the given subjects. A wider population, such as every visible
  // subject, measures term rarity when the eligible set is too small to
  // tell a distinctive word from a common one.
  async find(
    text: string,
    subjects: readonly Memory[],
    signal: AbortSignal,
    population?: readonly Memory[],
  ): Promise<Match[]> {
    signal.throwIfAborted();
    const clean = prose(text);
    const words = terms(clean);
    if (!words.length || !subjects.length) return [];
    const query = { words, vector: this.encoder.embed(clean.slice(0, 512)) };
    const ids = new Set(subjects.map((m) => m.id));
    const { weights, counts } = await this.weights(
      query,
      population
        ? [...subjects, ...population.filter((m) => !ids.has(m.id))]
        : subjects,
      signal,
    );
    signal.throwIfAborted();
    // Do not let fragments turn a short query into a specific one.
    const floor =
      words.filter((w) => !ideograph.test(w)).length < 2 ? strict : 0.28;
    const hits: Hit[] = [];
    for (const memory of subjects) {
      const project = word(clean, memory.project.text)
        ? memory.project.text
        : undefined;
      let score = 0;
      let best: Passage | undefined;
      const context =
        query.vector && memory.history.length > 1
          ? this.features(memory)
          : undefined;
      for (const p of passages(memory)) {
        const strength = evidence(
          this.features(p),
          query,
          weights,
          floor,
          context?.vector ? 0.8 : 1,
        );
        if (!strength) continue;
        const recent = p === memory.request || p === memory.reply;
        const rank = strength + (recent ? 0.015 : 0);
        if (rank > score) {
          score = rank;
          best = p;
        }
      }
      // A topic can span the title, original goal and latest exchange.
      // Compare individual passages for diversity, since two distinct
      // subjects can have similar recent updates.
      const combined = context?.vector
        ? evidence(context, query, weights, floor)
        : 0;
      let details: Features | undefined;
      let passage = best?.text;
      if (combined > score) {
        score = combined;
        details = context;
        passage = summary(memory);
      } else if (best && best.role !== "title") details = this.features(best);
      if (!score && !project) continue;
      hits.push({
        score: score + (project ? 0.3 : 0),
        topical:
          score > 0 &&
          [...passages(memory), ...(context ? [context] : [])].some((p) =>
            substantive("words" in p ? p : this.features(p), query, weights),
          ),
        vector: best ? this.features(best).vector : (context?.vector ?? null),
        subjectId: memory.id,
        project,
        passage,
        details,
      });
    }
    return select(hits).map(({ subjectId, project, details, topical }) => ({
      subjectId,
      project,
      topical,
      terms: details ? labels(details, weights, counts) : [],
    }));
  }
}
