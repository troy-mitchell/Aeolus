import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as settle } from "node:timers/promises";
import { call, consoleFixture, project } from "./console-fixture.ts";
import type { Subject } from "../src/core/db.ts";
import type { Inference } from "../src/contracts/model.ts";

const { finish } = await import("../src/modules/sessions/index.ts");
const { validTitle } = await import("../src/modules/mainstage/titles.ts");
const { prompt } = await import("../src/modules/models/native/protocol.ts");

function subject(title = "Provisional"): Subject {
  return {
    id: crypto.randomUUID(),
    title,
    adapter: "claude",
    turns: 0,
    cwd: project,
    key: project,
    resume: true,
    session: crypto.randomUUID(),
  };
}

test("provisional titles cannot leak credentials or add lines to a confirmation", async (t) => {
  const f = consoleFixture(t, ({ text }, exchangeId) =>
    call("dispatch_to_subject", {
      exchangeId,
      newTopic: {
        title: text.startsWith("Start")
          ? "Review\npassword=sample\u202E end"
          : "\u202E",
        cwd: project,
      },
    }),
  );
  const first = await f.ask("Start in " + project);
  assert.equal(f.db.subject(first.subject!).title, "Review password=*** end");
  const empty = await f.ask("Open " + project);
  assert.equal(f.db.subject(empty.subject!).title, "New conversation");
});

test("automatic naming samples one goal and result without blocking dispatch or repeating", async (t) => {
  const gate = Promise.withResolvers<Inference>();
  const f = consoleFixture(t, (request, exchangeId) => {
    if (request.kind === "title") return gate.promise;
    if (request.text === "General question") return { text: "Direct reply" };
    return call("dispatch_to_subject", {
      exchangeId,
      newTopic: { title: "Provisional", cwd: project },
    });
  });
  const first = await f.ask(
    "Inspect " + project + " API_TOKEN=test-secret " + "r".repeat(800),
  );
  const s = f.db.subject(first.subject!);
  assert.equal(s.naming, "awaiting");
  const run = f.db.run(first.run!);
  finish(f.db, run, "failed", "failed run");
  f.stage.tick();
  assert.equal(f.requests.length, 1);
  const child = { ...run, id: "child", parent: run.id };
  finish(f.db, child, "completed", "child result");
  f.stage.tick();
  assert.equal(f.requests.length, 1);
  const second = f.db.enqueue(s, "New task", true);
  const r = f.db.run(second.runId);
  finish(f.db, r, "completed", "Visible result " + "b".repeat(800));
  // Settlement can store an earlier reply after the final report.
  f.db.entry(s.id, { role: "Architect", at: 1 }, "Late reply", r.id);
  f.stage.tick();
  f.stage.tick();
  assert.equal((await f.ask("General question")).kind, "direct");
  const titles = f.requests.filter((req) => req.kind === "title");
  assert.equal(titles.length, 1);
  const [title] = titles;
  assert.deepEqual(title.tools, []);
  assert.equal(title.history, "");
  assert(title.text.length < 1050);
  assert.match(title.text, /Inspect/);
  assert.match(title.text, /Visible result/);
  assert.doesNotMatch(
    title.text,
    /test-secret|failed run|child result|General question|Late reply/,
  );
  assert.match(prompt(title).system, /title as a direct answer/);
  assert.equal(f.db.subject(s.id).naming, "running");
  const nextSession = crypto.randomUUID();
  f.db.put("subjects", { ...f.db.subject(s.id), session: nextSession });
  gate.resolve({ text: "Parser analysis" });
  await settle();
  const updated = f.db.subject(s.id);
  assert.equal(updated.title, "Parser analysis");
  assert.equal(updated.session, nextSession);
  assert.equal(updated.naming, "generated");
  assert.equal(
    f.db.snapshot().entries.find((e) => e.subject === "main" && e.run === r.id)!
      .role,
    updated.title,
  );
  f.restart();
  const next = f.db.enqueue(updated, "More");
  finish(f.db, f.db.run(next.runId), "completed", "Later report");
  f.stage.tick();
  assert.equal(f.requests.filter((r) => r.kind === "title").length, 1);
});

test("explicit title changes win over late automatic and requested suggestions", async (t) => {
  const gates = [
    Promise.withResolvers<Inference>(),
    Promise.withResolvers<Inference>(),
  ];
  const s = subject();
  s.naming = "ready";
  let n = 0;
  const f = consoleFixture(t, (request, exchangeId) => {
    if (request.kind === "title")
      return gates[n++]?.promise ?? { text: "New label" };
    const title = request.text.split(" to ")[1];
    return call("manage_subject", {
      exchangeId,
      subjectId: s.id,
      operation: title ? "rename" : "regenerate",
      title,
    });
  });
  f.db.create(s);
  f.db.entry(s.id, "You", "Title sample");
  f.stage.tick();
  await settle();
  assert.equal(n, 1);
  const regeneration = f.stage.accept("Regenerate the title for " + s.title);
  f.stage.tick();
  await settle();
  assert.equal(n, 2);
  const manual = await f.ask("Rename " + s.title + " to My work");
  assert.equal(manual.kind, "managed", manual.answer);
  assert.equal(manual.subject, s.id);
  gates[0].resolve({ text: "Automatic" });
  gates[1].resolve({ text: "Requested" });
  assert.equal((await f.done(regeneration.exchangeId)).kind, "failed");
  await settle();
  assert.equal(f.db.subject(s.id).title, "My work");
  assert.equal(f.db.subject(s.id).naming, "manual");
  f.restart();
  const accepted = await f.ask("Regenerate this title");
  assert.equal(accepted.kind, "managed", accepted.answer);
  assert.equal(f.db.subject(s.id).title, "New label");
  assert.equal(f.db.subject(s.id).session, s.session);
  assert.equal(
    f.db.snapshot().entries.filter((e) => e.subject === s.id).length,
    1,
  );
  assert.deepEqual(f.db.snapshot().runs, []);
});

test("ambiguous titles require the selected identity even if the model offers one", async (t) => {
  const a = subject("Shared"),
    b = subject("Shared");
  const f = consoleFixture(t, (req, exchangeId) =>
    call("manage_subject", {
      exchangeId,
      subjectId: req.text.includes("unknown") ? "unknown" : a.id,
      operation: "rename",
      title: "Notes",
    }),
  );
  f.db.create(a);
  f.db.create(b);
  const q = await f.ask("Rename Shared to Notes");
  assert.equal(q.kind, "choose", q.answer);
  const item = f.db.snapshot().inbox[0];
  assert.equal(item.form?.choices.length, 2);
  assert.throws(() => f.answer(item, { decision: "approve" }), /Select/);
  const receipt = f.answer(item, { choices: [1] });
  const selected = await f.done(receipt.exchangeId!);
  assert.equal(selected.subject, b.id);
  assert.equal(f.db.subject(a.id).title, "Shared");
  assert.equal(f.db.subject(b.id).title, "Notes");
  assert.equal(f.requests.length, 1);
  assert.equal((await f.ask("Rename " + a.id + " to Notes")).subject, a.id);
  assert.equal(
    (await f.ask("Rename an unknown subject to Notes")).kind,
    "failed",
  );
  assert.equal((await f.ask("Rename this to a different name")).kind, "failed");
});

test("a failed or interrupted automatic title never starts a retry or a historical backfill", async (t) => {
  const f = consoleFixture(t, async (r) => {
    if (r.text.includes("Busy")) return new Promise<never>(() => {});
    if (r.text.includes("Invalid")) return call("subject_list", {});
    throw Error("Unavailable");
  });
  const historical = subject();
  f.db.create(historical);
  f.db.entry(historical.id, "You", "Old conversation");
  f.stage.tick();
  assert.equal(f.requests.length, 0);
  for (const goal of ["Invalid", "Unavailable", "Busy"]) {
    const s = subject();
    s.naming = "ready";
    f.db.create(s);
    f.db.entry(s.id, "You", goal);
    f.stage.tick();
    await settle();
    if (goal === "Busy") {
      assert.equal(f.db.subject(s.id).naming, "running");
      f.restart();
      await settle();
    }
    assert.equal(f.db.subject(s.id).naming, "failed");
    assert.equal(f.db.subject(s.id).title, s.title);
    f.stage.tick();
  }
  assert.equal(f.requests.length, 3);
  assert(f.requests.at(-1)!.signal.aborted);
  const empty = subject();
  f.db.create({ ...empty, naming: "ready" });
  f.stage.tick();
  await settle();
  assert.equal(f.db.subject(empty.id).naming, "failed");
  f.cfg.models!.fast!.contextWindow = 100;
  f.db.put("subjects", { ...historical, naming: "ready" });
  f.stage.tick();
  await settle();
  assert.equal(f.db.subject(historical.id).naming, "failed");
  assert.equal(f.requests.length, 3);
  for (const bad of [
    "",
    " title",
    "a".repeat(81),
    "two\nlines",
    "password=sample",
    "a\u202Eb",
  ])
    assert(!validTitle(bad));
});

test("rename and regenerate require an eligible target, a bounded choice list and valid fields", async (t) => {
  const f = consoleFixture(t, (req, exchangeId) =>
    call("manage_subject", {
      exchangeId,
      operation: req.text.includes("extra") ? "regenerate" : "rename",
      title: "Label",
    }),
  );
  assert.equal((await f.ask("Rename to Label")).kind, "status");
  for (let i = 0; i < 13; i++) f.db.create(subject());
  assert.match((await f.ask("Rename to Label")).answer!, /Narrow/);
  assert.match((await f.ask("Regenerate extra Label")).answer!, /exact/);
  const other = subject("Release");
  other.cwd = project + "/other";
  f.db.create(other);
  assert.equal(
    (await f.ask("Rename /unknown/project to Label")).kind,
    "failed",
  );
  assert.equal(
    (await f.ask("Rename Release in " + project + " to Label")).kind,
    "failed",
  );
  assert.equal(
    (await f.ask("Rename " + other.cwd + " to Label")).subject,
    other.id,
  );
});

test("an explicit home-relative directory scopes a title change without touching the checkout", async (t) => {
  const { homedir } = await import("node:os");
  const f = consoleFixture(t, (_, exchangeId) =>
    call("manage_subject", {
      exchangeId,
      operation: "rename",
      title: "Client",
    }),
  );
  const s = { ...subject(), cwd: homedir() + "/project" };
  f.db.create(s);
  f.db.create(subject());
  assert.equal(
    (await f.ask("Rename the subject in ~/project to Client")).subject,
    s.id,
  );
  assert.equal(f.db.subject(s.id).title, "Client");
});
