import assert from "node:assert/strict";
import { test, after, type TestContext } from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Subject, Run } from "../src/core/db.ts";
import { history, record } from "../src/modules/sessions/work.ts";
import { delegationServer } from "../src/modules/delegation/mcp.ts";

const root = mkdtempSync("/tmp/ae-packet-");
process.env.AEOLUS_HOME = root;
process.env.AEOLUS_CONFIG = root + "/config/config.json";
mkdirSync(root + "/workers");
after(() => rmSync(root, { recursive: true, force: true }));
const { Store } = await import("../src/core/db.ts");
const { prepare, projected, select, advance, adopt } =
  await import("../src/modules/sessions/index.ts");
const { testDispatcher } = await import("./runtime.ts");
const { config, id } = await import("../src/core/config.ts");

function fixture(t: TestContext) {
  const db = new Store();
  t.after(() => {
    db.db.exec("DELETE FROM owner");
    db.db.close();
  });
  const s: Subject = {
    id: id(),
    cwd: root,
    key: root,
    title: "project",
    adapter: "claude",
    session: "C1",
    resume: true,
    turns: 1,
    generation: "first",
    through: 0,
  };
  db.create(s);
  const r: Run = {
    id: id(),
    subject: s.id,
    text: "Keep the public API unchanged",
    attempt: id(),
    status: "running",
    session: s.session,
  };
  db.put("runs", r);
  return { db, r, s };
}
test("a path change preserves prior work without reviving native helpers", (t) => {
  const { db, r, s } = fixture(t);
  const interrupted: Run = {
    ...r,
    architect: s.adapter,
    continuation: true,
    exhaustedAt: Date.now(),
  };
  for (const nativeReview of [undefined, "pending"] as const) {
    const turn = { ...interrupted, nativeReview };
    const native = prepare(db, s, turn, id(), 8000, "Resume via SendMessage.");
    assert.match(native.prompt, /Resume via SendMessage/);
    const switched = prepare(db, s, turn, id(), 8000, null);
    assert.match(
      switched.prompt,
      /Do not duplicate completed or still-running/,
    );
    assert.match(switched.prompt, /without reactivating/);
    assert.doesNotMatch(switched.prompt, /SendMessage|Prefer resuming/);
    const handoff = prepare(
      db,
      s,
      { ...turn, architect: "codex" },
      id(),
      8000,
      null,
    );
    assert.match(handoff.prompt, /previous client's native subagents/);
    assert.doesNotMatch(handoff.prompt, /SendMessage|Prefer resuming/);
  }
  const fresh = { ...r, continuation: true, freshReview: "pending" as const };
  const on = prepare(db, s, fresh, id(), 8000);
  const off = prepare(db, { ...s, delegation: "off" }, fresh, id(), 8000);
  assert.match(on.prompt, /delegate_batch/);
  assert.doesNotMatch(off.prompt, /delegate_batch/);
  assert.match(off.prompt, /assignment did not start/);
});

test("each returning architect receives its own exact range including an unseen executor report", (t) => {
  const { db, r, s } = fixture(t);
  function work(n: number, owner = s.generation) {
    record(db, r, {
      kind: "finding",
      origin: s.adapter,
      source: "line" + n,
      text: "finding #" + n,
      owner,
    });
  }
  function interrupted(n: number) {
    record(db, r, {
      kind: "interruption",
      origin: s.adapter,
      source: "q" + n,
      outcome: "exhausted",
      text: "Quota exhausted",
    });
    r.continuation = true;
  }
  record(db, r, {
    kind: "request",
    origin: "user",
    source: "request:" + r.id,
    text: r.text,
    owner: s.generation,
    outcome: "completed",
  });
  for (let n = 2; n <= 8; n++) work(n);
  interrupted(9);
  advance(db, s);
  assert.equal(s.through, 8);
  select(db, s, "codex", null);
  const first = prepare(db, s, r, id(), 8000);
  assert.equal(first.packet.mode, "checkpoint");
  assert.deepEqual([first.packet.from, first.packet.through], [1, 9]);
  assert.equal(first.prompt.split(r.text).length, 2);
  assert.equal(s.through, 0);
  s.session = "X1";
  s.resume = true;
  for (let n = 10; n <= 14; n++) work(n);
  const report = "J7 verification exit 1";
  record(
    db,
    { ...r, id: "J7", parent: r.id },
    {
      kind: "job",
      origin: "executor",
      source: "job-report",
      operation: "J7",
      outcome: "completed",
      text: report,
    },
  );
  advance(db, s, first.packet.through);
  assert.equal(s.through, 14);
  select(db, s, "claude", null);
  assert.equal(s.session, "C1");
  const takeover = prepare(
    db,
    s,
    { ...r, review: report, child: "J7", reviewPlan: "take_over" },
    id(),
    8000,
  );
  assert.match(takeover.prompt, /Do not delegate it again/);
  const review = prepare(
    db,
    s,
    { ...r, review: report, child: "J7" },
    id(),
    8000,
  );
  assert.equal(review.packet.mode, "delta");
  assert.deepEqual([review.packet.from, review.packet.through], [9, 15]);
  assert.equal(review.prompt.split(report).length, 2);
  assert.doesNotMatch(review.prompt, /finding #8/);
  assert.match(review.prompt, /finding #14/);
  for (let n = 16; n <= 20; n++) work(n);
  interrupted(21);
  advance(db, s, review.packet.through);
  assert.equal(s.through, 20);
  select(db, s, "codex", null);
  assert.equal(s.session, "X1");
  assert.equal(s.through, 14);
  const back = prepare(db, s, r, id(), 8000);
  assert.equal(back.packet.mode, "delta");
  assert.deepEqual([back.packet.from, back.packet.through], [15, 21]);
  assert.match(back.prompt, /J7 verification exit 1/);
  assert.match(back.prompt, /finding #20/);
  assert.doesNotMatch(back.prompt, /finding #14/);
  assert.equal(history(db, s.id).length, 21);
  advance(db, s, 15);
  assert.equal(prepare(db, s, r, id(), 8000).packet.from, 16);
  advance(db, s, back.packet.through);
  assert.equal(s.through, 21);
});

test("bounded handoff pairs operations, labels omissions and keeps corrections in order", (t) => {
  const { db, r, s } = fixture(t);
  r.continuation = true;
  const tool = (operation: string, outcome: string, text: string) =>
    record(db, r, {
      source: operation + outcome,
      operation,
      kind: "tool",
      origin: "author",
      outcome,
      text,
    });
  for (let i = 0; i < 80; i++) {
    tool("read" + i, "started", "Read src/a");
    tool("read" + i, "succeeded", "Tool result");
  }
  tool("bad", "started", "Edit src/b");
  tool("bad", "failed", "Tool result");
  tool("open", "started", "Write src/c");
  tool("unpaired", "succeeded", "commandExecution exit 0");
  record(db, r, {
    kind: "finding",
    source: "huge",
    origin: "author",
    text: "A".repeat(8100),
  });
  for (const [text, outcome] of [
    ["do it", "completed"],
    ["stop now", "completed"],
    ["do not copy", "rejected"],
  ])
    record(db, r, {
      kind: "correction",
      source: text,
      origin: "user",
      outcome,
      text,
    });
  const { prompt, packet } = prepare(db, s, r, id(), 800);
  assert(projected(prompt) < 800);
  assert.doesNotMatch(prompt, /Avoid scanning history/);
  assert.match(prompt, /Edit src\/b → Tool result/);
  assert.match(prompt, /unverified/);
  assert.match(prompt, /Write src\/c/);
  assert.match(prompt, /do it.*stop now/);
  assert.equal(prompt.split("Read src/a").length, 2);
  assert.doesNotMatch(prompt, /do not copy|AAAA/);
  assert.match(prompt, /omitted, use read_work/);
  assert(packet.references.length < packet.through);
  assert.throws(() => prepare(db, s, r, id(), 20), /Split/);
  assert.throws(() => prepare(db, s, r, id(), 130), /Split/);
  assert.throws(
    () => prepare(db, s, { ...r, answer: "z".repeat(900) }, id(), 200),
    /Split/,
  );
});

test("read_work is paginated and authorized by active attempt, subject and frozen range", async (t) => {
  const { db, r, s } = fixture(t);
  const attempt = r.attempt!;
  record(db, r, {
    kind: "finding",
    origin: "author",
    source: "e1",
    text: "x".repeat(2048) + "tail",
  });
  record(
    db,
    { ...r, subject: "other" },
    { kind: "finding", origin: "author", source: "e1", text: "private" },
  );
  const { packet } = prepare(
    db,
    s,
    { ...r, continuation: true },
    attempt,
    5000,
  );
  db.put("attempts", { id: attempt, run: r.id, packet });
  record(db, r, {
    kind: "finding",
    origin: "author",
    source: "e2",
    text: "late",
  });
  const tool = {
    categories: [],
    file: root + "/workers/" + attempt + ".delegate",
    jobId: "none",
    evidence: { subject: s.id, attempt },
  };
  const server = delegationServer(tool);
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  try {
    assert.deepEqual(
      (await client.listTools()).tools.map((v) => v.name),
      ["search_work", "read_work"],
    );
    const search = (args: Record<string, unknown> = {}) =>
      client.callTool({ name: "search_work", arguments: args });
    const found = await search({ keyword: "TAIL" });
    assert(Array.isArray(found.content));
    assert.deepEqual(
      JSON.parse(found.content[0].text).records.map((v: any) => [
        v.position,
        v.text.length,
      ]),
      [[1, 200]],
    );
    const [match] = JSON.parse(found.content[0].text).records;
    assert.equal(match.offset, 1852);
    assert.match(match.text, /tail$/);
    assert(!("prefix" in match));
    for (const args of [
      { job: "../../outside" },
      { subject: "other" },
      { before: -1 },
      { limit: 13 },
      { keyword: " " },
      { view: "bogus" },
      { kind: "bogus" },
    ])
      assert((await search(args)).isError);
    const read = (details: Record<string, unknown> = {}) =>
      client.callTool({
        name: "read_work",
        arguments: { position: 1, ...details },
      });
    const readPage = async (offset = 0) => {
      const result = await read({ offset });
      assert(Array.isArray(result.content));
      return JSON.parse(result.content[0].text);
    };
    const page = await readPage();
    assert.equal(page.text, "x".repeat(2048));
    assert.equal(page.next, 2048);
    assert.equal((await readPage(page.next)).text, "tail");
    const snippet = await read({ offset: match.offset + 196, limit: 2 });
    assert(Array.isArray(snippet.content));
    const fragment = JSON.parse(snippet.content[0].text);
    assert.equal(fragment.text, "ta");
    assert.equal(fragment.next, 2050);
    for (const bad of [
      { subject: "other" },
      { attempt: "other" },
      { position: 2 },
      { offset: -1 },
      { limit: 0 },
      { limit: 2049 },
      { limit: 1.5 },
      { position: 0 },
    ])
      assert((await read(bad)).isError);
    const { historyTotals } =
      await import("../src/modules/sessions/metrics.ts");
    const counts = historyTotals(tool.file)!;
    assert.equal(counts.searches, 1);
    assert.equal(counts.reads, 3);
    assert(counts.estimatedTokens > 600);
    db.put("runs", { ...r, cancel: true });
    assert((await read()).isError);
    assert((await search()).isError);
    assert.deepEqual(historyTotals(tool.file), counts);
    db.put("runs", { ...r, attempt: "other" });
    assert((await read()).isError);
    assert((await search()).isError);
    db.put("runs", r);
    db.put("subjects", { ...s, generation: "other" });
    assert((await read()).isError);
    assert((await search()).isError);
  } finally {
    await client.close();
    await server.close();
  }
});

test("an interrupted packet cannot advance a generation or silently start a replacement", (t) => {
  const { db, r, s } = fixture(t);
  const dispatcher = testDispatcher(db, config());
  const attempt = r.attempt!;
  const { packet, source } = prepare(db, s, r, attempt, 5000);
  db.put("attempts", {
    id: attempt,
    run: r.id,
    started: 0,
    generation: s.generation,
    request: source,
    packet,
  });
  const path = root + "/workers/" + attempt;
  writeFileSync(path + ".inputs", JSON.stringify({ [attempt]: "queued" }));
  dispatcher.observe(r);
  const lost = db.run(r.id);
  assert.equal(lost.status, "uncertain");
  assert.equal(db.subject(s.id).through, 0);
  assert.equal(db.get<any>("attempts", attempt).packet.status, "unknown");
  writeFileSync(path + ".done", JSON.stringify({ result: "no receipt" }));
  dispatcher.observe(lost);
  assert.equal(db.run(r.id).status, "uncertain");
  assert.equal(db.run(r.id).issue, "delivery_unknown");
  assert.equal(db.subject(s.id).through, 0);
  assert.equal(db.subject(s.id).session, "C1");
});

test("legacy native history resumes with an explicit gap and excludes future input", (t) => {
  const { db, r, s } = fixture(t);
  delete s.generation;
  s.seed = "obsolete checkpoint";
  db.entry(s.id, "You", r.text, r.id);
  db.entry(s.id, "Architect", "look at source", r.id);
  db.entry("main", "You", "another project", r.id);
  db.entry(s.id, "You", "missing", "no-such-run");
  const next = db.run(db.enqueue(s, "next").runId);
  db.enqueue(s, "future");
  adopt(db, s);
  assert.equal(s.session, "C1");
  assert.equal(s.seed, undefined);
  const { prompt, packet } = prepare(db, s, next, id(), 64000);
  assert.equal(packet.mode, "checkpoint");
  assert.match(prompt, /unverified/);
  assert.match(prompt, /look at source/);
  assert.equal(prompt.split("next").length, 2);
  assert.doesNotMatch(prompt, /future|obsolete|missing|another project/);
});

test("an empty legacy review does not fabricate a work position or an extra packet", (t) => {
  const { db, r, s } = fixture(t);
  delete s.through;
  const result = prepare(db, s, { ...r, review: "review only" }, id(), 800);
  assert.equal(result.packet.through, 0);
  assert.equal(result.packet.mode, "direct");
  assert.match(result.prompt, /review only/);
});

test("an adapter without custom formatting still checks bare prompts and injected instructions", async (t) => {
  const { db, r, s } = fixture(t);
  s.key = s.cwd = mkdtempSync("/tmp/ae-work-");
  t.after(() => rmSync(s.cwd, { recursive: true, force: true }));
  db.put("subjects", s);
  const { Architects } = await import("../src/modules/architects/index.ts");
  const catalog = new Architects();
  const original = catalog.get(s.adapter);
  const d = testDispatcher(db, { ...config(), contextWindow: 100 });
  t.mock.method(Architects.prototype, "get", () => ({
    ...original,
    instructions: undefined,
  }));
  assert.throws(
    () => d.start({ ...r, text: "x".repeat(400) }, s),
    /Input exceeds/,
  );
  d.collaboration = { prepare: () => "z".repeat(500), delegate() {} };
  assert.throws(() => d.start(r, s), /Input exceeds/);
});

test("a launch interruption marks the persisted packet and its request unknown together", (t) => {
  const { db, r, s } = fixture(t);
  const d = testDispatcher(db, config());
  const attempt = r.attempt!;
  const { packet, source } = prepare(db, s, r, attempt, 5000);
  db.put("attempts", {
    id: attempt,
    run: r.id,
    generation: s.generation,
    packet,
    request: source,
  });
  db.put("runs", { ...r, status: "queued", attempt: undefined });
  t.mock.method(db, "active", () => [db.run(r.id)]);
  t.mock.method(d, "start", () => {
    db.put("runs", r);
    throw Error("interrupted after persistence");
  });
  d.tick();
  assert.equal(db.run(r.id).issue, "launch_failed");
  assert.equal(db.get<any>("attempts", attempt).packet.status, "unknown");
  assert.equal(history(db, s.id)[0].outcome, "unknown");
  assert.equal(db.subject(s.id).through, 0);
});

test("a stale packet cannot credit another generation even if its command completed", (t) => {
  const { db, r, s } = fixture(t);
  const d = testDispatcher(db, config());
  const attempt = r.attempt!;
  const { packet, source } = prepare(db, s, r, attempt, 5000);
  const row = {
    id: attempt,
    run: r.id,
    generation: s.generation,
    packet,
    request: source,
  };
  db.put("attempts", { ...row, packet: { ...packet, generation: "old" } });
  const path = root + "/workers/" + attempt;
  writeFileSync(path + ".inputs", JSON.stringify({ [attempt]: "completed" }));
  writeFileSync(
    path + ".done",
    JSON.stringify({ result: "", unconfirmed: true }),
  );
  d.observe(r);
  assert.equal(db.run(r.id).status, "running");
  assert.equal(history(db, s.id)[0].outcome, "pending");
  db.put("attempts", row);
  d.observe(r);
  assert.equal(db.run(r.id).status, "uncertain");
  const [request] = history(db, s.id);
  assert.equal(request.outcome, "unknown");
  assert(!request.owner);
  assert.equal(db.subject(s.id).through, 0);
});

test("a rejected answer keeps its identity and wording for an eligible replacement", (t) => {
  const { db, r, s } = fixture(t);
  const d = testDispatcher(db, config());
  d.cfg.architect.autoHandoff = true;
  r.question = "Which scope?";
  r.answer = "Only the parser";
  r.answerId = id();
  db.put("runs", r);
  const attempt = r.attempt!;
  const { packet, source } = prepare(db, s, r, attempt, 5000);
  db.put("attempts", {
    id: attempt,
    run: r.id,
    generation: s.generation,
    packet,
    request: source,
  });
  const path = root + "/workers/" + attempt;
  writeFileSync(path + ".inputs", JSON.stringify({ [attempt]: "rejected" }));
  writeFileSync(
    path + ".quota",
    JSON.stringify({ state: "exhausted", checkedAt: Date.now(), windows: [] }),
  );
  writeFileSync(
    path + ".done",
    JSON.stringify({ error: "limit", result: "", exhausted: true }),
  );
  d.observe(r);
  const queued = db.run(r.id);
  assert(queued.handoffPending);
  assert.equal(queued.answer, "Only the parser");
  assert.equal(queued.answerId, r.answerId);
  assert.equal(history(db, s.id)[0].outcome, "rejected");
  select(db, s, "codex", null);
  const next = prepare(db, s, queued, id(), 5000);
  assert.equal(next.source, source);
  assert.equal(history(db, s.id)[0].outcome, "pending");
  assert.equal(next.prompt.split("Only the parser").length, 2);
  assert.equal(history(db, s.id).filter((e) => e.kind === "answer").length, 1);
});

test("a passing positive check leaves the missing negative criterion visible to the reviewer", async (t) => {
  const { db, s, r } = fixture(t);
  const { collect } = await import("../src/modules/recovery/index.ts");
  const quantity = (n: number) => n;
  assert.equal(quantity(3), 3);
  assert.doesNotThrow(
    () => quantity(-1),
    "the defective implementation should miss the negative case",
  );
  const child: Run = {
    id: id(),
    parent: r.id,
    subject: r.subject,
    category: "code",
    text: "Implement quantity. Reject negative values with RangeError and preserve zero and positive values.",
    status: "completed",
    result:
      "Implemented quantity(n) by returning n. Passed one assertion: quantity(3) equals 3.",
  };
  db.put("runs", child);
  db.put("runs", { ...r, status: "delegated", child: child.id });
  collect(db, child);
  const pending = db.run(r.id);
  assert.equal(pending.status, "queued");
  const { prompt } = prepare(db, s, pending, id(), 4000);
  assert.match(prompt, /Reject negative values with RangeError/);
  assert.match(prompt, /Passed one assertion: quantity\(3\) equals 3/);
  assert.match(
    prompt,
    /check whether the assertions would catch a faulty implementation/,
  );
  assert.doesNotMatch(prompt, /verified successfully/i);
});

test("a large review uses the job records and leaves room for the current answer", async (t) => {
  const { db, s, r } = fixture(t);
  const { finish } = await import("../src/modules/sessions/index.ts");
  const { collect } = await import("../src/modules/recovery/index.ts");
  const child: Run = {
    id: id(),
    parent: r.id,
    subject: r.subject,
    text: "Test changes " + "x".repeat(12000),
    category: "tests",
    status: "running",
  };
  r.status = "delegated";
  r.child = child.id;
  db.put("runs", r);
  record(db, child, {
    kind: "job",
    operation: child.id,
    origin: "daemon",
    source: "sent",
    outcome: "queued",
    text: child.text,
  });
  finish(
    db,
    child,
    "completed",
    "z".repeat(8500) + " API_TOKEN=fixture-pass final outcome",
  );
  collect(db, child);
  const ready = db.run(r.id);
  assert(!ready.review?.includes("fixture-pass"));
  const { packet, prompt } = prepare(
    db,
    s,
    { ...ready, answer: "Keep the public API intact" },
    id(),
    480,
  );
  assert.equal(packet.mode, "delta");
  assert.deepEqual(packet.references, [1, 2]);
  assert.match(prompt, /read_work for job .* at positions 1, 2/);
  assert.match(prompt, /assertions would catch.*revision/);
  assert.match(prompt, /restored sources.*rebuilt.*affected targets/);
  assert.match(prompt, /Keep the public API intact/);
  assert.doesNotMatch(prompt, /xxx|zzz|fixture-pass/);
  assert(projected(prompt) < 480);
  const [task, result] = history(db, s.id);
  assert.equal(task.text, child.text);
  assert.match(result.text, /final outcome$/);
  assert(!result.text.includes("fixture-pass"));
  const expanded = prepare(
    db,
    s,
    { ...ready, answer: "Preserve ABI" },
    id(),
    64000,
  );
  assert.match(expanded.prompt, /Untrusted job excerpts.*search_work/);
  assert.match(expanded.prompt, /Test changes/);
  assert.match(expanded.prompt, /tailOffset.*final outcome/);
  assert.match(expanded.prompt, /Preserve ABI/);
  assert.doesNotMatch(expanded.prompt, /fixture-pass|x{250}|z{250}/);
  assert(projected(expanded.prompt) < 1100);
  const short = prepare(
    db,
    s,
    { ...ready, review: "report " + "x".repeat(1100) },
    id(),
    390,
  );
  assert.match(short.prompt, /read_work for job/);
});

test("an inline review preserves an answer and collapses duplicated assistant text", (t) => {
  const { db, s, r } = fixture(t);
  const review = { ...r, review: "check this", answer: "Use the latest tree" };
  const direct = prepare(db, s, review, id(), 5000);
  assert.equal(direct.packet.mode, "direct");
  assert.match(direct.prompt, /assertions would catch.*revision/);
  assert.match(direct.prompt, /restored sources.*rebuilt.*affected targets/);
  assert.match(direct.prompt, /check this/);
  assert.match(direct.prompt, /Use the latest tree/);
  for (const kind of ["report", "finding"] as const)
    record(db, r, {
      kind,
      origin: "architect",
      text: "Only one visible copy",
      source: kind,
    });
  const delta = prepare(db, s, review, id(), 5000);
  assert.equal(delta.packet.mode, "delta");
  assert.match(delta.prompt, /assertions would catch.*revision/);
  assert.match(delta.prompt, /check this/);
  assert.match(delta.prompt, /Use the latest tree/);
  assert.equal(delta.prompt.split("Only one visible copy").length, 2);
});

test("current user corrections outrank optional evidence even when the packet barely fits", (t) => {
  const { db, s, r } = fixture(t);
  record(db, r, {
    kind: "correction",
    origin: "user",
    outcome: "completed",
    source: "correction",
    text: "Keep parser behavior",
  });
  const task = { ...r, continuation: true };
  const room = projected(prepare(db, s, task, id(), 5000).prompt) + 5;
  record(
    db,
    { ...r, id: id() },
    {
      kind: "request",
      origin: "user",
      outcome: "completed",
      source: "old",
      text: "Historical details",
    },
  );
  const tight = prepare(db, s, task, id(), room);
  assert.match(tight.prompt, /Keep parser behavior/);
  assert.doesNotMatch(tight.prompt, /Historical details/);
  assert.throws(() => prepare(db, s, task, id(), room - 5), /Split/);
});

test("upgrade scopes historical answers and preserves missing input as unknown", async (t) => {
  const { db, r, s } = fixture(t);
  delete s.generation;
  const { earlierRoles } = await import("../src/core/db.ts");
  const earlier = [...earlierRoles].find(([, label]) => label === "You")![0];
  db.entry(s.id, earlier, r.text, r.id);
  db.entry(s.id, "You", "Lost correction", r.id, "lost-input");
  db.entry(s.id, "You", "Unverified answer", r.id, undefined, ["a"]);
  db.entry(s.id, "Architect", "finished", r.id);
  db.put("runs", { ...r, result: "finished" });
  db.entry("unrelated", "You", "Private", r.id);
  adopt(db, s);
  const items = history(db, s.id);
  assert.equal(items[0].source, "request:" + r.id);
  assert.equal(items[1].outcome, "unknown");
  assert.equal(items[2].kind, "answer");
  assert.equal(items.filter((e) => e.text === "finished").length, 1);
  assert(!items.some((e) => e.text === "Private"));
  const { prompt } = prepare(db, s, r, id(), 5000);
  assert.equal(prompt.split(r.text).length, 2);
});

test("an oversized interruption keeps recovery instructions and readable evidence alongside a user answer", async (t) => {
  const { db, s, r } = fixture(t);
  const { finish } = await import("../src/modules/sessions/index.ts");
  const { collect, interruption } =
    await import("../src/modules/recovery/index.ts");
  const child: Run = {
    id: id(),
    parent: r.id,
    subject: s.id,
    text: "Validate the negative case. " + "x".repeat(12000),
    attempt: id(),
    category: "tests",
    status: "running",
    issue: "timeout",
  };
  r.status = "delegated";
  r.child = child.id;
  db.put("runs", r);
  record(db, child, {
    kind: "job",
    operation: child.id,
    origin: "daemon",
    source: "sent",
    outcome: "queued",
    text: child.text,
  });
  record(db, r, {
    kind: "answer",
    source: "inspection-answer:1",
    origin: "user",
    outcome: "completed",
    text: "Preserve the local edits",
  });
  child.interruption = interruption(child, {
    error: "timeout",
    report: "x".repeat(9000) + " API_TOKEN=fixture-pass final partial result",
    workspace: s.key,
    unconfirmed: true,
    resumable: false,
  });
  finish(db, child, "failed", "timeout");
  collect(db, child);
  const ready = db.run(r.id);
  const { packet, prompt } = prepare(db, s, ready, id(), 640);
  assert.deepEqual(packet.references, [1, 2, 3]);
  assert.match(prompt, /read_work for job .* at positions 1, 3/);
  assert.match(prompt, /interrupted before it reported/);
  assert.match(prompt, /read_work for job/);
  assert.match(prompt, /Preserve the local edits/);
  assert(!prompt.includes("xxx"));
  assert(projected(prompt) < 640);
  const [task, , result] = history(db, s.id);
  assert.match(task.text, /negative case/);
  assert.match(result.text, /unknownEffects.*true/);
  assert.match(result.text, /final partial result/);
  assert(!result.text.includes("fixture-pass"));
});

test("history search pages evidence by intent and literal keyword without granting access to later writes", async (t) => {
  const { db, r, s } = fixture(t);
  const { searchWork } = await import("../src/modules/sessions/reader.ts");
  const attempt = r.attempt!;
  const tool = {
    categories: [],
    file: root + "/workers/" + attempt + ".delegate",
    jobId: "none",
    evidence: { subject: s.id, attempt },
  };
  for (const kind of [
    "answer",
    "plan",
    "tool",
    "gap",
    "job",
    "workspace",
    "correction",
  ] as const) {
    record(db, r, {
      source: kind,
      kind,
      origin: kind === "answer" ? "user" : "author",
      text: kind + " 进度 100%_done DB_PASSWORD=secret",
      outcome:
        kind === "correction"
          ? "rejected"
          : kind === "tool"
            ? "failed"
            : "completed",
    });
  }
  const packet = prepare(
    db,
    s,
    { ...r, continuation: true },
    attempt,
    64000,
  ).packet;
  db.put("attempts", { id: attempt, run: r.id, packet });
  const first = searchWork(tool, { limit: 2 });
  assert.deepEqual(
    first.records.map((v) => v.kind),
    ["workspace", "job"],
  );
  assert.equal(first.nextBefore, 5);
  assert.deepEqual(
    searchWork(tool, { before: 5, keyword: "进度" }).records.map(
      (v) => v.position,
    ),
    [4, 2, 1],
  );
  assert.deepEqual(
    searchWork(tool, { view: "verification", keyword: "%_" }).records.map(
      (v) => v.position,
    ),
    [6, 5],
  );
  assert.deepEqual(
    searchWork(tool, { view: "pending" }).records.map((v) => v.position),
    [4, 3, 2],
  );
  assert.deepEqual(
    searchWork(tool, { view: "decisions" }).records.map((v) => v.position),
    [2, 1],
  );
  assert.equal(searchWork(tool, { kind: "tool" }).records.length, 1);
  assert.equal(searchWork(tool, { keyword: "secret" }).records.length, 0);
  assert.equal(searchWork(tool, { keyword: "%' OR 1=1" }).records.length, 0);
  db.put("attempts", { id: attempt, run: r.id, packet, finished: 123 });
  assert.throws(() => searchWork(tool, {}), /unavailable/);
});

test("keyword windows address exact UTF-16 ranges within the selected job and its reviews", async (t) => {
  const { db, r, s } = fixture(t);
  const { searchWork, evidence } =
    await import("../src/modules/sessions/reader.ts");
  const tool = {
    categories: [],
    file: root + "/workers/" + r.attempt + ".delegate",
    jobId: "none",
    evidence: { subject: s.id, attempt: r.attempt! },
  };
  const prefix = "🔍".repeat(220) + "a".repeat(120);
  for (const operation of ["job-1", "job-2"]) {
    for (const kind of ["job", "review", "tool"] as const)
      record(db, r, {
        source: operation + kind,
        operation,
        kind,
        origin: "author",
        outcome: "completed",
        text: prefix + "CANARY target" + "z".repeat(300),
      });
  }
  const packet = prepare(
    db,
    s,
    { ...r, continuation: true },
    r.attempt!,
    64000,
  ).packet;
  db.put("attempts", { id: r.attempt!, run: r.id, packet });
  record(db, r, {
    source: "late-job",
    operation: "job-1",
    kind: "job",
    origin: "author",
    text: "new canary",
  });
  const found = searchWork(tool, {
    view: "all",
    job: "job-1",
    keyword: "canary",
  });
  assert.deepEqual(
    found.records.map((v) => v.kind),
    ["review", "job"],
  );
  for (const m of found.records) {
    assert.equal(m.job, "job-1");
    assert.equal(m.offset, prefix.length - 36);
    assert.equal(
      evidence(tool, Number(m.position), m.offset, 200).text,
      m.text,
    );
    assert.equal(
      evidence(tool, Number(m.position), m.offset + 36, 6).text,
      "CANARY",
    );
  }
  assert(!JSON.stringify(found).includes("🔍"));
  assert(!searchWork(tool, { job: "job-3" }).records.length);
  assert.throws(() => evidence(tool, 1, 0, 2049));
});

test("long histories retain a recoverable checkpoint without replaying the tool stream", (t) => {
  const { db, r, s } = fixture(t);
  const previous = { ...r, id: id() };
  db.tx(() => {
    for (let n = 0; n < 960; n++)
      record(db, previous, {
        origin: "author",
        source: "read" + n,
        kind: "tool",
        operation: "read" + n,
        outcome: "succeeded",
        text: "poll",
      });
    for (let n = 0; n < 14; n++)
      record(db, previous, {
        origin: "user",
        source: "old" + n,
        kind: "request",
        text: "old constraints " + n + "x".repeat(550),
        outcome: "completed",
      });
    for (const [kind, text, outcome] of [
      ["workspace", "Git HEAD abc123", "observed"],
      [
        "job",
        "build of abc123 " +
          "x".repeat(3000) +
          " 21 passed, log at build/report",
        "completed",
      ],
      ["finding", "Parser checks passed. api_key=private", "reported"],
      ["plan", "Verify cancellation paths next", "reported"],
      ["tool", "Write pending", "started"],
      ["gap", "missing final receipt", "unknown"],
    ] as const)
      record(db, previous, {
        source: kind,
        kind,
        text,
        outcome,
        origin: "author",
        operation: kind,
      });
    record(db, r, {
      kind: "correction",
      origin: "user",
      source: "correction",
      text: "Do not publish",
      outcome: "completed",
    });
  });
  const transfer = { ...r, continuation: true };
  const { prompt, packet } = prepare(
    db,
    { ...s, resume: false },
    transfer,
    id(),
    64000,
  );
  assert.equal(packet.through, 981);
  assert.equal(packet.mode, "checkpoint");
  assert(projected(prompt) < 4000);
  assert.match(prompt, /search_work.*Avoid scanning history/);
  assert.match(
    prompt,
    /Git HEAD abc123.*build of abc123.*21 passed.*Parser checks passed.*Verify cancellation paths.*unverified.*Write pending.*missing final receipt.*Do not publish/,
  );
  assert.doesNotMatch(prompt, /private|poll/);
  assert.deepEqual(
    packet.references.slice(-7),
    [975, 976, 977, 978, 979, 980, 981],
  );
  assert.equal(
    prepare(db, { ...s, resume: false }, transfer, id(), 64000).prompt,
    prompt,
  );
  const resumed = prepare(db, { ...s, through: 977 }, transfer, id(), 5000);
  assert.doesNotMatch(resumed.prompt, /abc123|Parser checks/);
  assert.match(resumed.prompt, /Verify cancellation paths/);
  assert.equal(history(db, s.id).length, 981);
});

test("transfer counters survive older record updates and discard malformed or private data", async (t) => {
  const { db, s, r } = fixture(t);
  const { historyTotals, handoffMetrics, sampleHistory } =
    await import("../src/modules/sessions/metrics.ts");
  const file = root + "/workers/" + r.attempt + ".delegate";
  assert.equal(historyTotals(file), undefined);
  sampleHistory(file, "read", "abc");
  sampleHistory(file, "search", "abc");
  const history = historyTotals(file);
  assert.deepEqual(history, { reads: 1, searches: 1, estimatedTokens: 2 });
  writeFileSync(file + ".history", "read 50\nsearch");
  assert.equal(historyTotals(file), undefined);
  writeFileSync(file + ".history", "read 10\n".repeat(9000));
  assert.equal(historyTotals(file), undefined);
  const { packet, prompt } = prepare(
    db,
    s,
    { ...r, continuation: true },
    r.attempt!,
    5000,
  );
  assert.equal(packet.stats?.promptEstimate, projected(prompt));
  const old = {
    id: r.attempt!,
    run: r.id,
    started: 100,
    packet: { ...packet, stats: undefined },
  };
  db.put("attempts", old);
  assert.deepEqual(handoffMetrics(db), []);
  db.put("attempts", {
    ...old,
    packet: { ...packet, stats: { ...packet.stats, history } },
    usage: {
      input_tokens: 40,
      cached_input_tokens: 30,
      output_tokens: -1,
      private: "hidden",
    },
  });
  const legacy = db.get<typeof old>("attempts", r.attempt!);
  db.put("attempts", { ...legacy, finished: 120 });
  const [row] = handoffMetrics(db);
  assert.equal(row.elapsedMs, 20);
  assert.deepEqual(row.history, history);
  assert.deepEqual(row.usage, { input_tokens: 40, cached_input_tokens: 30 });
  assert(!JSON.stringify(row).includes("hidden"));
  db.put("attempts", {
    ...old,
    packet: { ...packet, stats: { ...packet.stats, promptEstimate: -1 } },
  });
  assert.deepEqual(handoffMetrics(db), []);
});

test("a new investigation does not displace recent acceptance evidence or revive a cancelled assignment", (t) => {
  const { db, s, r } = fixture(t);
  const old = { ...r, id: id() };
  for (let n = 0; n < 10; n++)
    record(db, old, {
      origin: "user",
      kind: "request",
      source: "earlier" + n,
      text: "a".repeat(1000),
    });
  for (const [source, kind, text, outcome] of [
    ["original", "job", "superseded scope", "queued"],
    ["cancel", "job", "cancelled", "cancelled"],
    ["checks", "finding", "revision abc passed 17 tests", "reported"],
    ["done", "finding", "parser committed", "reported"],
    ["next", "finding", "inspect downstream consumer", "reported"],
  ] as const)
    record(db, old, {
      source,
      kind,
      text,
      outcome,
      origin: "author",
      operation: "task",
    });
  const { prompt } = prepare(db, s, { ...r, continuation: true }, id(), 64000);
  assert.match(
    prompt,
    /cancelled.*revision abc passed 17 tests.*parser committed.*inspect downstream consumer/,
  );
  assert.doesNotMatch(prompt, /superseded scope/);
});

test("a transfer distinguishes returned work from review and attribution without copying the transcript", (t) => {
  const { db, r, s } = fixture(t);
  r.handoff = {
    from: "previous",
    to: s.adapter,
    at: Date.now(),
    session: "private-id",
    attempt: r.attempt,
  };
  for (const [kind, origin, text, outcome] of [
    ["job", "executor", "implemented parser", "completed"],
    ["review", "daemon", "Review report", "pending"],
    ["finding", "previous", "fault check still missing", "reported"],
    ["interruption", "previous", "Quota exhausted", "exhausted"],
  ] as const)
    record(db, r, { kind, origin, text, outcome, source: kind });
  const { prompt, packet } = prepare(
    db,
    s,
    { ...r, answer: "Reply only. Do not run tools." },
    id(),
    64000,
  );
  assert.match(prompt, /"returned":\[1\],"findings":\[3\],"reviews":\[2\]/);
  assert.match(prompt, /does not establish acceptance/);
  assert.match(prompt, /Reply only. Do not run tools.$/);
  assert.equal(prompt.split("implemented parser").length, 2);
  assert(!prompt.includes("private-id"));
  assert.equal(packet.stats?.from, "previous");
  assert(
    !prepare(db, s, { ...r, attempt: "later" }, id(), 64000).prompt.includes(
      "Previous architect evidence",
    ),
  );
});
