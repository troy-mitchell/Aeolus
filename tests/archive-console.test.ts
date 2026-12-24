import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { deletionFixture, git, safe, secret } from "./deletion-fixture.ts";
import { inChinese } from "./client-language.ts";
import { call } from "./console-fixture.ts";
// @ts-expect-error Shared modules run directly without a compilation step.
import { choice, deletes, spoken, told } from "../client/archive.js";
import type { Exchange, Run, Subject } from "../src/core/db.ts";
import type { Notice } from "../src/core/inbox.ts";
import type { Inference, ModelRequest } from "../src/contracts/model.ts";
const { finish } = await import("../src/modules/sessions/index.ts");
const uuid = () => crypto.randomUUID();
const [older, replace, keep] = [
  "Continue the old conversation",
  "Start a new one and delete the old one",
  "Start a new one and keep the old one archived",
];

type Reply = (exchangeId: string, req: ModelRequest) => Inference;
// A console whose next model answer the test chooses.
function scene(t: TestContext) {
  let next: Reply = () => ({ text: "Noted." });
  const d = deletionFixture(t, {}, (req) =>
    req.kind === "turn"
      ? Promise.resolve(
          next(/exchangeId=([\w-]+)/.exec(req.system)?.[1] ?? "", req),
        )
      : Promise.resolve({ text: "Summary" }),
  );
  const { f } = d;
  const cwd = d.newProject("engine");
  function talk(title: string, dir = cwd, words = title) {
    const s = d.create(title, dir);
    const { runId } = f.db.enqueue(s, words + " request");
    finish(f.db, f.db.run(runId), "completed", words + " result");
    return f.db.subject(s.id);
  }
  // Archived by hand, as the archive module does it.
  function rest(s: Pick<Subject, "id">) {
    f.db.tx(() => f.dispatcher.archive.archive(s.id));
    return f.db.subject(s.id);
  }
  const say = (text: string, reply: Reply) => {
    next = reply;
    return f.ask(text);
  };
  const to =
    (args: object): Reply =>
    (exchangeId) =>
      call("dispatch_to_subject", { exchangeId, ...args });
  const notice = (x: Pick<Exchange, "id">) =>
    f.db.pendingNotices(true).find((n) => n.source === x.id);
  // The words that a client sends for a choice.
  const pick = (n: Notice | undefined, choice: string) => {
    assert(n?.form, "no choices");
    return { choices: [n.form.choices.indexOf(choice)] };
  };
  function choose(n: Notice | undefined, body: object) {
    const { exchangeId } = f.answer(n!, body as Record<string, unknown>);
    return f.db.get<Exchange>("exchanges", exchangeId!);
  }
  const counts = () => ({
    subjects: f.db.all("subjects").length,
    runs: f.db.all("runs").length,
  });
  const hints = (req = f.requests.at(-1)!) =>
    JSON.parse(req.history.split("\n").at(-1)!);
  // What the model could read in this test.
  const read = () => JSON.stringify(f.requests);
  return {
    ...d,
    cwd,
    talk,
    rest,
    say,
    to,
    notice,
    pick,
    choose,
    counts,
    hints,
    read,
  };
}
type Scene = ReturnType<typeof scene>;
// One archived conversation and the question about it.
async function asked(t: TestContext, text = "Compiler: fix the parser") {
  const p = scene(t);
  const s = p.rest(p.talk("Compiler", p.cwd, secret));
  const x = await p.say(text, p.to({ subjectId: s.id }));
  assert.equal(x.kind, "choose", x.answer);
  return { ...p, s, x, text };
}
const last = <T>({ f }: Scene, table: "runs" | "subjects") =>
  f.db.all<T>(table).at(-1)!;

test("the model may name an archived conversation and only the user continues it", async (t) => {
  const p = await asked(t);
  const { f, s, x, text } = p;
  assert.deepEqual(p.hints().archivedConversations.conversations, [
    {
      subjectId: s.id,
      title: "Compiler",
      project: "engine",
      lastActivity: new Date().toISOString().slice(0, 10),
    },
  ]);
  assert(!p.read().includes(secret));
  assert(!p.read().includes(p.cwd));
  const before = p.counts();
  const q = p.notice(x)!;
  assert.deepEqual(q.form, { choices: [older, replace, keep] });
  for (const part of ["Compiler", p.cwd, "Last activity", "kept its history"])
    assert(x.answer!.includes(part), part);
  // The private part stays on the daemon.
  assert(
    !JSON.stringify(f.db.snapshot().inbox).includes("archived\\"),
    "no action",
  );
  assert.equal(
    (f.db.snapshot().inbox.find((n) => n.source === x.id) as Notice).action,
    undefined,
  );
  const done = p.choose(q, { choices: [0] });
  assert.equal(done.kind, "dispatch");
  assert.equal(done.answer, "Dispatched · Compiler · Press Enter to view");
  assert.deepEqual(done.sources, [x.id]);
  assert.deepEqual(p.counts(), { ...before, runs: before.runs + 1 });
  const r = last<Run>(p, "runs");
  assert.deepEqual([r.subject, r.text, r.status], [s.id, text, "queued"]);
  assert.equal(f.db.subject(s.id).detached, undefined);
  assert.equal(f.db.subject(s.id).session, s.session);
  assert.equal(p.notice(x), undefined);
});

test("a new conversation starts in the same directory and the old one stays archived", async (t) => {
  const p = await asked(t);
  const { f, s, x, text } = p;
  const before = p.counts();
  const done = p.choose(p.notice(x), p.pick(p.notice(x), keep));
  assert.equal(done.kind, "dispatch");
  const fresh = last<Subject>(p, "subjects");
  assert.notEqual(fresh.id, s.id);
  assert.deepEqual([fresh.cwd, done.subject], [s.cwd, fresh.id]);
  assert.equal(last<Run>(p, "runs").text, text);
  assert.deepEqual(p.counts(), {
    subjects: before.subjects + 1,
    runs: before.runs + 1,
  });
  assert.deepEqual(f.db.subject(s.id), s);
  assert.equal(f.db.snapshot().archived[0].id, s.id);
});

test("replacing the old conversation needs a second answer and keeps the request", async (t) => {
  const p = scene(t);
  const { f } = p;
  const c = await p.seed("Compiler", secret);
  git(c.s.cwd, "merge", "-q", c.unmerged.branch);
  p.rest(c.s);
  const text = "Compiler: fix the parser";
  const x = await p.say(text, p.to({ subjectId: c.s.id }));
  const before = p.counts();
  const review = p.choose(p.notice(x), p.pick(p.notice(x), replace));
  assert.equal(review.kind, "confirm");
  assert.deepEqual(p.counts(), before);
  for (const line of [
    "Compiler",
    c.s.cwd,
    "- Messages, runs and results",
    "- Native sessions · claude 2, codex 1",
    "- Project directory and Git history",
  ])
    assert(review.answer!.split("\n").includes(line), line);
  // A phone shows the beginning of a long list without scrolling.
  const all = review.answer!.split("\n");
  assert.equal(
    all[0],
    "Delete this archived conversation and send your request to a new one? This cannot be undone.",
  );
  assert.deepEqual(all.slice(-2), ["Your request", text]);
  const q = p.notice(review)!;
  assert.equal(q.kind, "confirmation");
  for (const body of [{ choices: [0] }, { text: "yes" }, { text: "approve" }])
    assert.throws(() => f.answer(q, body), /Explicit confirmation required/);
  const done = p.choose(q, { decision: "approve" });
  assert.equal(done.kind, "dispatch");
  const [fresh, ...more] = f.db.all<Subject>("subjects");
  assert.equal(more.length, 0);
  assert.deepEqual([fresh.id, fresh.cwd], [done.subject, c.s.cwd]);
  const [r, ...rest] = f.db.all<Run>("runs");
  assert.equal(rest.length, 0);
  assert.equal(r.text, text);
  assert.equal(f.db.snapshot().deleted[0].id, c.s.id);
  // The request belongs to the new conversation. The rest is gone.
  assert.equal(f.db.get<Exchange>("exchanges", x.id).text, text);
  await p.settle();
  assert.deepEqual(p.native.removals.toSorted(), c.sessions.toSorted());
  assert(!JSON.stringify(p.rows()).includes(secret));
  assert.deepEqual(
    p.stored(c).filter(([name]) => !/retired$/.test(name)),
    [],
  );
  const spoken = f.db
    .snapshot()
    .entries.filter((e) => e.subject === "main")
    .map((e) => e.text);
  assert(spoken.includes(text));
  assert(!spoken.some((line) => line.includes("Last activity")));
});

test("a question takes the place of what the console was doing", async (t) => {
  const p = scene(t);
  const { f } = p;
  const s = p.talk("Compiler", p.cwd, secret);
  const live = () => f.stage.live().map((turn) => turn.id);
  const text = "Compiler: fix the parser";
  // Archived while the model decides, so the turn has read about it.
  const before = p.counts();
  const late = await p.say(text, (id) => {
    p.rest(s);
    assert.deepEqual(live(), [id]);
    return p.to({ subjectId: s.id })(id, f.requests.at(-1)!);
  });
  assert.equal(late.kind, "failed");
  assert.match(late.answer!, /archived/);
  assert.deepEqual([live(), p.counts()], [[], before]);
  const x = await p.say(text, (id, req) => {
    assert.deepEqual(live(), [id]);
    return p.to({ subjectId: s.id })(id, req);
  });
  assert.equal(x.kind, "choose");
  assert.deepEqual(live(), []);
  // No model decides about an answer, so there is nothing to show for it.
  const choose = (x: Exchange, body: object) => {
    const done = p.choose(p.notice(x), body);
    assert.equal(done.status, "done");
    assert.deepEqual(live(), []);
    return done;
  };
  const review = choose(x, p.pick(p.notice(x), replace));
  assert.equal(review.kind, "confirm");
  assert.throws(() =>
    f.db.tx(() => {
      f.dispatcher.action(`/v1/inbox/${p.notice(review)!.id}/answer`, {
        questionId: p.notice(review)!.questionId,
        decision: "approve",
      });
      throw Error("Cut off");
    }),
  );
  assert.deepEqual(live(), []);
  assert.equal(choose(review, { decision: "approve" }).kind, "dispatch");
  assert.equal(last<Run>(p, "runs").text, text);
});

test("declining either question sends nothing and changes nothing", async (t) => {
  const p = await asked(t);
  const { f, s, x, text } = p;
  const before = p.counts();
  const review = p.choose(p.notice(x), p.pick(p.notice(x), replace));
  f.answer(p.notice(review)!, { decision: "decline" });
  const again = await p.say(text, p.to({ subjectId: s.id }));
  f.answer(p.notice(again)!, { decision: "decline" });
  assert.deepEqual(p.counts(), before);
  assert.deepEqual(f.db.subject(s.id), s);
  assert.deepEqual(p.notices(), []);
  assert.equal(
    f.db.snapshot().entries.filter((e) => e.text === text).length,
    2,
  );
});

test("a literal title or ID asks whatever recipient the model chose", async (t) => {
  const p = scene(t);
  const { f } = p;
  const live = p.talk("Gardening", p.newProject("garden"));
  const s = p.rest(p.talk("Compiler rewrite", p.cwd, secret));
  const before = p.counts();
  const wrong: Reply[] = [
    p.to({ subjectId: live.id }),
    p.to({ newTopic: { title: "Rewrite", sameProjectAs: live.id } }),
    p.to({ newTopic: { title: "Rewrite" } }),
    p.to({ subjectId: uuid() }),
    (exchangeId) => call("clarify_target", { exchangeId, field: "project" }),
    (exchangeId) => call("clarify_target", { exchangeId, field: "subject" }),
    (exchangeId) =>
      call("ask_user", { exchangeId, question: "Which project?" }),
  ];
  for (const name of ["Compiler rewrite", s.id])
    for (const reply of wrong) {
      const x = await p.say(`Continue ${name}: fix it`, reply);
      assert.equal(x.kind, "choose", x.answer);
      assert.deepEqual(x.archived, [s.id]);
      f.answer(p.notice(x)!, { decision: "decline" });
    }
  assert.deepEqual(p.counts(), before);
  // A command about the conversation is no request for it.
  const restore = await p.say("Restore Compiler rewrite", (exchangeId) =>
    call("manage_subject", { exchangeId, operation: "restore" }),
  );
  assert.equal(restore.kind, "confirm", restore.answer);
  // The user named another project, so the title does not decide.
  const other = p.newProject("other");
  const fresh = await p.say(
    `Do the Compiler rewrite in ${other}`,
    p.to({ newTopic: { title: "Rewrite", cwd: other } }),
  );
  assert.equal(fresh.kind, "dispatch", fresh.answer);
  assert.equal(f.db.subject(fresh.subject!).cwd, other);
});

test("a live match by ID, title or topic wins without a question", async (t) => {
  const p = scene(t);
  const old = p.rest(p.talk("Turbine vibration analysis", p.cwd, secret));
  const garden = p.talk("Gardening", p.newProject("garden"));
  const wins = async (text: string, live: Subject) => {
    const x = await p.say(text, p.to({ subjectId: live.id }));
    assert.equal(x.kind, "dispatch", text + "\n" + x.answer);
    assert.equal(x.subject, live.id);
    assert.equal(p.hints().archivedConversations, undefined, text);
  };
  // Too many other words for the topic search, so only the title counts.
  await wins(
    "Gardening: read Turbine vibration analysis and write each number down in a table for the quarterly budget review",
    garden,
  );
  await wins(`${garden.id}: read Turbine vibration analysis`, garden);
  const words = "Measure the turbine vibration analysis";
  const rotor = p.talk("Rotor", p.newProject("rotor"), words);
  await wins("Continue the turbine vibration measurement", rotor);
  await wins("Continue the Turbine vibration analysis", rotor);
  assert(!p.read().includes(old.id));
  assert(!p.read().includes(secret));
});

test("several matches ask which one before the three choices", async (t) => {
  const p = scene(t);
  const { f } = p;
  const [first, second] = ["engine", "motor"].map((name) =>
    p.rest(
      p.talk(
        "Compiler rewrite",
        name === "engine" ? p.cwd : p.newProject(name),
        secret,
      ),
    ),
  );
  const before = p.counts();
  const x = await p.say("Compiler rewrite: go on", () => ({ text: "Sure." }));
  assert.equal(x.kind, "direct");
  const y = await p.say(
    "Compiler rewrite: go on",
    p.to({ newTopic: { title: "X" } }),
  );
  const q = p.notice(y)!;
  assert.equal(q.form!.choices.length, 2);
  assert(!y.answer!.includes("Compiler"));
  assert.match(q.form!.choices[1], new RegExp(second.cwd));
  const one = p.choose(q, { choices: [1] });
  assert.equal(one.kind, "choose");
  assert.deepEqual(p.counts(), before);
  assert(one.answer!.includes(second.cwd));
  const done = p.choose(p.notice(one), p.pick(p.notice(one), older));
  assert.equal(done.subject, second.id);
  assert.equal(last<Run>(p, "runs").text, "Compiler rewrite: go on");
  assert(f.db.subject(first.id).detached);
});

// The clients translate these texts by their lines. A new line needs a
// translation there and a case in tests/fixtures/archive.json.
test("the clients can translate each fixed line of every question", async (t) => {
  const p = scene(t);
  const { archive } = p.f.dispatcher;
  const c = await p.seed("Compiler rewrite", secret);
  git(c.s.cwd, "merge", "-q", c.unmerged.branch);
  p.rest(c.s);
  const twin = p.rest(p.talk("Compiler rewrite", p.newProject("motor")));
  const text = "Compiler rewrite: fix the parser\nYour request";
  const fixed = (x: Exchange, ...verbatim: string[]) => {
    const lines: string[] = inChinese(() => spoken(x.answer)).split("\n");
    assert.equal(lines.length, x.answer!.split("\n").length);
    assert.deepEqual(
      lines.filter((l) => l && !/\p{Script=Han}/u.test(l)),
      verbatim,
    );
    return p.notice(x)!;
  };
  const asked = await p.say(text, p.to({ newTopic: { title: "X" } }));
  // The title names both.
  const which = fixed(asked);
  const { choices } = which.form!;
  assert.equal(choices.length, 2);
  for (const option of choices) {
    const said = inChinese(() => choice(asked.answer, option));
    assert.match(said, / · 最后活动 [\d-]+ · /);
    assert(said.startsWith(option.split(" · last activity ")[0]), said);
  }
  const at = choices.findIndex((line) => line.includes(c.s.cwd));
  const one = p.choose(which, { choices: [at] });
  const meant = fixed(one, "Compiler rewrite");
  for (const option of meant.form!.choices)
    assert.match(
      inChinese(() => choice(one.answer, option)),
      /\p{Script=Han}/u,
    );
  // It changes while the question is open.
  p.f.db.tx(() => archive.restore(c.s.id));
  p.rest(c.s);
  const changed = p.choose(meant, p.pick(meant, older));
  assert.match(changed.answer!, /^The conversation changed\. Do you/);
  const again = fixed(changed, "Compiler rewrite");
  const review = p.choose(again, p.pick(again, replace));
  fixed(review, "Compiler rewrite", c.s.cwd, ...text.split("\n"));
  assert.deepEqual(
    [asked, one, changed, review].map((x) => deletes(x.answer)),
    [false, false, false, true],
  );
  // So is each press, which the transcript shows as the user's message.
  const pressed = [one, changed, review];
  pressed.push(p.choose(p.notice(review), { decision: "approve" }));
  assert.equal(new Set(pressed.map((x) => x.text)).size, 4);
  for (const { text } of pressed) {
    const row = { role: "You", subject: "main", text };
    assert.match(
      inChinese(() => told(row)),
      /^\p{Script=Han}[^\w]+$/u,
      text,
    );
  }
  assert(p.f.db.subject(twin.id).detached);
});

test("a conversation that changed, returned or went away asks again", async (t) => {
  const p = await asked(t);
  const { f, s, text } = p;
  const before = p.counts();
  const request = () => p.say(text, p.to({ subjectId: s.id }));
  const { archive } = f.dispatcher;
  // Restored and archived again on another client.
  f.db.tx(() => archive.restore(s.id));
  p.rest(s);
  const changed = p.choose(p.notice(p.x), { choices: [0] });
  assert.equal(changed.kind, "choose");
  assert.match(changed.answer!, /^The conversation changed/);
  // Something new appeared after the deletion was reviewed.
  const review = p.choose(
    p.notice(changed),
    p.pick(p.notice(changed), replace),
  );
  f.db.entry(s.id, "Architect", "Late result");
  const second = p.choose(p.notice(review), { decision: "approve" });
  assert.equal(second.kind, "confirm");
  assert.match(second.answer!, /^The conversation changed/);
  // Its directory moved.
  renameSync(p.cwd, p.cwd + "-moved");
  const gone = p.choose(p.notice(second), { decision: "approve" });
  assert.equal(gone.clarify, "project");
  assert.match(gone.answer!, /directory is not available/);
  assert.equal((await request()).clarify, "project");
  renameSync(p.cwd + "-moved", p.cwd);
  assert.deepEqual(p.counts(), before);
  assert(f.db.subject(s.id).archived);
  // Restored on another client. The answer names the live conversation.
  const x = await request();
  f.db.tx(() => archive.restore(s.id));
  const live = p.choose(p.notice(x), p.pick(p.notice(x), keep));
  assert.equal(live.clarify, "subject");
  assert.deepEqual(p.counts(), before);
  const { exchangeId } = f.answer(p.notice(live)!, { choices: [0] });
  assert.equal((await f.done(exchangeId!)).kind, "dispatch");
  assert.equal(last<Run>(p, "runs").text, text);
  assert.equal(last<Run>(p, "runs").subject, s.id);
});

test("a deletion keeps the request of an open question and erases the rest", async (t) => {
  const p = scene(t);
  const { f } = p;
  const [first, second] = ["engine", "motor"].map((name) =>
    p.rest(
      p.talk(
        "Rewrite " + secret,
        name === "engine" ? p.cwd : p.newProject(name),
      ),
    ),
  );
  const remove = async (s: Subject) => {
    const { stamp } = await p.preview(s);
    const { status, body } = await p.remove(s, { stamp });
    assert.equal(status, 202, body.error);
  };
  const text = `Rewrite ${secret}: go on`;
  const declined = await p.say(text, p.to({ newTopic: { title: "X" } }));
  f.answer(p.notice(declined)!, { decision: "decline" });
  const x = await p.say(text, p.to({ newTopic: { title: "X" } }));
  assert.equal(p.notice(x)!.form!.choices.length, 2);
  await remove(first);
  const q = p.notice(x)!;
  assert.equal(q.form!.choices.length, 1);
  assert(q.form!.choices[0].includes(second.id));
  const one = p.choose(q, { choices: [0] });
  assert.deepEqual(one.archived, [second.id]);
  await remove(second);
  const open = f.db.get<Exchange>("exchanges", one.id);
  assert.equal(open.clarify, "project");
  const project = p.notice(one)!;
  assert.deepEqual(
    [project.id, project.questionId],
    [p.notice(one)!.id, one.id],
  );
  assert.equal(project.form, undefined);
  assert.equal(project.text, open.answer);
  // Only the words of the user still name it.
  const said = f.db
    .snapshot()
    .entries.filter((e) => e.text.includes(secret))
    .map((e) => e.text);
  assert.deepEqual(said, [text, text]);
  for (const id of [first.id, second.id])
    assert(!JSON.stringify(f.db.all("exchanges")).includes(id));
  // An outdated client still shows the choices.
  assert.throws(() => f.answer(project, { choices: [0] }), /Invalid answer/);
  const { exchangeId } = f.answer(project, { text: p.cwd });
  const done = await f.done(exchangeId!);
  assert.equal(done.kind, "dispatch", done.answer);
  assert.equal(last<Run>(p, "runs").text, text + "\n" + p.cwd);
  assert.equal(last<Subject>(p, "subjects").title, text);
});

// A crash rolls the open transaction back. A client repeats its request.
for (const [name, choice] of [
  ["continue", older],
  ["keep", keep],
  ["replace", replace],
] as const)
  test(`a crash around "${name}" and two clients leave one conversation and one run`, async (t) => {
    const p = await asked(t);
    const { f, s, text } = p;
    let q = p.notice(p.x)!;
    let body: Record<string, unknown> = p.pick(q, choice);
    if (choice === replace) {
      q = p.notice(p.choose(q, body))!;
      body = { decision: "approve" };
    }
    const before = p.rows();
    assert.throws(
      () =>
        f.db.tx(() => {
          f.answer(q, body);
          throw Error("crash");
        }),
      /crash/,
    );
    assert.deepEqual(p.rows(), before);
    f.restart();
    const send = (requestId: string) =>
      p.http(`inbox/${q.id}/answer`, {
        requestId,
        questionId: q.questionId,
        ...body,
      });
    const requestId = uuid();
    const [mine, other] = await Promise.all([send(requestId), send(uuid())]);
    assert.equal(mine.status, 202, mine.body.error);
    assert.equal(other.status, 409);
    f.restart();
    assert.deepEqual(await send(requestId), mine);
    const live = f.db.snapshot().subjects;
    assert.equal(live.length, 1);
    assert.equal(live[0].id === s.id, choice === older);
    assert.equal(f.db.snapshot().archived.length, choice === keep ? 1 : 0);
    assert.equal(f.db.snapshot().deleted.length, choice === replace ? 1 : 0);
    const runs = f.db.all<Run>("runs").filter((r) => r.text === text);
    assert.deepEqual(
      runs.map((r) => [r.subject, r.status]),
      [[live[0].id, "queued"]],
    );
  });

test("no tool reaches an archived conversation without the user", async (t) => {
  const p = scene(t);
  const { f } = p;
  // Its content and path would show up in any request that leaks them.
  const c = await p.seed("Compiler", secret);
  git(c.s.cwd, "merge", "-q", c.unmerged.branch);
  p.rest(c.s);
  // The latest reply belongs to a live conversation, so reports can be read.
  const live = p.talk("Gardening", p.newProject("garden"));
  const plan = await p.say("Suggest a plan", () => ({ text: "The plan" }));
  assert.equal(plan.kind, "direct");
  const before = p.counts();
  const kept = f.db.subject(c.s.id);
  const id = c.s.id;
  const tools: [string, object, RegExp][] = [
    [
      "dispatch_to_subject",
      { subjectId: id, includePriorAnswer: true },
      /^choose/,
    ],
    ["dispatch_to_subject", { subjectId: id }, /^choose/],
    ["dispatch_to_subject", { subjectId: id, cwd: c.s.cwd }, /^choose/],
    [
      "dispatch_to_subject",
      { newTopic: { title: "X", sameProjectAs: id } },
      /^choose/,
    ],
    ["dispatch_to_subject", { subjectId: id, replyTo: plan.id }, /^failed/],
    ["clarify_target", { field: "subject" }, /^clarify/],
    ["read_report", { subjectId: id }, /^failed .*is archived. Restore/],
    ["read_report", { subjectId: id, runId: c.runId }, /^failed .*is archived/],
    ["cancel_run", { subjectId: id }, /^status No cancellable run/],
    ["answer_question", { questionId: c.runId }, /^clarify/],
    ...["rename", "regenerate", "archive", "delete"].map(
      (operation): [string, object, RegExp] => [
        "manage_subject",
        {
          operation,
          subjectId: id,
          title: operation === "rename" ? "engine" : undefined,
        },
        /^failed .*(archived|conflicting)/,
      ],
    ),
    ["manage_subject", { operation: "restore", subjectId: id }, /^confirm/],
    ["find_sessions", { cwd: c.s.cwd }, /^failed/],
    ["subject_status", { subjectId: id }, /^status No matching/],
  ];
  for (const [name, args, expected] of tools) {
    const x = await p.say("In the Compiler engine continue", (exchangeId) =>
      call(name, {
        ...args,
        ...(/^(subject_status)$/.test(name) ? {} : { exchangeId }),
      }),
    );
    assert.match(
      `${x.kind} ${x.answer}`,
      expected,
      `${name} ${JSON.stringify(args)}`,
    );
    const n = p.notice(x);
    if (n?.questionId) f.answer(n, { decision: "decline" });
    assert.deepEqual(p.counts(), before, name);
    assert.deepEqual(f.db.subject(id), kept, name);
  }
  assert(p.read().includes(id), "the model knew its ID");
  assert(!p.read().includes(secret));
  assert(!p.read().includes(c.s.cwd));
  assert(p.read().includes(live.id));
});

test("a hidden conversation is never offered and an unoffered ID is no target", async (t) => {
  const p = scene(t);
  const { f } = p;
  const hidden = p.talk("Compiler rewrite", p.cwd, secret);
  f.db.put("subjects", { ...hidden, detached: true });
  const s = p.rest(p.talk("Turbines", p.newProject("other"), secret));
  const before = p.counts();
  for (const subjectId of [hidden.id, s.id]) {
    const x = await p.say("Compiler rewrite: go on", p.to({ subjectId }));
    assert.equal(x.kind, "clarify", x.answer);
    assert(!x.answer!.includes("Compiler"));
  }
  assert.deepEqual(p.counts(), before);
  assert(!p.read().includes("Turbines"));
  assert.equal(p.hints().archivedConversations, undefined);
});

test("archiving removes the conversation from the summary and from linked turns", async (t) => {
  const p = scene(t);
  const { f } = p;
  // A request without a project, answered with a directory.
  const words = `Tune the ${secret} mixer`;
  const x = await p.say(words, (exchangeId) =>
    call("clarify_target", { exchangeId, field: "project" }),
  );
  const { exchangeId } = f.answer(p.notice(x)!, { text: p.cwd });
  const sent = await f.done(exchangeId!);
  assert.equal(sent.kind, "dispatch", sent.answer);
  finish(f.db, f.db.run(sent.run!), "completed", secret + " result");
  await p.say("What is new?", () => ({ text: "One result." }));
  assert(f.requests.at(-1)!.history.includes(words));
  const summary = "UPDATE main_summary SET summary=?,through=1";
  f.db.db.prepare(summary).run(`The ${secret} work`);
  p.rest({ id: sent.subject! });
  f.requests.length = 0;
  await p.say("What is new?", () => ({ text: "Nothing." }));
  // Its own title repeats the request, so look at everything but the hint.
  const { history } = f.requests.at(-1)!;
  const rows = history.split("\n").slice(0, -1).join("\n");
  assert(!rows.includes(secret), rows);
  assert.equal(f.stage.history.current().summary, "");
  // An unrelated conversation costs no new summary.
  const other = p.talk("Unlinked", p.cwd);
  f.db.db.prepare(summary).run("Kept");
  p.rest(other);
  assert.equal(f.stage.history.current().summary, "Kept");
});

test("a conversation with work in a worktree is not archived from the console", async (t) => {
  const p = scene(t);
  const { f } = p;
  const c = await p.seed("Compiler", secret);
  const ask = () =>
    p.say("Archive Compiler", (exchangeId) =>
      call("manage_subject", { exchangeId, operation: "archive" }),
    );
  const refused = await ask();
  assert.equal(refused.kind, "failed");
  assert.match(refused.answer!, /unmerged commits or local files/);
  git(c.s.cwd, "merge", "-q", c.unmerged.branch);
  const x = await ask();
  assert.equal(x.kind, "confirm", x.answer);
  const { mode } = { mode: git(c.unmerged.path, "status", "--porcelain") };
  assert.equal(mode, "");
  git(c.unmerged.path, "commit", "-q", "--allow-empty", "-m", "later");
  assert.throws(
    () => f.answer(p.notice(x)!, { decision: "approve" }),
    /unmerged commits/,
  );
  git(c.unmerged.path, "reset", "-q", "--hard", "HEAD~1");
  const done = p.choose(p.notice(x), { decision: "approve" });
  assert.equal(done.answer, "Archived · Compiler");
  assert.equal(f.db.subject(c.s.id).archived!.reason, "user");
});

const earlier = "v0.1.6";
const root = fileURLToPath(new URL("..", import.meta.url));
const tagged =
  spawnSync("git", ["cat-file", "-e", earlier + "^{commit}"], { cwd: root })
    .status === 0;
test(
  "an older daemon refuses to answer a question about the archive",
  { skip: tagged ? false : "git tag " + earlier + " is not available" },
  async (t) => {
    const p = await asked(t);
    const review = p.choose(p.notice(p.x), p.pick(p.notice(p.x), replace));
    const second = await p.say(p.text, p.to({ subjectId: p.s.id }));
    const items = [p.notice(second)!, p.notice(review)!];
    const dir = mkdtempSync("/tmp/aeolus-archive-old-");
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync("sh", [
      "-c",
      'git -C "$1" archive "$2" src | tar -x -C "$3"',
      "sh",
      root,
      earlier,
      dir,
    ]);
    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
    const state = join(dir, "state");
    mkdirSync(state, { mode: 0o700 });
    const file = join(state, "state.sqlite");
    p.f.db.db.prepare("VACUUM INTO ?").run(file);
    const copy = new DatabaseSync(file);
    copy.exec("DELETE FROM owner");
    copy.close();
    const script = `
      const [older, dir, ...items] = process.argv.slice(1);
      const old = await import(older + "/src/core/db.ts");
      const { ModelService } = await import(older + "/src/modules/models/index.ts");
      const { MainStage } = await import(older + "/src/modules/mainstage/queue.ts");
      const { loadModels } = await import(older + "/src/core/models.ts");
      const cfg = { dir, architect: { adapter: "claude" }, executors: {}, models: loadModels(dir, {
        fast: { model: "fixture", baseUrl: "http://127.0.0.1:1/v1" } }) };
      const o = new old.Store();
      const acted = [];
      const stage = new MainStage(o, cfg, (path) => { acted.push(path); return {}; }, new ModelService(new Map()));
      const errors = [];
      for (const id of items)
        for (const body of [{ choices: [0] }, { text: ${JSON.stringify(older)} }, { decision: "approve" }])
          try { o.tx(() => stage.respond(o.get("inbox", id), body)); errors.push("none"); }
          catch (e) { errors.push(String(e)); }
      const left = o.all("inbox").map((n) => n.id);
      console.log(JSON.stringify({ acted, errors, left, subjects: o.all("subjects").length, runs: o.all("runs").length }));
      stage.stop(); o.db.exec("DELETE FROM owner"); o.db.close();
    `;
    const out = JSON.parse(
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          script,
          dir,
          dir,
          ...items.map((n) => n.id),
        ],
        { env: { ...process.env, AEOLUS_HOME: state }, encoding: "utf8" },
      ),
    );
    assert.deepEqual(out.acted, []);
    assert.equal(out.errors.length, 6);
    assert(!out.errors.includes("none"), out.errors.join("\n"));
    for (const { id } of items) assert(out.left.includes(id));
    assert.deepEqual({ subjects: out.subjects, runs: out.runs }, p.counts());
  },
);
