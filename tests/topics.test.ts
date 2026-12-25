import { consoleFixture, project } from "./console-fixture.ts";
import { TopicLedger } from "../src/modules/topics/ledger.ts";
import { attach } from "../src/modules/sessions/external.ts";
import type { Subject } from "../src/core/db.ts";
import { randomUUID } from "node:crypto";

import assert from "node:assert/strict";
import { test } from "node:test";
import { append, describe, prose } from "../src/modules/topics/memory.ts";

test("a subject retains its initial goal and distinct earlier topics after a detour", () => {
  const initial = describe("one", "Design", "/private/projects/workshop");
  assert.equal(initial.project.text, "workshop");
  const first = append(initial, [
    { role: "request", text: "Choose a hinge" },
    { role: "reply", text: "The bracket fits" },
  ]);
  const next = append(first, [
    { role: "request", text: "Test the new temperature sensor" },
    { role: "reply", text: "Calibration is pending" },
    { role: "request", text: "Add a dashboard" },
  ]);
  assert.equal(first.history.length, 2);
  assert.equal(next.history.length, 5);
  assert.equal(next.history[1], first.reply);
  assert.equal(next.goal, first.request);
  assert.equal(next.request?.text, "Add a dashboard");
  assert.equal(next.reply?.text, "Calibration is pending");
  assert.equal(append(next, [{ role: "request", text: "   " }]), next);
});

test("redact before splitting long messages and keep evidence from the middle and tail", () => {
  const text =
    "valve ".repeat(35) + "levitation " + "sensor ".repeat(50) + "ultraviolet";
  const m = append(describe("a", "App", "/apps/demo"), [
    { role: "reply", text: text + " \n" + "🌕".repeat(250) },
  ]);
  assert.equal(m.goal, undefined);
  assert(m.history.length >= 4);
  assert(
    m.history.every((p) => p.text.isWellFormed() && [...p.text].length <= 192),
  );
  assert(m.history.some((p) => p.text.includes("levitation")));
  assert(m.history.some((p) => p.text.includes("ultraviolet")));
  assert.equal(
    prose(
      [
        "Topic",
        '<context-data kind="refs">private</context-data>',
        "https://example.test/private ~/private /tmp/private",
        "95651b24-1416-4c04-8910-bec0249fe840",
        "private@example.test",
        "api_key=not-a-real-secret",
        "[redacted]",
        "```\nprivate\n```",
        "-----BEGIN PRIVATE KEY----- " + "MIIEvQIBADANBgkq".repeat(3),
      ].join(" "),
    ),
    "Topic",
  );
});

function subject(title: string): Subject {
  return {
    title,
    cwd: project,
    key: project,
    id: randomUUID(),
    session: randomUUID(),
    resume: true,
    adapter: "claude",
    turns: 0,
  };
}

test("project inputs, direct replies and confirmed adoption share one incremental source", (t) => {
  const f = consoleFixture(t, () => {
    throw Error("Unexpected inference");
  });
  const ledger = new TopicLedger(f.db);
  const first = subject("Dimensions");
  f.db.create(first);
  const { runId } = f.db.enqueue(first, "Change the diameter", true);
  const snapshot = () => ledger.snapshot(f.db.all<Subject>("subjects"));
  const [one] = snapshot();
  assert.equal(one.request?.text, "Change the diameter");
  assert.equal(snapshot()[0], one);
  f.db.entry("main", "Architect", "Console copy", runId);
  f.db.entry(first.id, "Architect", "Measurement recorded", runId);
  f.db.entry(first.id, "Needs review", "Uncertain delivery", runId);
  const child = { ...f.db.run(runId), id: randomUUID(), parent: runId };
  f.db.put("runs", { ...child, status: "completed" });
  f.db.entry(first.id, "Architect", "Delegated result", child.id);
  f.db.entry(first.id, "You", "Delegated input", child.id);
  f.db.entry(first.id, "Tool", "Private output", runId);
  f.db.entry(first.id, "You", "Calibrate the valve", runId, "input");
  f.db.entry(first.id, "Architect", "Valve calibrated", runId);
  const [two] = snapshot();
  assert.deepEqual(
    two.history.map((m) => m.text),
    [
      "Change the diameter",
      "Measurement recorded",
      "Calibrate the valve",
      "Valve calibrated",
    ],
  );
  assert.equal(one.history.length, 1);
  assert.equal(two.history[0], one.history[0]);
  const run = f.db.run(runId);
  f.db.put("runs", { ...run, status: "completed" });
  const native = subject("Imported design");
  f.db.tx(() =>
    attach(f.db, f.cfg, {
      candidate: {
        id: native.session,
        adapter: native.adapter,
        profile: "sample",
        cwd: project,
        key: project,
        title: native.title,
        revision: "one",
        updatedAt: 1,
      },
      messages: [
        { role: "user", text: "Try an adjustable hinge" },
        { role: "assistant", text: "The panel folds" },
      ],
    }),
  );
  const [again, adopted] = snapshot();
  assert.equal(again, two);
  assert.equal(adopted.goal?.text, "Try an adjustable hinge");
  assert.equal(adopted.reply?.text, "The panel folds");
  assert(!JSON.stringify(adopted).includes(native.session));
  assert.equal(f.requests.length, 0);
});

test("restart and a console reset rebuild only current subject history", (t) => {
  const f = consoleFixture(t, () => ({ text: "unused" }));
  const s = subject("Archive");
  f.db.create(s);
  f.db.entry(s.id, "You", "Calibrate valves");
  const ledger = new TopicLedger(f.db);
  const [before] = ledger.snapshot([s]);
  assert.throws(
    () =>
      f.db.tx(() => {
        f.db.entry(s.id, "You", "Rolled back");
        ledger.snapshot([s]);
      }),
    /uncommitted/,
  );
  assert.equal(ledger.snapshot([s])[0], before);
  f.db.entry("main", "You", "Unrelated context");
  f.db.db.exec(`DELETE FROM entries WHERE json_extract(body,'$.subject')='main';
    DELETE FROM exchanges; UPDATE main_summary SET summary='';`);
  f.restart();
  const reader = new TopicLedger(f.db);
  const [fresh] = reader.snapshot([s]);
  assert.deepEqual(fresh, before);
  assert.deepEqual(reader.snapshot([{ ...s, removing: "review" }]), []);
  assert.deepEqual(reader.snapshot([{ ...s, detached: true }]), []);
  const [restored] = reader.snapshot([s]);
  assert.deepEqual(restored, fresh);
  assert.notEqual(restored, fresh);
  const [renamed] = reader.snapshot([{ ...s, title: "Pressure sensors" }]);
  assert.equal(renamed.title.text, "Pressure sensors");
  assert.equal(renamed.history, restored.history);
  assert.deepEqual(reader.snapshot([]), []);
});
