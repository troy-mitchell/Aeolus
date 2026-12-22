import { test, after } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import type { Run } from "../src/core/db.ts";
import type { Batch, BatchTask } from "../src/contracts/parallel.ts";

const root = mkdtempSync("/tmp/aeolus-group-");
process.env.AEOLUS_HOME = root + "/state";
mkdirSync(process.env.AEOLUS_HOME);
const { Store } = await import("../src/core/db.ts");
const { collaboration } = await import("../src/modules/delegation/index.ts");
const { fingerprint } = await import("../src/modules/recovery/workspace.ts");
const { launchable } = await import("../src/modules/worktrees/index.ts");
const { collect, interruption } =
  await import("../src/modules/recovery/index.ts");
const { obstruction, accountReady, planning } =
  await import("../src/control/parallel.ts");
const { testDispatcher } = await import("./runtime.ts");
const cfg = {
  dir: root,
  architect: { adapter: "claude" },
  executors: { builder: { command: "/bin/true", args: [] } },
};
let db = new Store();
after(() => {
  db.db.close();
  rmSync(root, { recursive: true, force: true });
});
const version = () => db.db.prepare("PRAGMA user_version").get()?.user_version;
const uuid = () => crypto.randomUUID();
const task = (
  name: string,
  after?: string[],
  resources?: string[],
): BatchTask => ({
  name,
  category: "code",
  task: "Build and check " + name,
  after,
  resources,
});
function restart() {
  db.db.exec("DELETE FROM owner");
  db.db.close();
  db = new Store();
}
function setup(
  target: NonNullable<Run["policy"]>["targets"][string] = "builder",
) {
  const id = uuid(),
    cwd = root + "/" + id;
  mkdirSync(cwd);
  const subject = {
    id,
    cwd,
    key: cwd,
    title: "parallel",
    adapter: "claude",
    session: uuid(),
    resume: false,
    turns: 0,
  };
  db.create(subject);
  const run = db.enqueue(subject, "build").runId;
  function parent() {
    return db.run(run);
  }
  function start() {
    const p = parent();
    p.attempt = uuid();
    p.status = "running";
    p.policy = {
      required: true,
      instructions: "policy",
      targets: { code: target },
    };
    db.put("runs", p);
    return p;
  }
  function issue(
    jobs: BatchTask[],
    review?: Batch["review"],
    reviewedWorkspace = review?.decision === "revise"
      ? fingerprint(db.subject(id))
      : undefined,
  ) {
    const p = start();
    db.tx(() =>
      collaboration.delegate(
        db,
        p,
        {
          category: "",
          task: "",
          jobId: uuid(),
          reviewedWorkspace,
          batch: { jobs, review },
        },
        cfg,
      ),
    );
    return parent().group?.jobs.map((job) => db.run(job)) ?? [];
  }
  function settle(child: Run, status: Run["status"] = "completed") {
    db.tx(() => {
      const done = {
        ...db.run(child.id),
        status,
        result: "reported " + child.id,
        attempt: child.attempt ?? uuid(),
      };
      db.put("runs", done);
      collect(db, done);
    });
  }
  function decide(
    job: Run,
    decision: "accept" | "revise" | "reject" = "accept",
    jobs: BatchTask[] = [],
  ) {
    return issue(jobs, { job: job.id, decision, evidence: "checked changes" });
  }
  const cancel = (key: string, body: Record<string, unknown> = {}) =>
    testDispatcher(db, cfg).action("/v1/runs/" + key + "/cancel", body);
  return { parent, issue, settle, decide, cancel, start, run };
}

test("version and assignment graph commit or roll back together", () => {
  const f = setup();
  const original = version();
  assert.equal(original, 7);
  assert.throws(() => db.protectBatch());
  assert.throws(() => db.protectBatch(true));
  f.issue([{ ...task("a", ["a"]), verificationOnly: true }]);
  assert.equal(f.parent().status, "queued");
  assert.equal(version(), original);
  for (const verificationOnly of [false, true]) {
    assert.throws(
      () =>
        db.tx(() => {
          f.issue([task("one"), { ...task("two"), verificationOnly }]);
          assert.equal(version(), verificationOnly ? 12 : 11);
          throw Error("injected");
        }),
      /injected/,
    );
    assert.equal(version(), original);
    assert(!f.parent().group);
    assert.equal(db.all<Run>("runs").length, 1);
  }
  const jobs = f.issue([task("A"), task("B"), task("C")]);
  assert.equal(version(), 11);
  restart();
  assert.equal(version(), 11);
  assert.deepEqual(
    f.parent().group?.jobs,
    jobs.map((j) => j.id),
  );
  f.cancel(f.run);
  assert.equal(f.parent().status, "cancelled");
  for (const j of jobs) assert.equal(db.run(j.id).status, "cancelled");
});

test("serial decisions survive restart and only advise the same parent", () => {
  const f = setup();
  const loaded = { global: 3, project: 4, account: 2 };
  const p = f.start();
  p.policy!.concurrency = { global: 6, project: 2, account: 5 };
  db.put("runs", p);
  const before = version();
  const inspect = () => planning(db, f.parent(), loaded);
  assert.deepEqual(inspect(), {
    limits: { global: 3, project: 2, account: 2 },
    recentSerial: 0,
  });
  for (let i = 0; i < 5; i++) {
    const parent = f.parent();
    parent.status = "running";
    db.tx(() =>
      collaboration.delegate(
        db,
        parent,
        {
          category: "code",
          task: "Revise component " + i,
          ...(i > 0 && { serialReason: "dependency" as const }),
        },
        cfg,
      ),
    );
    const child = db.run(f.parent().child!);
    assert.equal(child.serialReason, i ? "dependency" : undefined);
    assert.equal(child.status, "queued");
    db.put("runs", { ...child, status: "completed" });
    assert.equal(inspect().recentSerial, Math.min(3, i + 1));
  }
  const latest = f.parent().child!;
  restart();
  assert.equal(version(), before);
  assert.equal(inspect().recentSerial, 3);
  assert.equal(planning(db, setup().start()).recentSerial, 0);
  // A reader predating this optional field can round-trip an unrelated edit.
  db.put("runs", { ...db.run(latest), result: "updated" });
  restart();
  assert.equal(db.run(latest).serialReason, "dependency");
  assert.equal(
    db.snapshot().runs.find((r) => r.id === latest)?.serialReason,
    "dependency",
  );
  const summary = db
    .snapshot(undefined, undefined, loaded)
    .runs.find((r) => r.id === p.id)!.parallel!;
  assert.equal(summary.consecutiveSerial, 5);
  assert.equal(summary.serialReason, "dependency");
  assert.equal(summary.peak, undefined);
  assert.deepEqual(summary.limits, inspect().limits);
  assert.equal(version(), before);
  f.issue([task("split-a"), task("split-b")]);
  assert.equal(inspect().recentSerial, 0);
  assert.equal(
    db.snapshot().runs.find((r) => r.id === p.id)?.parallel?.consecutiveSerial,
    0,
  );
});

test("worker diagnostics separate uncertainty, quota and review and exclude detached jobs", () => {
  const f = setup(),
    other = setup();
  const [running, unknown, quota, queued, returned] = f.issue([
    task("source", [], ["output"]),
    task("inspect", [], ["rig"]),
    task("later"),
    task("check", [], ["output", "rig", "foreign"]),
    task("done"),
  ]);
  const [foreign] = other.issue([task("private", [], ["foreign"])]);
  db.put("runs", {
    ...running,
    status: "running",
    cancel: true,
    workerPeak: 2,
  });
  db.put("runs", { ...unknown, status: "uncertain" });
  db.put("runs", { ...quota, status: "waiting_quota" });
  db.put("runs", {
    ...queued,
    member: { ...queued.member!, blocked: "resources" },
  });
  db.put("runs", {
    ...returned,
    status: "completed",
    member: { ...returned.member!, review: "pending" },
  });
  db.put("runs", { ...foreign, status: "running" });
  const view = (id: string) => db.snapshot().runs.find((r) => r.id === id);
  assert.deepEqual(view(f.run)?.parallel, {
    limits: { global: 3, project: 3, account: 3 },
    running: 1,
    uncertain: 1,
    quota: 1,
    queued: 1,
    reviews: 1,
    total: 5,
    peak: 2,
    consecutiveSerial: 0,
    serialReason: undefined,
  });
  assert.equal(view(queued.id)?.resourceHolders?.at(-1)?.name, undefined);
  assert.equal(view(queued.id)?.resourceHolders?.at(-1)?.job, foreign.id);
  db.put("subjects", { ...db.subject(foreign.subject), detached: true });
  assert.deepEqual(view(queued.id)?.resourceHolders, [
    { resource: "output", job: running.id, name: "source" },
    { resource: "rig", job: unknown.id, name: "inspect" },
  ]);
  assert.equal(view(foreign.id), undefined);
  db.put("runs", { ...unknown, status: "failed" });
  db.put("runs", { ...running, status: "cancelled" });
  assert.equal(view(queued.id)?.resourceHolders, undefined);
  assert.equal(view(f.run)?.parallel?.uncertain, 0);
});

test("a verification revision retains exclusive resources and its source restriction across restart", () => {
  const f = setup();
  const [ordinary] = f.issue([{ ...task("prepare"), verificationOnly: false }]);
  f.settle(ordinary);
  f.decide(ordinary);
  assert.equal(version(), 11);
  const issue = () =>
    f.issue([{ ...task("check", [], ["Rack"]), verificationOnly: true }]);
  assert.throws(
    () =>
      db.tx(() => {
        issue();
        assert.equal(version(), 12);
        throw Error("rollback verification");
      }),
    /rollback verification/,
  );
  restart();
  assert.equal(version(), 11);
  assert(!f.parent().group);
  const [job] = issue();
  restart();
  assert.equal(version(), 12);
  assert.equal(db.run(job.id).member?.verificationOnly, true);
  f.settle(job, "failed");
  assert.match(f.parent().review!, /"verificationOnly":true/);
  restart();
  const [revision] = f.decide(job, "revise", [
    { ...task("measure"), verificationOnly: false },
  ]);
  assert.equal(revision.member?.verificationOnly, true);
  assert.deepEqual(revision.member?.resources, ["rack"]);
  f.settle(revision);
  f.decide(revision);
  restart();
  assert.equal(version(), 12);
  assert.equal(db.run(revision.id).member?.verificationOnly, true);
});

test("out of order returns survive review, questions, quota handoff, duplicates and restart", () => {
  const f = setup();
  const [a, b, c, d] = f.issue(["a", "b", "c", "d"].map((x) => task(x)));
  f.settle(b);
  assert.equal(f.parent().child, b.id);
  f.start();
  f.settle(c);
  collect(db, db.run(c.id));
  collect(db, { ...db.run(c.id), attempt: "stale" });
  assert.equal(f.parent().status, "running");
  assert.deepEqual(f.parent().group?.pending, [c.id]);
  db.put("runs", {
    ...f.parent(),
    status: "waiting",
    questionId: "open",
    question: "confirm?",
  });
  f.settle(d, "failed");
  assert.equal(f.parent().questionId, "open");
  db.put("runs", {
    ...f.parent(),
    status: "waiting_quota",
    questionId: undefined,
    question: undefined,
  });
  f.settle(a);
  restart();
  assert.equal(f.parent().status, "waiting_quota");
  assert.deepEqual(f.parent().group?.pending, [c.id, d.id, a.id]);
  f.decide(b, "accept", [task("added")]);
  assert.equal(f.parent().group?.reviewing, c.id);
  f.decide(c);
  assert.equal(f.parent().child, d.id);
  f.decide(d, "reject");
  assert.equal(f.parent().child, a.id);
  const [added] = f.decide(a);
  assert.equal(added.member?.name, "added");
  assert.equal(f.parent().status, "delegated");
  f.settle(added);
  f.decide(added);
  assert.equal(f.parent().group, undefined);
  assert.equal(f.parent().status, "queued");
  collect(db, db.run(c.id));
  assert.equal(f.parent().child, undefined);
});
test("a final reply or replacement cannot accept an unverified leaf or release its peers", () => {
  for (const out of [
    { result: "The claimed artifact is missing" },
    {
      result: "",
      delegate: {
        category: "code",
        task: "Make another change",
        jobId: uuid(),
      },
    },
  ]) {
    const f = setup();
    const [a, b] = f.issue([task("missing"), task("other")]);
    f.settle(a);
    f.settle(b);
    const p = f.start();
    db.tx(() => collaboration.reviewBatch(db, p, out, cfg));
    assert.equal(db.run(a.id).member?.review, "reviewing");
    assert.equal(f.parent().group?.reviewing, a.id);
    assert.deepEqual(f.parent().group?.pending, [b.id]);
    assert.match(f.parent().review!, /delegate_batch/);
    assert.match(f.parent().review!, /Build and check missing/);
    const jobs = f.decide(a, "revise", [task("onlyMissing")]);
    assert.equal(jobs.length, 2);
    assert.equal(f.parent().group?.reviewing, b.id);
    const revised = jobs[1];
    assert.equal(revised.member?.replaces, a.id);
    f.decide(b);
    f.settle(revised);
    f.decide(revised);
    assert.equal(f.parent().group, undefined);
  }
});

test("takeover permits a decision for the interrupted job without any fresh work", () => {
  const f = setup();
  const [a, b] = f.issue([task("takeover"), task("independent")]);
  f.settle(a, "failed");
  db.put("runs", { ...f.parent(), reviewPlan: "take_over" });
  f.decide(a, "revise", [task("forbidden")]);
  assert.equal(f.parent().group?.reviewing, a.id);
  assert.equal(f.parent().reviewPlan, "take_over");
  assert.deepEqual(f.parent().group?.jobs, [a.id, b.id]);
  f.decide(a, "reject");
  assert.equal(f.parent().reviewPlan, undefined);
  assert.deepEqual(f.parent().group?.jobs, [b.id]);
  f.settle(b);
  f.decide(b);
});

test("rewording the same batch revision needs progress on its own chain across restart", () => {
  for (const goals of [
    ["Check", "Review", "Investigate", "Verify"].map(
      (verb) => verb + " the missing parser fixture for tests/a.ts on branch B",
    ),
    ["检查", "核实", "修复", "调查"].map(
      (verb) => verb + "同一解析模块的测试数据缺失问题，并验证返回结果",
    ),
  ]) {
    const f = setup();
    const revision = (i: number) => ({ ...task("edit" + i), task: goals[i] });
    const [a, peer] = f.issue([revision(0), task("peer")]);
    const report = (job: Run) => {
      f.settle(job);
      db.put("runs", {
        ...db.run(job.id),
        result: "Cannot find the input fixture",
      });
    };
    report(a);
    const [, b] = f.decide(a, "revise", [revision(1)]);
    assert.equal(b.member?.replaces, a.id);
    f.settle(peer);
    f.decide(peer);
    report(b);
    restart();
    f.decide(b, "revise", [revision(2)]);
    assert.equal(f.parent().group?.reviewing, b.id);
    assert.match(f.parent().review!, /progress/i);
    assert.equal(db.run(peer.id).member?.review, "accepted");
    writeFileSync(db.subject(a.subject).cwd + "/fixture", "new evidence");
    const [c] = f.decide(b, "revise", [revision(2)]);
    assert.equal(c.member?.replaces, b.id);
    report(c);
    const [d] = f.decide(c, "revise", [
      { ...revision(3), task: goals[3] + " case 2" },
    ]);
    assert.equal(d.member?.replaces, c.id);
    f.cancel(f.run);
  }
});

test("an old revision receipt without workspace evidence cannot transfer a job", () => {
  const f = setup();
  const [a] = f.issue([task("original")]);
  f.settle(a);
  const parent = f.start();
  db.tx(() =>
    collaboration.delegate(
      db,
      parent,
      {
        category: "",
        task: "",
        jobId: uuid(),
        batch: {
          jobs: [task("retry")],
          review: { job: a.id, decision: "revise", evidence: "legacy" },
        },
      },
      cfg,
    ),
  );
  assert.equal(f.parent().group?.reviewing, a.id);
  assert(!db.run(a.id).cancel);
  f.cancel(f.run);
});

test("a fallback revision needs the reviewed workspace at return and again after a restart", () => {
  const f = setup();
  const [a] = f.issue([task("original")]);
  f.settle(a);
  const subject = db.subject(a.subject);
  const stale = fingerprint(subject);
  assert(stale);
  writeFileSync(subject.cwd + "/external", "user change");
  const result = f.issue(
    [task("bounded")],
    { job: a.id, decision: "revise", evidence: "checked" },
    stale,
  );
  assert.equal(result[0].id, a.id);
  assert.equal(f.parent().group?.reviewing, a.id);
  assert.match(f.parent().review!, /workspace/i);
  const [revision] = f.decide(a, "revise", [task("bounded")]);
  assert.notEqual(revision.id, a.id);
  assert.equal(revision.member?.replaces, a.id);
  restart();
  launchable(subject, db.run(revision.id));
  writeFileSync(subject.cwd + "/new", "new change");
  assert.throws(
    () => launchable(subject, db.run(revision.id)),
    /revision review/,
  );
  assert(!db.run(revision.id).attempt);
  f.cancel(f.run);
});

test("a fallback revision cannot repeat a write with unknown effects", () => {
  const f = setup();
  const [a, b] = f.issue([task("device"), task("sibling")]);
  f.settle(a, "failed");
  const failed = db.run(a.id);
  failed.interruption = interruption(failed, {
    error: "link dropped",
    workspace: db.subject(a.subject).key,
    resumable: false,
    unconfirmed: true,
  });
  db.put("runs", failed);
  f.decide(a, "revise", [task("writeAgain")]);
  assert.deepEqual(f.parent().group?.jobs, [a.id, b.id]);
  assert.match(f.parent().review!, /unknown effects/i);
  f.decide(a, "reject");
  assert.deepEqual(f.parent().group?.jobs, [b.id]);
  f.cancel(f.run);
});

test("job-specific amendments and stops reject stale selections across launch", () => {
  const f = setup();
  const [one, two] = f.issue([task("one"), task("two")]);
  const d = testDispatcher(db, cfg);
  const expected = {
    expectedParent: f.run,
    expectedStatus: "queued",
    expectedAttempt: null,
    expectedRevision: 0,
  };
  const amend = (job: string, body: object) =>
    d.action("/v1/runs/" + job + "/amend", {
      ...expected,
      text: "Keep the old interface",
      ...body,
    });
  assert.throws(() => amend(one.id, { expectedParent: two.id }));
  amend(one.id, {});
  assert.match(db.run(one.id).text, /Keep the old interface/);
  assert.equal(db.run(one.id).member?.revision, 1);
  assert.equal(db.run(two.id).text, two.text);
  assert.throws(() => amend(one.id, {}), /changed/);
  assert.throws(
    () => d.action("/v1/runs/" + one.id + "/cancel", expected),
    /changed/,
  );
  db.put("runs", { ...two, status: "running", attempt: "now" });
  assert.throws(() => amend(two.id, {}), /changed/);
  assert.throws(
    () => d.action("/v1/runs/" + two.id + "/cancel", expected),
    /changed/,
  );
  assert(!db.run(two.id).cancel);
  f.cancel(f.run);
  f.settle(two, "cancelled");
});
function toggle(run: Run, delegation: "off" | "inherit") {
  const d = testDispatcher(db, cfg);
  d.collaboration = collaboration;
  d.action("/v1/subjects/" + run.subject + "/configure", { delegation });
}

const completedDirectly = (job: Run): NonNullable<Batch["review"]> => ({
  job: job.id,
  decision: "reject",
  completedByArchitect: true,
  evidence: "Implemented locally and checked the result",
});

test("withdrawn joins drain both writers, survive restart and follow reviewed dependencies", () => {
  const f = setup();
  const [tail, join, left, right] = f.issue([
    task("tail", ["join"]),
    task("join", ["left", "right"]),
    task("left"),
    task("right"),
  ]);
  for (const r of [left, right])
    db.put("runs", { ...r, status: "running", attempt: uuid() });
  toggle(f.parent(), "off");
  assert.equal(f.parent().status, "delegated");
  assert.equal(f.parent().group?.reviewing, undefined);
  assert.deepEqual(f.parent().group?.pending, [tail.id, join.id]);
  f.settle(right);
  assert.equal(f.parent().group?.reviewing, right.id);
  f.decide(right);
  assert.equal(f.parent().status, "delegated");
  restart();
  f.settle(left);
  assert.equal(f.parent().group?.reviewing, left.id);
  f.decide(left);
  assert.equal(f.parent().group?.reviewing, join.id);
  assert(!db.run(join.id).attempt);
  f.issue([], completedDirectly(join));
  assert.equal(f.parent().group?.reviewing, tail.id);
  restart();
  assert.equal(db.run(join.id).member?.completedByArchitect, true);
  assert.equal(db.run(join.id).status, "failed");
  assert.equal(db.run(join.id).member?.review, "rejected");
  assert(!db.run(tail.id).attempt);
  f.issue([], completedDirectly(tail));
  assert(!f.parent().group);
  assert.equal(JSON.parse(f.parent().review!).incomplete, 0);
});

test("older withdrawals remain ordered and a plain rejection cannot imply manual completion", () => {
  const f = setup();
  const [child, first, sibling] = f.issue([
    task("child", ["first"]),
    task("first"),
    task("sibling"),
  ]);
  db.put("runs", { ...first, status: "running", attempt: uuid() });
  toggle(f.parent(), "off");
  for (const job of [child, sibling]) {
    const older = db.run(job.id);
    delete older.interruption!.withdrawn;
    db.put("runs", older);
  }
  restart();
  f.settle(first);
  assert.equal(f.parent().group?.reviewing, first.id);
  f.decide(first, "reject");
  assert.equal(db.run(child.id).member?.review, "rejected");
  assert.equal(f.parent().group?.reviewing, sibling.id);
  f.decide(sibling, "reject");
  assert.equal(JSON.parse(f.parent().review!).incomplete, 3);
});

test("a failed prerequisite prunes only its withdrawn descendants including their pending reviews", () => {
  for (const failure of ["failed", "cancelled", "unconfirmed"] as const) {
    const f = setup();
    const [root, next, tail, independent] = f.issue([
      task("root"),
      task("next", ["root"]),
      task("tail", ["next"]),
      task("independent"),
    ]);
    if (failure !== "unconfirmed")
      db.put("runs", { ...root, status: "running", attempt: uuid() });
    toggle(f.parent(), "off");
    if (failure !== "unconfirmed") f.settle(root, failure);
    assert.equal(f.parent().group?.reviewing, root.id);
    f.decide(root, "reject");
    assert.equal(f.parent().group?.reviewing, independent.id);
    assert.deepEqual(f.parent().group?.pending, []);
    assert.equal(f.parent().group?.incomplete, 3);
    for (const child of [next, tail]) {
      const skipped = db.run(child.id);
      assert.equal(skipped.member?.review, "rejected");
      assert(!skipped.attempt && !skipped.member?.completedByArchitect);
      assert.equal(skipped.interruption?.established, "not_started");
    }
    f.cancel(f.run);
    assert.equal(f.parent().status, "cancelled");
  }
});

test("a withdrawal claim cannot complete a launched job or revive a cancelled group", () => {
  const f = setup();
  const [first, next] = f.issue([task("first"), task("next", ["first"])]);
  db.put("runs", { ...first, status: "running", attempt: uuid() });
  toggle(f.parent(), "off");
  toggle(f.parent(), "inherit");
  f.settle(first);
  f.issue([], completedDirectly(first));
  assert.equal(f.parent().group?.reviewing, first.id);
  assert(!db.run(first.id).member?.completedByArchitect);
  assert(!db.run(next.id).attempt);
  f.cancel(f.run);
  collect(db, db.run(first.id));
  assert.equal(f.parent().status, "cancelled");
  assert(!f.parent().group);
});

test("joins wait for actual review, revisions replace only their edge and failures skip only descendants", () => {
  const f = setup();
  const [join, left, right, tail, sibling] = f.issue([
    task("join", ["l", "r"]),
    task("l"),
    task("r"),
    task("tail", ["join"]),
    task("other"),
  ]);
  const gate = () => obstruction(db, f.parent(), db.run(join.id), []);
  assert.equal(gate(), "dependencies");
  f.settle(right);
  assert.equal(gate(), "dependencies");
  const jobs = f.decide(right, "revise", [task("retry")]);
  const next = jobs.at(-1)!;
  assert.equal(next.member?.replaces, right.id);
  assert.deepEqual(db.run(join.id).member?.after, [left.id, next.id]);
  f.settle(left);
  f.decide(left);
  assert.equal(gate(), "dependencies");
  f.settle(next);
  f.decide(next);
  assert.equal(gate(), undefined);
  f.settle(join, "failed");
  f.decide(join, "reject");
  assert.equal(db.run(tail.id).status, "cancelled");
  assert.equal(db.run(sibling.id).status, "queued");
  assert.deepEqual(f.parent().group?.jobs, [sibling.id]);
  f.cancel(f.run);
});
test("single cancellation, lost worker and whole-group cancellation keep uncertain ownership", () => {
  const f = setup();
  const [a, b, c] = f.issue([task("a"), task("b"), task("c")]);
  f.cancel(b.id);
  assert.equal(f.parent().group?.reviewing, b.id);
  assert.equal(db.run(a.id).status, "queued");
  f.decide(b, "reject");
  db.put("runs", { ...a, status: "uncertain", attempt: "lost" });
  db.put("runs", { ...c, status: "running", attempt: "known" });
  const before = f.parent();
  assert.throws(() => f.cancel(f.run, { expectedAttempt: "earlier" }), /Run changed/);
  assert.deepEqual(f.parent(), before);
  assert(!db.run(c.id).cancel);
  assert(!db.run(a.id).cancel);
  f.cancel(f.run, {
    expectedAttempt: before.attempt ?? null,
    expectedStatus: before.status,
  });
  assert.equal(f.parent().status, "delegated");
  assert(db.run(c.id).cancel);
  assert.equal(db.run(a.id).status, "uncertain");
  f.settle(c, "cancelled");
  assert.equal(f.parent().status, "delegated");
  f.settle(a, "failed");
  assert.equal(f.parent().status, "cancelled");
  assert(!f.parent().group);
});

test("fixed and routed jobs share the alias when either side has no account mapping", () => {
  const f = setup();
  const [a, b] = f.issue([task("First"), task("Second")]);
  const limits = { global: 4, project: 3, account: 1 };
  const serial = { ...b, member: undefined };
  const busy = { ...a, status: "uncertain" as const, executor: "builder" };
  const mapped = {
    ...busy,
    executorTarget: {
      account: "first",
      platform: "primary",
      model: "test",
      modelId: "raw",
    },
  };
  assert(!accountReady(f.parent(), [busy], "builder", "first", limits));
  assert(!accountReady(f.parent(), [mapped], "builder", undefined, limits));
  assert(!accountReady(f.parent(), [mapped], "other", "first", limits));
  assert(accountReady(f.parent(), [mapped], "builder", "second", limits));
  const parent = f.parent();
  assert.equal(obstruction(db, parent, serial, [mapped], limits), "account");
  assert.equal(
    obstruction(db, parent, b, [{ ...busy, member: undefined }], limits),
    "account",
  );
  assert.equal(
    obstruction(db, parent, serial, [busy], { ...limits, project: 1 }),
    "capacity",
  );
  const peers = Array.from({ length: 3 }, () => ({ ...busy, id: uuid() }));
  assert.equal(obstruction(db, parent, serial, peers.slice(0, 2)), undefined);
  assert.equal(obstruction(db, parent, serial, peers), "capacity");
  assert.equal(obstruction(db, parent, serial, [parent], limits), undefined);
  f.cancel(f.run);
});

test("seed 7439: capacity, named resources, account pressure and matching reviews at fan-out 2/3/5/10", () => {
  let seed = 7439;
  for (const size of [2, 3, 5, 10]) {
    const f = setup();
    const jobs = f.issue(
      Array.from({ length: size }, (_, i) =>
        task("worker" + i, [], i < 2 ? ["Board"] : []),
      ),
    );
    const [a, b] = jobs;
    const running = [
      {
        ...a,
        status: "running" as const,
        executorTarget: {
          account: "one",
          model: "test",
          modelId: "raw",
          platform: "primary",
        },
      },
    ];
    const cap = { account: 1, project: 1, global: 2 };
    assert.equal(obstruction(db, f.parent(), b, running, cap), "resources");
    assert.equal(accountReady(f.parent(), running, "other", "one", cap), false);
    assert.equal(accountReady(f.parent(), running, "other", "two", cap), true);
    if (size > 2)
      assert.equal(
        obstruction(db, f.parent(), jobs[2], running, cap),
        "capacity",
      );
    const remaining = jobs.slice();
    const order: Run[] = [];
    while (remaining.length) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      const [job] = remaining.splice(seed % remaining.length, 1);
      order.push(job);
      f.settle(job);
    }
    for (const j of order) {
      assert.equal(f.parent().child, j.id);
      f.decide(j);
    }
    assert(!f.parent().group);
  }
});

test("only the job's own tier and local ceiling survive batch admission and restart", () => {
  const f = setup({
    route: "pool",
    model: "small",
    fallbackModels: [],
    revision: "test",
    maxComplexity: "standard",
  });
  const jobs = f.issue([
    { ...task("verify"), verificationOnly: true, complexity: "complex" },
    { ...task("change"), complexity: "complex" },
    { ...task("simple"), complexity: "routine" },
    task("omitted"),
  ]);
  assert.deepEqual(
    jobs.map((r) => r.complexity),
    ["routine", "standard", "routine", "standard"],
  );
  restart();
  assert.deepEqual(
    jobs.map((r) => db.run(r.id).complexity),
    ["routine", "standard", "routine", "standard"],
  );
  f.settle(jobs[0]);
  const revised = f.decide(jobs[0], "revise", [
    { ...task("focused"), complexity: "complex" },
  ]);
  const next = revised.find((j) => j.member?.replaces === jobs[0].id)!;
  assert.equal(next.member?.verificationOnly, true);
  assert.equal(next.complexity, "routine");
});

test("a failed batch replacement narrows independently and returns a decision-only review after restart", () => {
  const f = setup({
    route: "pool",
    model: "m",
    fallbackModels: [],
    revision: "v",
    maxComplexity: "complex",
  });
  const [left, right] = f.issue([
    { ...task("a"), complexity: "complex" },
    task("b"),
  ]);
  const fail = (r: Run) => {
    db.put("runs", {
      ...r,
      interruption: {
        cause: "output_limit",
        established: "receipt",
        error: "stopped",
        workspace: "w",
        eligible: false,
        unknownEffects: false,
      },
    });
    f.settle(r, "failed");
  };
  fail(left);
  f.settle(right);
  const jobs = f.decide(left, "revise", [
    { ...task("smaller"), complexity: "complex" },
  ]);
  const revised = jobs.find((j) => j.member?.replaces === left.id)!;
  assert.equal(revised.complexity, "routine");
  assert.equal(revised.recoveryOf, left.id);
  assert.equal(f.parent().group?.reviewing, right.id);
  fail(revised);
  assert(!f.parent().reviewPlan);
  restart();
  f.decide(right);
  assert.equal(f.parent().group?.reviewing, revised.id);
  assert.equal(f.parent().reviewPlan, "take_over");
  assert.equal(
    JSON.parse(f.parent().review!).interruption.recovery.action,
    "take_over",
  );
  assert.equal(db.run(right.id).member?.review, "accepted");
  f.decide(revised, "reject");
  assert(!f.parent().group);
  assert(!f.parent().question);
});

test("switching off while two jobs return separates decisions from the aggregate handback", () => {
  const f = setup();
  const [a, b] = f.issue([task("first"), task("second")]);
  const view = () => db.snapshot().runs.find((row) => row.id === f.run)!;
  const subject = db.subject(f.parent().subject);
  for (const child of [a, b]) {
    child.status = "running";
    child.attempt = uuid();
    db.put("runs", child);
  }
  assert.equal(view().takeover, undefined);
  subject.delegation = "off";
  db.put("subjects", subject);
  assert.equal(view().takeover, "finishing");
  assert.equal(view().parallel?.running, 2);
  f.settle(b);
  assert.equal(view().parallel?.running, 1);
  assert.equal(view().reviewing, true);
  assert.equal(view().takeover, "finishing");
  f.settle(a);
  restart();
  assert.equal(view().takeover, "review");
  assert.equal(view().child, b.id);
  f.decide(b);
  assert.equal(view().child, a.id);
  assert.equal(view().reviewing, true);
  f.decide(a);
  assert.ok(f.parent().review);
  assert.equal(view().reviewing, false);
  assert.equal(view().takeover, "pending");
  f.start();
  assert.equal(view().takeover, "resumed");
  subject.delegation = undefined;
  db.put("subjects", subject);
  assert.equal(view().takeover, undefined);
  subject.delegation = "off";
  db.put("subjects", subject);
  db.put("runs", { ...f.parent(), cancel: true });
  assert.equal(view().takeover, undefined);
  db.put("runs", { ...f.parent(), cancel: undefined, status: "completed", ended: Date.now() });
  assert.equal(view().takeover, undefined);
});
