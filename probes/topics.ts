// Exercise the real store and local search without constructing a model service.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subject } from "../src/core/db.ts";

process.umask(0o077);
const root = mkdtempSync(join(tmpdir(), "aeolus-topics-"));
try {
  process.env.HOME = root;
  process.env.AEOLUS_CONFIG = join(root, "config.json");
  process.env.AEOLUS_HOME = join(root, "state");
  mkdirSync(process.env.AEOLUS_HOME);
  const { home } = await import("../src/core/config.ts");
  assert.equal(home, process.env.AEOLUS_HOME);
  const { Store } = await import("../src/core/db.ts");
  const { TopicLedger } = await import("../src/modules/topics/ledger.ts");
  const { TopicSearch, shortlist } =
    await import("../src/modules/topics/search.ts");
  const { Router } = await import("../src/modules/mainstage/router.ts");
  const { estimate } = await import("../src/modules/mainstage/context.ts");
  const db = new Store();
  const search = new TopicSearch();
  try {
    const count = 300,
      messages = 40;
    const subjects: Subject[] = [];
    const original = "Fix duplicate notification delivery after retries";
    const query = "The alerts are still being sent twice";
    const topics = ["motor", "gear", "battery", "wheel", "pump", "brake"];
    db.tx(() => {
      for (let i = 0; i < count; i++) {
        const cwd = join(root, "project-" + (i % 12));
        const s: Subject = {
          id: randomUUID(),
          session: randomUUID(),
          turns: 20,
          resume: true,
          title: "Inspection " + i,
          cwd,
          key: cwd,
          adapter: "fixture",
        };
        subjects.push(s);
        db.create(s);
        const topic = topics[i % topics.length];
        for (let n = 0; n < messages; n++) {
          const reply = n % 2 !== 0;
          db.entry(
            s.id,
            reply ? "Architect" : "You",
            !i && !n
              ? original
              : reply
                ? "The dimensions of the " +
                  topic +
                  " match design revision " +
                  n
                : "Review the " +
                  topic +
                  " inside assembly " +
                  i +
                  " before the next production cycle",
          );
        }
      }
    });
    const signal = AbortSignal.timeout(120_000);
    const start = performance.now();
    const ledger = new TopicLedger(db);
    async function lookup(text: string, target: Subject) {
      const router = new Router(db, {
        id: randomUUID(),
        seq: 1,
        status: "running",
        text,
      });
      const view = await router.suggest(ledger, search, signal, 2048);
      router.checkCandidates();
      const { candidates }: { candidates: { subjectId: string }[] } =
        JSON.parse(view);
      const ids = candidates.map((c) => c.subjectId);
      assert(ids.length <= shortlist);
      assert.equal(new Set(ids).size, ids.length);
      assert(ids.includes(target.id));
      assert(!view.includes(original) && !view.includes(root));
      assert(!view.includes(target.session));
      assert(estimate(view) <= 2048);
      return {
        rank: ids.indexOf(target.id) + 1,
        candidates: ids.length,
        hintBytes: Buffer.byteLength(view),
      };
    }
    const cold = await lookup(query, subjects[0]);
    const coldMs = Math.round(performance.now() - start);
    const times: number[] = [];
    for (let n = 0; n < 11; n++) {
      const before = performance.now();
      const warm = await lookup(query, subjects[0]);
      times.push(performance.now() - before);
      assert.deepEqual(warm, cold);
    }
    const last = subjects.at(-1)!;
    db.entry(
      last.id,
      "Architect",
      "The KQM481 accelerometer needs calibration",
    );
    const added = await lookup("Recheck the KQM481 accelerometer", last);
    assert.equal(added.rank, 1);
    assert.equal(db.active().length, 0);
    console.log(
      JSON.stringify({
        subjects: count,
        messages: count * messages,
        coldMs,
        medianWarmMs: Math.round(times.sort((a, b) => a - b)[5]),
        paraphrase: cold,
        latest: added,
      }),
    );
  } finally {
    search.close();
    db.db.close();
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
