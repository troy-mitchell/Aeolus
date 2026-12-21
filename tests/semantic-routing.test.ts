import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import { call, consoleFixture, project } from "./console-fixture.ts";
import type { Subject, Exchange, Store } from "../src/core/db.ts";
import type { ModelRequest } from "../src/contracts/model.ts";
import { finish } from "../src/modules/sessions/index.ts";

type Fixture = ReturnType<typeof consoleFixture>;
function create(db: Store, title: string, text: string, cwd = project) {
  const s: Subject = {
    id: randomUUID(),
    session: randomUUID(),
    cwd,
    key: cwd,
    adapter: "claude",
    title,
    turns: 1,
    resume: true,
  };
  db.create(s);
  db.entry(s.id, "You", text);
  return s;
}

function routed(f: Fixture, subject: Subject, text: string) {
  const { exchangeId } = f.stage.accept(text);
  f.stage.save(f.db.get<Exchange>("exchanges", exchangeId), {
    kind: "dispatch",
    subject: subject.id,
  });
}

type Candidate = {
  subjectId: string;
  title: string;
  terms?: string[];
  project?: string;
  workspaceMatch?: boolean;
  topicMatch?: boolean;
};
const hints = (input: ModelRequest) =>
  JSON.parse(input.history.split("\n").at(-1)!) as {
    candidates: Candidate[];
    recentSubjectIds?: string[];
    questions?: { questionId: string }[];
    focus?: string;
  };
const resume = (exchangeId: string, subjectId: string) =>
  call("dispatch_to_subject", { exchangeId, subjectId });

test("a topic beyond the most recent turns can resume from a direct subject discussion after a restart", async (t) => {
  const f = consoleFixture(t, (input, id) => {
    const snapshot = hints(input);
    const match = snapshot.candidates.find((c) =>
      c.terms?.includes("notification"),
    );
    return match
      ? resume(id, match.subjectId)
      : call("clarify_target", { exchangeId: id, field: "subject" });
  });
  const subject = create(f.db, "Previous design", "Review the tablet layout");
  routed(f, subject, "Review the tablet layout");
  // The direct discussion goes through normal new-work admission.
  // Supply the local prerequisite independently of installed model CLIs.
  const original = process.env.PATH;
  writeFileSync(f.cfg.dir + "/claude", "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  process.env.PATH = f.cfg.dir;
  t.after(() => {
    if (original === undefined) delete process.env.PATH;
    else process.env.PATH = original;
  });
  const direct = "Fix duplicate notification delivery after retries";
  const { runId } = f.dispatcher.action(
    "/v1/subjects/" + subject.id + "/send",
    { text: direct },
  );
  finish(
    f.db,
    f.db.run(runId!),
    "completed",
    "The message receipt now survives restarts",
  );
  for (let i = 0; i < 18; i++) {
    const other = create(f.db, "Article " + i, "Proofread the workshop manual");
    routed(f, other, "Proofread document " + i);
  }
  f.restart();
  const text = "The alerts are still being sent twice";
  const result = await f.ask(text);
  assert.equal(result.subject, subject.id, result.answer);
  assert.equal(f.db.run(result.run!).text, text);
  const input = f.requests.at(-1)!;
  const snapshot = hints(input);
  assert.notEqual(snapshot.focus, subject.id);
  assert(!snapshot.recentSubjectIds?.includes(subject.id));
  assert(!input.history.includes(direct));
  assert(!input.history.includes(subject.session));
  assert(!input.history.includes(project));
  assert.equal(f.requests.length, 1);
  assert.equal(f.db.subject(subject.id).session, subject.session);
});

test("an architect result inside a subject is searchable after clearing the console", async (t) => {
  const f = consoleFixture(t, (req, id) =>
    resume(id, hints(req).candidates[0].subjectId),
  );
  const first = create(f.db, "Drawings", "Plot a panel");
  const other = create(f.db, "Drawings", "Design the wiring");
  routed(f, other, "Check the wiring");
  const reply =
    "Install the QXM391 accelerometer in /private/plans. api_key=example-only";
  f.db.entry(first.id, "Architect", reply);
  f.db.db.exec(`DELETE FROM exchanges;
    DELETE FROM entries WHERE json_extract(body,'$.subject')='main';
    UPDATE main_summary SET summary='',through=0,eventThrough=0;`);
  f.restart();
  const x = await f.ask("Inspect the QXM391 after calibration.");
  assert.equal(x.subject, first.id, x.answer);
  const req = f.requests[0];
  assert(!hints(req).focus);
  assert.doesNotMatch(
    req.history,
    /private|plans|example-only|Install the|api_key|Check the wiring/,
  );
  assert.equal(f.db.run(x.run!).text, x.text);
});

test("search ranks within the named directory before truncating a long same-project list", async (t) => {
  const f = consoleFixture(t, (req, id) =>
    resume(id, hints(req).candidates[0].subjectId),
  );
  for (let i = 0; i < 40; i++)
    create(f.db, "Plan " + i, "Calculate the pulley ratio");
  const target = create(f.db, "Layout", "Calibrate the oscillator");
  const other = create(
    f.db,
    "Unrelated",
    "Test the oscillator again",
    "/elsewhere",
  );
  const x = await f.ask("Test the oscillator again in " + project);
  assert.equal(x.subject, target.id, x.answer);
  const list = hints(f.requests[0]).candidates;
  assert(list.length <= 6);
  assert(!list.some((t) => t.subjectId === other.id));
  assert(!f.requests[0].history.includes("/elsewhere"));
  assert.equal(f.db.run(x.run!).text, x.text);
});

for (const location of [project, "~/project"]) {
  test(
    "a shared directory keeps adjacent topic text for " + location,
    async (t) => {
      const home = process.env.HOME;
      process.env.HOME = dirname(project);
      t.after(() => {
        if (home === undefined) delete process.env.HOME;
        else process.env.HOME = home;
      });
      const f = consoleFixture(t, (req, id) => {
        const target = hints(req).candidates[0];
        return target
          ? resume(id, target.subjectId)
          : call("clarify_target", { exchangeId: id, field: "subject" });
      });
      for (let i = 0; i < 16; i++)
        create(f.db, "Plan " + i, "Compare bicycle frames");
      const target = create(f.db, "Calibration", "Check the QXR-793 actuator");
      const query = location + ":QXR-793";
      const x = await f.ask(query);
      assert.equal(x.subject, target.id, x.answer);
      assert.equal(f.db.run(x.run!).text, query);
    },
  );
}

test("matching topics offer an addressed choice, sending the request only to the selected subject", async (t) => {
  const f = consoleFixture(t, (_req, id) =>
    call("clarify_target", { exchangeId: id, field: "subject" }),
  );
  const a = create(f.db, "Northern plant", "Check pump pressure readings");
  const b = create(f.db, "Southern plant", "Check pump pressure readings");
  for (let i = 0; i < 20; i++)
    create(f.db, "Archive " + i, "Compare the typefaces");
  const original = await f.ask("Update the pump pressure readings");
  assert.equal(original.clarify, "subject");
  assert.deepEqual(new Set(original.candidates), new Set([a.id, b.id]));
  assert.equal(f.db.active().length, 0);
  const item = f.db.pendingNotices().find((i) => i.source === original.id)!;
  const pick = original.candidates!.indexOf(b.id);
  const sent = await f.done(f.answer(item, { choices: [pick] }).exchangeId!);
  assert.equal(sent.subject, b.id, sent.answer);
  assert.equal(f.db.run(sent.run!).text, original.text);
  assert.throws(() => f.answer(item, { choices: [pick] }));
  assert.equal(f.db.active().length, 1);
  assert.equal(f.requests.length, 1);
});

test("a model cannot substitute another valid ID outside its snapshot or smuggle topic terms into a task", async (t) => {
  let target: string;
  const f = consoleFixture(t, (_req, id) =>
    call("dispatch_to_subject", {
      exchangeId: id,
      subjectId: target,
      refs: ["unsolicited note"],
    }),
  );
  const a = create(f.db, "Telemetry", "Verify the hygrometer readings");
  const b = create(f.db, "Accounting", "Reconcile invoices");
  target = b.id;
  const first = await f.ask(a.id + " check hygrometer readings");
  assert.equal(first.clarify, "subject");
  assert.equal(f.db.active().length, 0);
  target = a.id;
  const second = await f.ask("Continue checking the hygrometer readings");
  assert.equal(f.db.run(second.run!).text, second.text);
});

test("a late model response cannot resume a subject after a rename or visibility change", async (t) => {
  const gates = [0, 1, 2].map(() => ({
    entered: Promise.withResolvers<string>(),
    release: Promise.withResolvers<void>(),
  }));
  let i = 0;
  const f = consoleFixture(t, async (req, id) => {
    const gate = gates[i++];
    const target = hints(req).candidates[0]?.subjectId;
    gate.entered.resolve(target);
    await gate.release.promise;
    return resume(id, target);
  });
  const s = create(f.db, "Forecasts", "Adjust the barometer");
  for (const [index, change] of [
    { titleRevision: "updated" },
    { detached: true },
    { removing: "pending" },
  ].entries()) {
    f.db.put("subjects", s);
    const work = f.ask("Calibrate the barometer");
    const gate = gates[index];
    const target = await gate.entered.promise;
    f.db.put("subjects", { ...s, ...change });
    gate.release.resolve();
    assert.equal(target, s.id);
    assert.equal((await work).kind, "failed");
  }
  assert.equal(f.db.active().length, 0);
});

test("a clarification cannot publish a choice detached while the model was deciding", async (t) => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const f = consoleFixture(t, async (_req, id) => {
    entered.resolve();
    await release.promise;
    return call("clarify_target", { exchangeId: id, field: "subject" });
  });
  const old = create(f.db, "Northern", "Repair the weather stations");
  create(f.db, "Southern", "Repair the weather stations");
  const pending = f.ask("Continue repairing the weather stations");
  await entered.promise;
  f.db.put("subjects", { ...old, detached: true });
  release.resolve();
  const x = await pending;
  assert.equal(x.kind, "failed");
  assert(!x.candidates);
  assert(!f.db.pendingNotices().some((i) => i.form));
  assert.equal(f.db.active().length, 0);
});

test("a busy console can ask for more information and recover the original task from the addressed reply", async (t) => {
  const initial = "Proceed.",
    reply = "It is the QXF391 transducer.";
  const f = consoleFixture(t, (req, id) => {
    if (req.text === initial)
      return call("clarify_target", { exchangeId: id, field: "subject" });
    return resume(id, hints(req).candidates[0].subjectId);
  });
  const wanted = create(f.db, "System check", "Repair the QXF391 transducer.");
  for (let n = 0; n < 24; n++)
    create(f.db, "Recent " + n, "Outline the flight manual");
  const q = await f.ask(initial);
  assert.equal(q.kind, "ask");
  assert.equal(f.db.active().length, 0);
  const notice = f.db.pendingNotices().find((i) => i.source === q.id)!;
  const unrelated = create(f.db, "Later task", "Update the catalog");
  routed(f, unrelated, "Update the catalog");
  const x = await f.done(f.answer(notice, { text: reply }).exchangeId!);
  assert.equal(x.subject, wanted.id, x.answer);
  assert.equal(f.db.run(x.run!).text, initial + "\n" + reply);
  assert.equal(f.requests.length, 2);
  assert.equal(f.db.active().length, 1);
});

test("a warmed search follows direct messages, renames, detachment, restoration and removal", async (t) => {
  const f = consoleFixture(t, (req, id) => {
    const [command] = req.text.split(" ");
    if (command === "Find") return { text: "Search complete" };
    return call("manage_subject", {
      exchangeId: id,
      operation: command.toLowerCase(),
      title: command === "Rename" ? "Turbines" : undefined,
    });
  });
  const s = create(f.db, "Pumps", "Review the fuel supply");
  const find = async (query: string) => {
    const x = await f.ask("Find " + query);
    assert.equal(x.kind, "direct", x.answer);
    return hints(f.requests.at(-1)!).candidates.find(
      (c) => c.subjectId === s.id,
    );
  };
  const confirm = async (text: string) => {
    const p = await f.ask(text);
    assert.equal(p.kind, "confirm", p.answer);
    const notice = f.db.pendingNotices().find((i) => i.source === p.id)!;
    const result = await f.done(
      f.answer(notice, { decision: "approve" }).exchangeId!,
    );
    assert.equal(result.kind, "managed", result.answer);
  };
  const term = "QVX419";
  assert.equal((await find("fuel supply"))?.title, "Pumps");
  f.db.entry(s.id, "Architect", "Check the QVX419 intake manifold");
  assert((await find(term))?.terms?.includes("qvx419"));
  assert.equal((await f.ask("Rename Pumps to Turbines")).kind, "managed");
  assert.equal((await find(term))?.title, "Turbines");
  await confirm("Detach Turbines");
  assert.equal(await find(term), undefined);
  f.restart();
  assert.equal(await find(term), undefined);
  await confirm("Restore Turbines");
  assert.equal((await find(term))?.title, "Turbines");
  await confirm("Delete Turbines");
  assert.equal(await find(term), undefined);
  f.restart();
  assert.equal(await find(term), undefined);
  assert.equal(f.db.active().length, 0);
});

test("tight context drops optional evidence and never authorizes an omitted subject", async (t) => {
  const f = consoleFixture(t, () => {
    throw Error("Unexpected model call");
  });
  const { Router } = await import("../src/modules/mainstage/router.ts");
  const { estimate } = await import("../src/modules/mainstage/context.ts");
  const target = create(f.db, "Job", "Analyze the vibration");
  const another = create(f.db, "Other", "Perform calibration");
  const omitted = create(f.db, "Draft", "Update the manual");
  const x = f.db.get<Exchange>(
    "exchanges",
    f.stage.accept("Investigate the noise").exchangeId,
  );
  const router = new Router(f.db, x);
  const first = { subjectId: target.id, terms: [] };
  const room = estimate(router.hints([first]));
  const view = router.hints(
    [
      { ...first, terms: ["frequency", "vibration"] },
      { subjectId: another.id, terms: ["calibration"] },
    ],
    room,
  );
  assert(estimate(view) <= room);
  assert.deepEqual(JSON.parse(view).candidates, [
    { subjectId: target.id, title: target.title },
  ]);
  for (const id of [another.id, omitted.id]) {
    const dispatch = router.resolve({
      name: "dispatch_to_subject",
      exchangeId: x.id,
      subjectId: id,
    });
    assert.equal(dispatch.kind, "clarify");
  }
  assert.equal(
    router.resolve({
      name: "dispatch_to_subject",
      exchangeId: x.id,
      subjectId: target.id,
    }).kind,
    "dispatch",
  );
  f.db.put("subjects", { ...target, titleRevision: "new" });
  assert.throws(() => router.checkCandidates(), /changed/);
  assert.equal(JSON.parse(router.hints([first], 0)).candidates.length, 0);
  router.checkCandidates();
  assert.equal(f.db.active().length, 0);
});

test("a named project and a relevant subject within it survive older, unrelated focus", async (t) => {
  const f = consoleFixture(t, (req, id) =>
    resume(id, hints(req).candidates[0].subjectId),
  );
  const other = create(f.db, "Inspection", "Repair the fan belt", "/elsewhere");
  routed(f, other, "Inspect the fan belt");
  const target = create(f.db, "Inspection", "Repair the fan belt");
  create(f.db, "Test", "Check the radiator");
  const x = await f.ask("Recheck the fan belt in project");
  assert.equal(x.subject, target.id, x.answer);
  const view = hints(f.requests[0]);
  assert.equal(view.candidates[0].project, "project");
  assert(!view.candidates.find((c) => c.subjectId === other.id)?.project);
});

test("a bare directory with many conversations asks for a topic without choosing by insertion order", async (t) => {
  const f = consoleFixture(t, (req, id) => {
    const view = hints(req);
    return req.text === project
      ? call("clarify_target", { exchangeId: id, field: "subject" })
      : resume(id, view.candidates[0].subjectId);
  });
  for (let n = 0; n < 22; n++)
    create(f.db, "Detour " + n, "Check the monthly report");
  const target = create(f.db, "Trial", "Measure the QXR-793 actuator");
  const initial = await f.ask(project);
  assert.deepEqual(hints(f.requests[0]).candidates, []);
  assert.equal(initial.kind, "ask", initial.answer);
  const notice = f.db.pendingNotices().find((i) => i.source === initial.id)!;
  const reply = "Check the QXR-793 actuator again";
  const x = await f.done(f.answer(notice, { text: reply }).exchangeId!);
  assert.equal(x.subject, target.id, x.answer);
  assert.equal(f.db.active().length, 1);
  assert.equal(f.db.run(x.run!).text, project + "\n" + reply);
});

test("a topic or shared directory does not expose another subject's pending question", async (t) => {
  const f = consoleFixture(t, () => ({ text: "ok" }));
  const wanted = create(f.db, "Measurements", "Calibrate the anemometer");
  create(f.db, "Observations", "Check the ventilation");
  const { runId } = f.db.enqueue(wanted, "Inspect the wind readings");
  const r = f.db.run(runId);
  f.db.put("runs", {
    ...r,
    status: "waiting",
    question: "Which calibration file?",
    questionId: randomUUID(),
  });
  for (const query of [
    "Calibrate the anemometer again",
    "Recheck the anemometer in " + project,
    "Revisit Measurements",
  ]) {
    await f.ask(query);
    const view = hints(f.requests.at(-1)!);
    assert(view.candidates.some((c) => c.subjectId === wanted.id));
    assert.equal(view.questions?.length, query.includes(wanted.title) ? 1 : 0);
  }
  assert.equal(f.db.run(runId).status, "waiting");
});

test("recent IDs yield to the prompt limit and hidden IDs cannot fill an empty slot", async (t) => {
  const f = consoleFixture(t, () => ({ text: "ok" }));
  const { Router } = await import("../src/modules/mainstage/router.ts");
  const first = create(f.db, "One", "An earlier topic");
  const second = create(f.db, "Two", "Other work");
  routed(f, first, "Work on the first");
  routed(f, second, "Work on the second");
  const x = f.db.get<Exchange>(
    "exchanges",
    f.stage.accept("Proceed").exchangeId,
  );
  const router = new Router(f.db, x);
  const unknown = randomUUID();
  const room = JSON.parse(
    router.hints([{ subjectId: unknown, terms: ["hidden"] }], 0),
  );
  assert.deepEqual(room.candidates, []);
  assert.equal(room.focus, second.id);
  assert.equal(room.recentSubjectIds, undefined);
  assert.equal(
    router.resolve({
      name: "dispatch_to_subject",
      subjectId: first.id,
      exchangeId: x.id,
    }).kind,
    "clarify",
  );
});

test("a missing menu entry keeps its position without disclosing the hidden identifier", async (t) => {
  const f = consoleFixture(t, () => ({ text: "ok" }));
  const hidden = create(f.db, "Service", "Inspect the indoor unit");
  const other = create(f.db, "Reserve", "Inspect the backup unit");
  const key = f.stage.accept("Which unit needs a repair?").exchangeId;
  f.stage.save(f.db.get<Exchange>("exchanges", key), {
    kind: "clarify",
    clarify: "subject",
    answer: "Which unit?",
    candidates: [hidden.id, other.id],
    sources: [key],
  });
  // Simulate a restored ledger with an older menu and a hidden subject.
  f.db.put("subjects", { ...hidden, detached: true });
  await f.ask("Explain the second choice");
  const view = JSON.parse(f.requests.at(-1)!.history.split("\n").at(-1)!);
  assert.deepEqual(view.clarification.choices, [null, other.id]);
  assert(!JSON.stringify(view).includes(hidden.id));
  assert.equal(f.db.active().length, 0);
});

test("a log path cannot hide an older discussion after the console is cleared", async (t) => {
  const f = consoleFixture(t, (req, exchangeId) => {
    const choice = hints(req).candidates[0];
    return choice
      ? call("dispatch_to_subject", {
          exchangeId,
          subjectId: choice.subjectId,
          pathReferences: ["/tmp/controller.log", "./src/main.rs"],
        })
      : call("clarify_target", { exchangeId, field: "subject" });
  });
  const original = create(
    f.db,
    "Work order",
    "Recalibrate pressure sensor QXM403",
  );
  create(f.db, "Calibration", "Balance the turbine blades");
  f.restart();
  const message =
    "Check the QXM403 pressure error again.\n/tmp/controller.log\n at ./src/main.rs:18:7";
  const task = await f.ask(message);
  assert.equal(task.kind, "dispatch", task.answer);
  assert.equal(task.subject, original.id);
  assert.equal(f.db.run(task.run!).text, message);
  assert.equal(f.requests.length, 1);
  assert.equal(hints(f.requests[0]).focus, undefined);
  assert.doesNotMatch(
    f.requests[0].history,
    /controller.log|main.rs|Recalibrate/,
  );
});

test("a named project still narrows topic ranking next to paths in diagnostic output", async (t) => {
  const f = consoleFixture(t, (req, exchangeId) => {
    const match = hints(req).candidates[0];
    return match
      ? call("dispatch_to_subject", {
          exchangeId,
          subjectId: match.subjectId,
          cwd: project,
          pathReferences: ["/tmp/status.log"],
        })
      : call("clarify_target", { exchangeId, field: "subject" });
  });
  const prior = create(
    f.db,
    "Signals",
    "Repair the BXZ923 transducer",
    "/elsewhere",
  );
  routed(f, prior, "Check the latest reading");
  for (let i = 0; i < 11; i++)
    create(f.db, "Other work " + i, "Inspect the door hinges");
  const target = create(f.db, "Inspection", "Repair the BXZ923 transducer");
  const message =
    "In " +
    project +
    " check the BXZ923 transducer again, see /tmp/status.log.";
  const result = await f.ask(message);
  assert.equal(result.subject, target.id, result.answer);
  const snapshot = hints(f.requests[0]);
  assert.equal(snapshot.focus, undefined);
  assert(!snapshot.candidates.some((c) => c.subjectId === prior.id));
  assert.equal(snapshot.candidates[0].workspaceMatch, true);
  assert(!f.requests[0].history.includes(project));
  assert.equal(f.db.run(result.run!).text, message);
});

test("a project mentioned alongside a log does not expose that project's waiting question", async (t) => {
  const f = consoleFixture(t, () => ({ text: "No action" }));
  const s = create(f.db, "Component", "Review the hydraulic pump");
  const { runId } = f.db.enqueue(s, "Review");
  f.db.put("runs", {
    ...f.db.run(runId),
    status: "waiting",
    questionId: randomUUID(),
    question: "Which valve?",
  });
  await f.ask("Compare " + project + " and /tmp/pump.txt");
  const view = hints(f.requests[0]);
  assert(view.candidates.some((c) => c.subjectId === s.id));
  assert.deepEqual(view.questions, []);
  assert.equal(f.db.run(runId).status, "waiting");
});

// A directory names where work happens. The sole subject bound to it is a
// candidate, but only shared topic evidence suggests a continuation.
function directoryFixture(t: Parameters<typeof consoleFixture>[0]) {
  const f = consoleFixture(t, (req, exchangeId) => {
    const [match] = hints(req).candidates.filter(
      (c) => c.workspaceMatch && c.topicMatch !== false,
    );
    return match
      ? resume(exchangeId, match.subjectId)
      : call("dispatch_to_subject", {
          exchangeId,
          newTopic: { title: "Investigate", cwd: project },
        });
  });
  const review = create(
    f.db,
    "Interface review",
    "Compare two interface documents and list open review comments",
  );
  // Short words such as "in" and "and" alone do not establish a topic.
  f.db.entry(
    review.id,
    "Architect",
    "The two interface documents differ in naming and error codes. Four review comments are still open.",
  );
  for (const item of ["door hinges", "workshop manual", "hydraulic pump"])
    create(f.db, "Inspection", "Review the " + item, "/elsewhere");
  return { f, review };
}

test("a new topic that names a directory with one conversation starts another subject there", async (t) => {
  const { f, review } = directoryFixture(t);
  const message =
    "In " +
    project +
    " find out what the ZQX-7 arbiter does and whether we need it";
  const x = await f.ask(message);
  assert.equal(x.kind, "dispatch", x.answer);
  const [candidate] = hints(f.requests[0]).candidates;
  assert.equal(candidate.subjectId, review.id);
  assert.equal(candidate.workspaceMatch, true);
  assert.equal(candidate.topicMatch, false);
  assert.equal(candidate.terms, undefined);
  assert.notEqual(x.subject, review.id);
  assert.equal(f.db.subject(x.subject!).cwd, project);
  const here = f.db.all<Subject>("subjects").filter((s) => s.cwd === project);
  assert.equal(here.length, 2);
  assert.equal(
    f.db.all<{ subject: string }>("runs").filter((r) => r.subject === review.id)
      .length,
    0,
  );
  assert.equal(f.db.run(x.run!).text, message);
  const prompt = f.requests[0].system;
  assert.doesNotMatch(prompt, /use the sole matching subject/);
  assert.match(
    prompt,
    /workspaceMatch .*It shows where work happens, not the topic\./,
  );
  assert.match(
    prompt,
    /topicMatch false means local search found no shared topic/,
  );
});

test("a follow-up that names the directory of its only conversation continues it", async (t) => {
  const { f, review } = directoryFixture(t);
  const message =
    "In " + project + " continue the comparison of the two interface documents";
  const x = await f.ask(message);
  assert.equal(x.subject, review.id, x.answer);
  const [candidate] = hints(f.requests[0]).candidates;
  assert.equal(candidate.workspaceMatch, true);
  assert.equal(candidate.topicMatch, true);
  assert(candidate.terms?.includes("interface"));
  assert.equal(f.db.all("subjects").length, 4);
  assert.equal(f.db.run(x.run!).text, message);
});

test("a common word shared with the only conversation in a directory is not a topic match", async (t) => {
  const { f, review } = directoryFixture(t);
  const x = await f.ask("Review the QZT-55 telemetry schema in " + project);
  const [candidate] = hints(f.requests[0]).candidates;
  assert.equal(candidate.subjectId, review.id);
  assert.equal(candidate.topicMatch, false);
  assert.equal(candidate.terms, undefined);
  assert.notEqual(x.subject, review.id, x.answer);
});

for (const [language, title, task, unrelated, related] of [
  [
    "English",
    "Interface review",
    "Compare two interface documents and list open review comments",
    "Review the QZT-55 telemetry schema",
    "Compare the interface documents again",
  ],
  [
    "Chinese",
    "调研两份接口文档的关系",
    "调研两份接口文档的关系, 并列出评审意见里需要处理的事项",
    "调研一下 ZQX-7 仲裁器是干嘛的? 对于我们这个双节点系统, 这个功能是否有必要?",
    "那些评审意见里还有哪些没处理?",
  ],
]) {
  test(`one shared word in ${language} cannot establish a topic even without related projects`, async (t) => {
    const f = consoleFixture(t, () => ({ text: "No action" }));
    const original = create(f.db, title, task);
    for (const population of ["sole", "other directories", "same directory"]) {
      if (population === "other directories") {
        create(f.db, "Plumbing", "Inspect the water pump", "/elsewhere");
        create(f.db, "启动流程", "检查启动流程", "/other");
      }
      if (population === "same directory")
        create(f.db, "Generator", "Measure rotor speed");
      for (const [text, expected] of [
        [unrelated, false],
        [related, true],
      ] as const) {
        await f.ask(project + " " + text);
        const candidate = hints(f.requests.at(-1)!).candidates.find(
          (c) => c.subjectId === original.id,
        );
        assert.equal(candidate?.workspaceMatch, true);
        assert.equal(candidate.topicMatch, expected, population + " " + text);
        if (!expected) assert.equal(candidate.terms, undefined);
      }
    }
    assert.equal(f.db.all("runs").length, 0);
  });
}

test("a project label alone is not a topic match for the only conversation in a directory", async (t) => {
  const { f, review } = directoryFixture(t);
  await f.ask(
    "In " + project + ", the project needs a QZT-55 telemetry schema",
  );
  const [candidate] = hints(f.requests[0]).candidates;
  assert.equal(candidate.subjectId, review.id);
  assert.equal(candidate.project, "project");
  assert.equal(candidate.topicMatch, false);
});

test("an explicit subject ID or several subjects in a directory keep their hints", async (t) => {
  const { f, review } = directoryFixture(t);
  await f.ask(review.id + " what does the ZQX-7 arbiter do?");
  const [named] = hints(f.requests[0]).candidates;
  assert.equal(named.subjectId, review.id);
  assert.equal(named.workspaceMatch, undefined);
  assert.equal(named.topicMatch, undefined);
  const arbiter = create(f.db, "Arbiter", "Explain the ZQX-7 arbiter timing");
  const x = await f.ask(
    "In " + project + " what does the ZQX-7 arbiter decide?",
  );
  assert.equal(x.subject, arbiter.id, x.answer);
  const view = hints(f.requests.at(-1)!).candidates;
  const flag = (id: string) => view.find((c) => c.subjectId === id)?.topicMatch;
  assert.equal(flag(arbiter.id), true);
  assert.equal(flag(review.id), false);
});

// A generic task verb occurs in every subject and adds no rarity. Vector
// similarity between unrelated text in one language stays below the
// topical floor. A follow-up shares rare terms with the subject.
test("a Chinese request sharing only a generic verb with the only subject in a directory is not a topic match", async (t) => {
  const f = consoleFixture(t, (_req, exchangeId) => ({
    text: "Stopped " + exchangeId,
  }));
  const review = create(
    f.db,
    "调研两份接口文档的关系",
    "调研两份接口文档的关系, 并列出评审意见里需要处理的事项",
  );
  f.db.entry(
    review.id,
    "Architect",
    "两份接口文档在命名和错误码上不一致, 还有四条评审意见需要处理。",
  );
  create(f.db, "启动流程", "调研索引器的启动流程", "/elsewhere");
  create(f.db, "发布说明", "调研解析器的发布说明怎么写", "/elsewhere");
  await f.ask(
    project +
      ". 调研一下 ZQX-7 仲裁器是干嘛的? 对于我们这个双节点系统, 这个功能是否有必要?",
  );
  const [unrelated] = hints(f.requests[0]).candidates;
  assert.equal(unrelated.subjectId, review.id);
  assert.equal(unrelated.workspaceMatch, true);
  assert.equal(unrelated.topicMatch, false);
  assert.equal(unrelated.terms, undefined);
  await f.ask(project + " 那些评审意见里还有哪些没处理?");
  const [followUp] = hints(f.requests[1]).candidates;
  assert.equal(followUp.subjectId, review.id);
  assert.equal(followUp.topicMatch, true);
  assert(followUp.terms?.includes("评审"));
});

// The accepted cost of a strict topical floor: a follow-up without topic
// words reports no topic match. The hint does not decide. The model can
// still continue the subject, and validation accepts it.
test("a follow-up without shared topic words is not a topic match but can still continue the only subject", async (t) => {
  const f = consoleFixture(t, (req, exchangeId) => {
    const [match] = hints(req).candidates.filter((c) => c.workspaceMatch);
    return resume(exchangeId, match.subjectId);
  });
  const review = create(
    f.db,
    "Interface review",
    "Compare two interface documents and list open review comments",
  );
  for (const item of ["door hinges", "workshop manual", "hydraulic pump"])
    create(f.db, "Inspection", "Review the " + item, "/elsewhere");
  const message = "In " + project + " retry that, it broke last time";
  const x = await f.ask(message);
  const [candidate] = hints(f.requests[0]).candidates;
  assert.equal(candidate.subjectId, review.id);
  assert.equal(candidate.workspaceMatch, true);
  assert.equal(candidate.topicMatch, false);
  assert.equal(x.subject, review.id, x.answer);
  assert.equal(f.db.run(x.run!).text, message);
});
