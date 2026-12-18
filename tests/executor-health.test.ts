import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import {
  aliases,
  assignments,
  routing,
  routedDaemon,
} from "./executor-routing-fixture.ts";
import type { ExecutorObservation } from "../src/contracts/executor.ts";
import type { Run } from "../src/core/db.ts";

const root = mkdtempSync("/tmp/aeolus-health-");
process.env.AEOLUS_HOME = root;
const { Store } = await import("../src/core/db.ts");
const { HealthChecks } =
  await import("../src/modules/executor-routing/health.ts");
const { configuration } =
  await import("../src/modules/executor-routing/config.ts");
const { candidates } =
  await import("../src/modules/executor-routing/selection.ts");
const { Budgets } = await import("../src/modules/executor-routing/budgets.ts");
const db = new Store();
after(() => {
  db.db.close();
  rmSync(root, { recursive: true, force: true });
});
const emergency = { when: "secondary.unhealthy", use: "primary" };
const doc = {
  ...routing,
  routes: { normal: { ...routing.routes.normal, emergency } },
};
const standard = configuration(doc, root, aliases);
const target = { platform: "secondary", model: "native", modelId: "two" };
const other = { ...target, model: "other", modelId: "two-more" };
const source = { platform: "secondary" };
const t0 = Date.now();
const cooldown = 600000;
function checks() {
  db.db.exec("DELETE FROM executor_state");
  const health = new HealthChecks(db, standard.platforms);
  const submit = (
    kind: ExecutorObservation["kind"],
    at: number,
    selected = target,
    retryAt?: number,
  ) => {
    const ticket = health.begin(selected, "run", crypto.randomUUID(), at);
    health.finish(selected, ticket, { kind, rejected: false, retryAt }, at);
  };
  return { health, submit };
}
test("configuration rejects contradictory recovery thresholds and unbounded emergency routes", () => {
  for (const failures of [
    { threshold: 11 },
    { minimumSamples: 11 },
    { consecutive: 0 },
    { window: "bad" },
  ])
    assert.throws(() =>
      configuration(
        {
          ...doc,
          platforms: {
            ...doc.platforms,
            secondary: { ...doc.platforms.secondary, health: { failures } },
          },
        },
        root,
        aliases,
      ),
    );
  for (const change of [
    { when: "primary.unhealthy" },
    { use: "missing" },
    { when: "secondary.missing" },
    { when: "primary.unhealthy", use: "secondary" },
  ]) {
    assert.throws(() =>
      configuration(
        {
          ...doc,
          routes: {
            normal: {
              ...doc.routes.normal,
              emergency: { ...emergency, ...change },
            },
          },
        },
        root,
        aliases,
      ),
    );
  }
});
test("consecutive failures isolate a model and require three exclusive trial successes", () => {
  const { health, submit } = checks();
  const late = health.begin(target, "late", "old", t0);
  submit("model", t0);
  submit("model", t0 + 1);
  submit("model", t0 + 2);
  health.finish(target, late, { kind: "success", rejected: false }, t0 + 3);
  assert.equal(health.view(target, t0 + 3).phase, "unhealthy");
  assert.equal(health.view(source, t0 + 3).phase, "healthy");
  assert(health.allowed(other, t0 + 3));
  assert(!health.allowed(target, t0 + 3));
  const now = t0 + cooldown + 2;
  const trial = health.begin(target, "r", "a", now);
  assert(trial.trial);
  assert.throws(
    () => health.begin(target, "other", "b", now),
    /health changed/,
  );
  const restarted = new HealthChecks(db, standard.platforms);
  assert(!restarted.allowed(target, now));
  db.put("runs", { id: "r", attempt: "a", status: "uncertain" });
  restarted.reconcile(now);
  assert(!restarted.allowed(target, now));
  health.finish(target, trial, { kind: "success", rejected: false }, now);
  health.finish(target, trial, { kind: "success", rejected: false }, now);
  assert.equal(health.view(target, now).successes, 1);
  submit("success", now + 1);
  assert.equal(health.view(target, now + 1).phase, "recovering");
  submit("success", now + 2);
  assert.equal(health.view(target, now + 2).phase, "healthy");
  assert(!health.outage("secondary", "missing"));
});
test("platform samples age out, recovery failure restarts cooldown and stopped trials are neutral", () => {
  const { health, submit } = checks();
  submit("platform", t0 - 7200000);
  submit("platform", t0);
  submit("platform", t0 + 1, other);
  assert(health.allowed(other, t0 + 2));
  submit("success", t0 + 2);
  submit("platform", t0 + 3);
  submit("success", t0 + 4);
  submit("platform", t0 + 5, other);
  assert.equal(health.view(source, t0 + 5).phase, "unhealthy");
  assert(!health.allowed(target, t0 + 6));
  const trial = t0 + cooldown + 5;
  submit("success", trial);
  submit("platform", trial + 1);
  assert.equal(health.view(source, trial + 1).successes, 0);
  assert(!health.allowed(other, trial + 2));
  health.begin(target, "gone", "removed", trial + cooldown + 1);
  health.reconcile(trial + cooldown + 2);
  const lost = health.view(source, trial + cooldown + 3);
  assert.equal(lost.trial, false);
  assert.equal(lost.next, trial + 2 * cooldown + 2);
});
test("throttling, authentication, quota and missing results never grant emergency capacity", () => {
  const { health, submit } = checks();
  let at = t0;
  for (const kind of ["throttled", "authentication", "quota"] as const) {
    submit(kind, at);
    assert.equal(health.view(source, at).blocked, kind);
    assert(!health.outage("secondary", "native", at));
    assert(!health.allowed(target, at));
    at += cooldown;
  }
  submit("throttled", at, target, at + 7000);
  assert.equal(health.view(source, at).next, at + 7000);
  at += 7000;
  const unknown = health.begin(target, "r", "missing", at);
  health.finish(target, unknown, undefined, at + 1);
  assert(health.allowed(target, at + 2));
  submit("platform", at + 3, target, at + 5000);
  assert(!health.allowed(target, at + 4));
  assert(!health.outage("secondary", "native", at + 4));
});
test("normal admission precedes emergency, which precedes a fallback model and stops on recovery", () => {
  const { health, submit } = checks();
  const sample = {
    id: "meter",
    stale: false,
    failed: false,
    next: t0 + 100000,
    checking: false,
    items: [
      {
        id: "daily",
        name: "Daily",
        type: "credits" as const,
        remaining: 10,
        unit: "units",
      },
    ],
    checkedAt: t0,
    attemptedAt: t0,
  };
  const budget = new Budgets(
    db,
    { view: () => sample, refresh: async () => {} },
    standard.budgets,
  );
  const r = {
    executorRoute: {
      route: "normal",
      model: "native",
      fallbackModels: ["other"],
      revision: "",
    },
  } as Run;
  const choices = () => candidates(standard, budget, r, health);
  assert.equal(choices()[0].platform, "primary");
  sample.items[0].remaining = 8;
  sample.attemptedAt = sample.checkedAt = t0 + 1;
  assert.equal(choices()[0].platform, "secondary");
  submit("model", t0);
  submit("model", t0 + 1);
  submit("model", t0 + 2);
  assert.deepEqual(
    choices().map((c) => [c.platform, c.reason]),
    [
      ["primary", "emergency"],
      ["secondary", "fallback model"],
    ],
  );
  assert.equal(choices()[0].budget?.remaining, 4);
  for (let i = 0; i < 3; i++) submit("success", t0 + cooldown + 10 + i);
  assert.equal(choices()[0].platform, "secondary");
  assert(!choices().some((c) => c.reason === "emergency"));
  r.executorResume = true;
  r.executor = "first";
  r.executorTarget = {
    platform: "primary",
    model: "native",
    modelId: "one",
    account: "meter",
  };
  assert.equal(choices().length, 0);
});

const worker = `
const fs=require("node:fs");
const model=process.argv[process.argv.indexOf("--model")+1];
const evidence=process.argv[process.argv.indexOf("--aeolus-observation")+1];
const task=fs.readFileSync(0,"utf8");
fs.appendFileSync(process.env.HOME+"/attempts",model+" "+task+"\\n");
if(model==="fixture/one"){
  fs.writeFileSync(evidence,JSON.stringify({kind:"platform",rejected:true}));
  process.exit(1);
}
fs.writeFileSync(evidence,JSON.stringify({kind:"success",rejected:false}));
console.log("ok "+task);
`;
const failureDoc = {
  ...routing,
  assignments,
  platforms: {
    ...routing.platforms,
    primary: {
      ...routing.platforms.primary,
      health: { failures: { consecutive: 1 } },
    },
  },
};
test("a definite first refusal reroutes once before work starts and survives daemon restart", async (t) => {
  const { readFileSync } = await import("node:fs");
  const f = await routedDaemon(t, failureDoc, 2, worker);
  await f.follow("develop");
  await f.until((s) => s.runs[1]?.executorDeclines?.length === 1);
  await f.until((s) => s.runs[1]?.status === "completed");
  await f.until((s) => s.runs[2]?.status === "completed");
  const sample = await f.until((s) => s.runs[0].status === "completed");
  assert.equal(sample.runs[1].executor, "second");
  assert.equal(sample.runs[1].executorDeclines.length, 1);
  await f.restart();
  const status = (await f.api("quota?poll=1")).executorPlatforms;
  assert.equal(status[0].phase, "unhealthy");
  assert.equal(status[0].models[0].phase, "healthy");
  assert.equal(status[1].phase, "healthy");
  await f.follow("develop");
  await f.until((s) => s.runs[4]?.status === "completed");
  await f.until((s) => s.runs[5]?.status === "completed");
  await f.until((s) => s.runs[3].status === "completed");
  assert.equal(
    readFileSync(f.dir + "/attempts", "utf8"),
    "fixture/one develop fixture\nfixture/two develop fixture\nfixture/two-more verify fixture\nfixture/two develop fixture\nfixture/two-more verify fixture\n",
  );
});
test("unknown delivery or changed work prevents automatic replay even with another eligible platform", async (t) => {
  const { readFileSync } = await import("node:fs");
  const f = await routedDaemon(
    t,
    failureDoc,
    2,
    worker.replace(
      "process.exit(1)",
      'fs.writeFileSync("effect","partial");process.exit(1)',
    ),
  );
  await f.follow("develop");
  const sample = await f.until((s) => s.runs[0].status === "completed");
  assert.equal(sample.runs.length, 2);
  assert.equal(sample.runs[1].status, "failed");
  assert.equal(sample.runs[0].recoveries, 1);
  assert.equal(readFileSync(f.cwd + "/effect", "utf8"), "partial");
  const { calls } = await import("./fixture.ts");
  const reviews = calls(f.cwd).slice(1);
  assert.equal(reviews.length, 1);
  assert.match(reviews[0].input, /interrupted before it reported/);
  assert.equal(
    readFileSync(f.dir + "/attempts", "utf8"),
    "fixture/one develop fixture\n",
  );
});
