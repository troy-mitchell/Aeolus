import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import type { Run } from "../src/core/db.ts";
import type { Batch, BatchTask } from "../src/contracts/parallel.ts";

const root = mkdtempSync("/tmp/aeolus-group-");
process.env.AEOLUS_HOME = root + "/state";
mkdirSync(process.env.AEOLUS_HOME);
const { Store } = await import("../src/core/db.ts");
const { collaboration } = await import("../src/modules/delegation/index.ts");
const { collect } = await import("../src/modules/recovery/index.ts");
const { obstruction, accountReady } =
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
function setup() {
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
      targets: { code: "builder" },
    };
    db.put("runs", p);
    return p;
  }
  function issue(jobs: BatchTask[], review?: Batch["review"]) {
    const p = start();
    db.tx(() =>
      collaboration.delegate(
        db,
        p,
        { category: "", task: "", jobId: uuid(), batch: { jobs, review } },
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
  const cancel = (key: string) =>
    testDispatcher(db, cfg).action("/v1/runs/" + key + "/cancel", {});
  return { parent, issue, settle, decide, cancel, start, run };
}

test("version and assignment graph commit or roll back together", () => {
  const f = setup();
  const original = version();
  assert.equal(original, 7);
  assert.throws(() => db.protectBatch());
  f.issue([task("a", ["a"])]);
  assert.equal(f.parent().status, "queued");
  assert.equal(version(), original);
  assert.throws(
    () =>
      db.tx(() => {
        f.issue([task("one"), task("two")]);
        assert.equal(version(), 11);
        throw Error("injected");
      }),
    /injected/,
  );
  assert.equal(version(), original);
  assert(!f.parent().group);
  assert.equal(db.all<Run>("runs").length, 1);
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
  f.cancel(f.run);
  assert.equal(f.parent().status, "delegated");
  assert(db.run(c.id).cancel);
  assert.equal(db.run(a.id).status, "uncertain");
  f.settle(c, "cancelled");
  assert.equal(f.parent().status, "delegated");
  f.settle(a, "failed");
  assert.equal(f.parent().status, "cancelled");
  assert(!f.parent().group);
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
