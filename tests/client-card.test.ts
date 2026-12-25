import { test } from "node:test";
import assert from "node:assert/strict";
import { inChinese } from "./client-language.ts";
// @ts-expect-error Shared modules run directly without a compilation step.
import { card, leads, outcome } from "../client/card.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { date } from "../client/text.js";

const now = 1_790_000_000_000;
const run = {
  id: "r",
  subject: "s",
  attempt: "a",
  architect: "claude",
  status: "running",
  started: now - 61_000,
  text: "Check it",
};
const state = (main: object, jobs: object[] = []): any => ({
  runs: [main, ...jobs],
  subjects: [{ id: "s", title: "Checkout" }],
  entries: [],
  features: { jobs: ["amend", "redirect", "cancel"] },
});
const show = (change: object, jobs: object[] = []) => {
  const main = { ...run, ...change };
  return card(state(main, jobs), main, now);
};
const job = (id: string, status: string, change: object = {}) => ({
  id,
  subject: "s",
  parent: "r",
  attempt: "j" + id,
  status,
  executor: "codex",
  text: "Do " + id,
  member: { name: id },
  ...change,
});
const batch = (jobs: any[], change: object = {}) =>
  show(
    {
      status: "delegated",
      group: { jobs: jobs.map((j) => j.id) },
      ...change,
    },
    jobs,
  );

test("a card has two lines, whatever there is to say on them", () => {
  const latest = { kind: "progress", text: "Reading **it**", at: now - 42_000 };
  const current = { tool: "bash", label: "pnpm\n  test", at: now - 5000 };
  const lines = (change: object) => {
    const { lines } = show(change);
    assert.deepEqual(
      lines.map((l: any) => l.key),
      ["update", "step"],
    );
    return lines;
  };
  const [update, step] = lines({ activity: { latest, current } });
  assert.deepEqual(
    [update.text, update.at],
    ["Progress · Reading it", now - 42_000],
  );
  assert.equal(update.nodes.length, 3);
  assert.deepEqual(step, { key: "step", text: "pnpm test", since: now - 5000 });
  const texts = (change: object) => lines(change).map((l: any) => l.text);
  assert.deepEqual(texts({}), ["No update yet", ""]);
  // A daemon that does not date its tools shows no time beside one.
  assert.deepEqual(lines({ activity: { current: { tool: "bash" } } })[1], {
    key: "step",
    text: "bash",
    since: undefined,
  });
  const steps: [change: object, text: string][] = [
    [{ activity: { current: { tool: "subagent" } } }, "Subagent call"],
    [{ activity: { requestStartedAt: 5 } }, "Waiting for model"],
    [{ activity: { backgroundCommands: 2 } }, "Background commands 2"],
    [{ inputClosed: true }, "Input closed"],
    [{ takeover: "review" }, "Delegation off · Executor review"],
    [
      {
        status: "delegated",
        parallel: { limits: { global: 2, project: 3 }, running: 1 },
      },
      "Workers 1/2",
    ],
    [{ status: "queued", activity: { current } }, ""],
  ];
  for (const [change, text] of steps)
    assert(texts(change)[1].startsWith(text), JSON.stringify(change));
  assert.equal(
    inChinese(() => show({}).lines[0].text),
    "暂无进展",
  );
});

test("a run needs no more than its state to have a card", () => {
  for (const status of ["running", "queued", "uncertain", "waiting_quota"]) {
    const bare = { id: "r", subject: "s", status };
    const snapshot: any = { runs: [bare], subjects: [], entries: [] };
    assert.equal(card(snapshot, bare, now).lines.length, 2);
    assert(outcome(snapshot, bare, now).head.word);
  }
});

test("the reason of a wait takes the place of the step", () => {
  const activity = { current: { tool: "bash", label: "Reading", at: now } };
  const step = (change: object) => {
    const { text, tone, since } = show({ activity, ...change }).lines[1];
    assert.equal(since, undefined);
    return [text, tone];
  };
  const wait = { attempt: "a", reason: "CI checks", deadline: now + 1 };
  assert.deepEqual(step({ externalWait: wait }), [
    "CI checks · " + date(now + 1, true),
    "amber",
  ]);
  assert.deepEqual(step({ status: "waiting" }), ["Waiting for reply", "amber"]);
  assert.deepEqual(step({ status: "uncertain", result: "Client lost" }), [
    "Client lost",
    "amber",
  ]);
  const quietReview = { id: "q", subject: "s", attempt: "a", text: "No news" };
  assert.deepEqual(step({ quietReview }), ["Quiet · No news", "amber"]);
});

test("four subagents stay on a card, those at work before the others", () => {
  const child = (slot: number, status: string) => ({
    slot,
    status,
    title: "Task " + slot,
    tokens: slot * 1000,
  });
  const team = (...items: object[]) =>
    show({ activity: { subagents: { items } } }).subagents;
  const three = team(
    child(1, "completed"),
    child(2, "running"),
    child(3, "failed"),
  );
  assert.equal(three.label, "Subagents 3 · Running 1");
  // They keep their order when one of them ends.
  assert.deepEqual(
    three.rows.map((r: any) => [r.key, r.mark, r.name, r.detail]),
    [
      ["1", "done", "Completed · Task 1", "1,000 tokens"],
      ["2", "running", "Task 2", "2,000 tokens"],
      ["3", "failed", "Failed · Task 3", "3,000 tokens"],
    ],
  );
  assert.equal(three.more, undefined);
  assert.equal(three.rows[1].label, "Running · #2 · Task 2 · 2,000 tokens");
  const six = team(
    child(1, "completed"),
    child(2, "running"),
    child(3, "stopped"),
    child(4, "running"),
    child(5, "running"),
    child(6, "completed"),
  );
  assert.deepEqual(
    six.rows.map((r: any) => r.key),
    ["1", "2", "4", "5"],
  );
  assert.equal(six.more, "+2 more");
  assert.equal(
    team({ slot: 1, status: "unknown", previousSession: true }).label,
    "Previous session · 1 unfinished",
  );
  // They belong to the attempt at work.
  const items = [child(1, "running")];
  for (const change of [{ status: "delegated" }, { ended: now }])
    assert.equal(
      show({ activity: { subagents: { items } }, ...change }).subagents,
      undefined,
    );
  assert.equal(show({}).subagents, undefined);
});

test("the jobs of a batch are lines: at work, waiting, then settled", () => {
  const activity = { current: { tool: "bash", label: "cargo test", at: now } };
  const { jobs, lines } = batch(
    [
      job("done", "completed", {
        member: { name: "done", review: "accepted" },
        started: 1000,
        ended: 6000,
      }),
      job("blocked", "queued", {
        executor: undefined,
        member: { name: "blocked", blocked: "dependencies" },
      }),
      job("lost", "uncertain"),
      job("tests", "running", { activity, started: now - 5000 }),
      job("quiet", "running"),
    ],
    { parallel: { limits: { global: 3, project: 3 }, running: 2, queued: 1 } },
  );
  assert.deepEqual(
    jobs.rows.map((r: any) => [r.name, r.mark, r.detail, r.step?.text]),
    [
      ["tests", "running", "Codex · Running", "cargo test"],
      // The line stays while there is nothing to say on it.
      ["quiet", "running", "Codex · Running", ""],
      ["blocked", "waiting", "Waiting for prerequisites", undefined],
      ["lost", "alert", "Codex · Needs review", undefined],
      ["done", "done", "Codex · Accepted", undefined],
    ],
  );
  const [first] = jobs.rows;
  assert.deepEqual(first.open, { run: "tests", attempt: "jtests" });
  assert.deepEqual(first.clock, { ms: undefined, since: now - 5000 });
  assert.equal(first.label, "tests · Codex · Running · cargo test");
  assert.deepEqual(jobs.rows[4].clock, { ms: 5000, since: undefined });
  assert.equal(lines[1].text, "Jobs 5 · Workers 2/3 · Queued 1");
  assert.equal(jobs.more, undefined);
});

test("a card shows six jobs and counts the rest", () => {
  const many = Array.from({ length: 9 }, (_, i) =>
    job("j" + i, i === 8 ? "running" : "completed"),
  );
  const { jobs } = batch(many);
  assert.deepEqual(
    jobs.rows.map((r: any) => r.key),
    ["j8", "j0", "j1", "j2", "j3", "j4"],
  );
  assert.equal(jobs.more, "+3 more");
  assert.equal(
    inChinese(() => batch(many).jobs.more),
    "另有 3 项",
  );
  assert.equal(batch(many.slice(3)).jobs.more, undefined);
});

test("only what the user has to decide stays on the card", () => {
  const actions = (change: object, jobs: any[] = []) =>
    (jobs.length ? batch(jobs, change) : show(change)).actions.map((a: any) => [
      a.key,
      a.run,
      a.label,
    ]);
  assert.deepEqual(actions({}), []);
  assert.deepEqual(actions({ status: "uncertain" }), [
    ["resolve", "r", "Review interrupted run"],
  ]);
  // A job that can be stopped or amended offers that in its details.
  assert.deepEqual(actions({}, [job("one", "queued", { canAmend: true })]), []);
  assert.deepEqual(
    actions({}, [job("one", "running"), job("two", "uncertain")]),
    [["resolve", "two", "Review interrupted run · two"]],
  );
});

test("facts, stop buttons and the request belong to the details", () => {
  const view = show({
    activity: {
      completed: 3,
      failed: 1,
      timing: { modelMs: 2000, toolMs: 400 },
    },
    supervision: { attempt: "a", checkAt: now + 1, reason: "Still building" },
    group: { jobs: ["one"] },
  });
  assert.deepEqual(Object.keys(view), [
    "head",
    "open",
    "lines",
    "subagents",
    "jobs",
    "preview",
    "actions",
    "until",
  ]);
  assert.doesNotMatch(
    JSON.stringify(view),
    /time|calls|building|Check it|Open jobs/i,
  );
});

test("a turn that is over has one line, which says why it failed", () => {
  const line = (change: object, jobs: any[] = []) => {
    const main = { ...run, ended: now, ...change };
    const { head, jobs: count, reason } = outcome(state(main, jobs), main, now);
    return [head.mark, head.word, head.clock?.text, count, reason];
  };
  const jobs = [job("one", "completed"), job("two", "failed")];
  assert.deepEqual(line({ status: "completed" }, jobs), [
    "done",
    "Completed",
    "1m 1s",
    "Jobs 2",
    undefined,
  ]);
  assert.deepEqual(line({ status: "failed", result: "Exit code 1\nmore" }), [
    "failed",
    "Failed",
    "1m 1s",
    undefined,
    "Exit code 1",
  ]);
});

test("a turn leads to its conversation, and inside that to its details", () => {
  const state = {
    runs: [
      { id: "turn", subject: "one" },
      { id: "job", subject: "one", parent: "turn" },
    ],
  };
  assert.equal(leads(state, "main", { run: "turn" }), "one");
  assert.equal(leads(state, "two", { run: "turn", attempt: "a" }), "one");
  assert.equal(leads(state, "one", { run: "turn" }), undefined);
  // Its row can be older than the snapshot. The details say what is left.
  assert.equal(leads(state, "main", { run: "gone" }), undefined);
});
