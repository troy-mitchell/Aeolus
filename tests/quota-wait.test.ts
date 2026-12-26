import { test, after } from "node:test";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import {
  setImmediate as flush,
  setTimeout as delay,
} from "node:timers/promises";
import { setup, calls } from "./fixture.ts";
import type { Run, Subject } from "../src/core/db.ts";
import type { Config } from "../src/core/config.ts";
const root = mkdtempSync("/tmp/ae-wait-");
process.env.AEOLUS_HOME = root + "/state";
mkdirSync(root + "/state/workers", { recursive: true });
after(() => rmSync(root, { recursive: true, force: true }));
const { Store } = await import("../src/core/db.ts");
const { testDispatcher } = await import("./runtime.ts");
const { Router } = await import("../src/modules/mainstage/router.ts");
const { fingerprint, revision } =
  await import("../src/modules/recovery/workspace.ts");
const { pause, verify } = await import("../src/modules/handoff/wait.ts");
const { history } = await import("../src/modules/sessions/work.ts");
const { id } = await import("../src/core/config.ts");
const settings = {
  architect: { adapter: "claude", enabled: ["claude"], autoHandoff: true },
};
const cfg: Config = { ...settings, dir: root, executors: {} };
function subject(dir = mkdtempSync(root + "/project-")): Subject {
  return {
    cwd: dir,
    key: dir,
    adapter: "claude",
    id: id(),
    session: id(),
    title: "Project",
    resume: false,
    turns: 0,
  };
}

test("restart keeps a quota wait, fresh evidence resumes the same run without automatic replay", async (t) => {
  const { follow, api, until, cwd, close, restart } = await setup(settings);
  t.after(close);
  const { runId, subjectId } = await follow("limited");
  const parked = await until((s) => s.runs[0]?.status === "waiting_quota");
  const previous = parked.runs[0];
  assert(previous.quotaWait.checkAt > previous.quotaWait.since);
  assert.equal(previous.ended, undefined);
  assert(parked.events.some((e: any) => e.topic === "run.waiting_quota"));
  await restart();
  assert.deepEqual((await api("runs/" + runId)).quotaWait, previous.quotaWait);
  assert.equal(calls(cwd).length, 1);
  assert.equal(
    (await api("subjects/" + subjectId + "/send", { text: "not delivered" }))
      .delivery,
    "rejected",
  );
  assert.equal((await api("quota")).claude.state, "available");
  const done = await until((s) => s.runs[0].status === "completed");
  assert.equal(done.runs.length, 1);
  assert.equal(done.runs[0].id, runId);
  assert.notEqual(done.runs[0].attempt, previous.attempt);
  assert.equal(done.runs[0].quotaWait, undefined);
  assert.equal(calls(cwd).length, 2);
  assert.equal(calls(cwd)[0].session_id, calls(cwd)[1].session_id);
  assert.match(calls(cwd)[1].input, /Continue the interrupted/);
  assert.doesNotMatch(calls(cwd)[1].input, /not delivered/);
  await api("quota");
  assert.equal(calls(cwd).length, 2);
});

test("a confirmed interruption after work parks once without publishing a provider error as an answer", async (t) => {
  const { follow, api, until, cwd, close, restart } = await setup(settings);
  t.after(close);
  const { runId } = await follow("window-interrupted");
  const parked = await until((s) => s.runs[0]?.status === "waiting_quota");
  assert.equal(parked.runs[0].usage.output_tokens, 17);
  assert(!JSON.stringify(parked.entries).includes("Private diagnostic"));
  assert.equal(parked.entries.filter((e: any) => e.role === "Quota").length, 1);
  assert.match(
    parked.entries.find((e: any) => e.role === "Quota").text,
    /resume automatically if the workspace is unchanged/,
  );
  await restart();
  assert.equal((await api("runs/" + runId)).status, "waiting_quota");
  assert.equal(calls(cwd).length, 1);
  await api("quota");
  const done = await until((s) => s.runs[0]?.status === "completed");
  assert.equal(done.runs[0].id, runId);
  const sent = calls(cwd);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].session_id, sent[1].session_id);
  assert(sent[1].args.includes("--resume"));
  assert.match(sent[1].input, /Continue the interrupted/);
  assert.match(sent[1].input, /SendMessage with the original agent ID/);
  assert.match(sent[1].input, /remote processes and test results/);
  assert.doesNotMatch(sent[0].input, /SendMessage/);
  assert.doesNotMatch(sent[1].input, /Private diagnostic|window-interrupted/);
});

test("restart and quota recovery preserve native child slots without replaying completed work", async (t) => {
  const { follow, api, until, cwd, close, restart } = await setup(settings);
  t.after(close);
  const { runId } = await follow("window-helpers");
  const parked = await until((s) => s.runs[0]?.status === "waiting_quota");
  const rows = (s: any) =>
    s.runs[0].activity.subagents.items.map((i: any) => [
      i.slot,
      i.status,
      i.resumed,
      i.tokens,
    ]);
  assert.deepEqual(rows(parked), [
    [1, "completed", undefined, 10],
    [2, "unknown", undefined, 20],
    [3, "unknown", undefined, 30],
    [4, "unknown", undefined, 40],
  ]);
  assert(
    parked.runs[0].activity.subagents.items.every((i: any) => !i.previousSession),
  );
  await restart();
  assert.equal((await api("runs/" + runId)).status, "waiting_quota");
  await api("quota");
  const end = await until((s) => s.runs[0]?.status === "completed");
  assert.deepEqual(rows(end), [
    [2, "completed", true, 20],
    [3, "completed", true, 30],
    [4, "unknown", undefined, undefined],
  ]);
  const remaining = end.runs[0].activity.subagents.items;
  assert.deepEqual(
    remaining.map((i: any) => i.previousSession),
    [undefined, undefined, true],
  );
  const detail = await api("runs/" + runId + "/activity");
  assert.deepEqual(detail.summary.subagents.items, remaining);
  assert(!detail.notes.some((n: any) => n.kind === "child" && n.slot === 4));
  await restart();
  assert.deepEqual(
    (await api("runs/" + runId)).activity.subagents.items,
    remaining,
  );
  assert.equal(end.runs[0].id, runId);
  assert.equal(end.runs[0].result, "Reviewed remaining children");
  assert.doesNotMatch(
    JSON.stringify([parked, end]),
    /private-helper|agentSlots/,
  );
  const sent = calls(cwd);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].session_id, sent[1].session_id);
  assert.doesNotMatch(sent[1].input, /private-helper|window-helpers/);
});

test("upgrading during a live quota wait restores the refused period without a new request", async (t) => {
  const f = await setup(settings, { PATH: process.env.PATH });
  t.after(f.close);
  await f.follow("native-wait");
  const run = (await f.until((s) => s.runs[0]?.nativeQuotaRetryAt > Date.now()))
    .runs[0];
  const path = f.dir + "/state/workers/" + run.attempt + ".quota";
  const receipt = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(receipt.windows[0].limited, true);
  // Both records predate the period marker. Only the private worker
  // receipt contains a validated native retry alongside its window.
  await f.restart(() => {
    delete receipt.windows[0].limited;
    writeFileSync(path, JSON.stringify(receipt));
    const db = new DatabaseSync(f.dir + "/state/state.sqlite");
    try {
      db.exec(
        "UPDATE quota_state SET body=json_remove(body,'$.sample.windows[0].limited') WHERE adapter='claude'",
      );
      db.exec(
        "UPDATE runs SET body=json_remove(body,'$.nativeQuotaWindowMinutes')",
      );
    } finally {
      db.close();
    }
  });
  const restored = (
    await f.until((s) => s.runs[0]?.nativeQuotaWindowMinutes === 300)
  ).runs[0];
  assert.equal(restored.nativeQuotaRetryAt, run.nativeQuotaRetryAt);
  assert.equal(restored.attempt, run.attempt);
  const quota = (await f.api("quota?poll=1")).claude;
  assert.equal(quota.checkedAt, receipt.checkedAt);
  assert.equal(quota.windows[0].limited, true);
  assert.equal(quota.windows[0].usedPercent, undefined);
  assert.equal(quota.windows[0].resetsAt, receipt.windows[0].resetsAt);
  assert(!existsSync(f.dir + "/lookups"));
  writeFileSync(f.cwd + "/available", "");
  await f.until((s) => s.runs[0]?.status === "completed");
  assert.equal(calls(f.cwd).length, 1);
});

for (const cancel of [false, true])
  test(
    "live native quota wait retains the worker across restart and " +
      (cancel ? "cancels" : "resumes in place"),
    async (t) => {
      const { follow, cwd, close, api, until, restart } = await setup(
        settings,
        { PATH: process.env.PATH },
      );
      t.after(close);
      const { runId } = await follow("native-wait");
      // The retry time and the child arrive in separate worker files. A
      // snapshot between the two imports has only one of them.
      const waiting = await until(
        (s) =>
          s.runs[0]?.nativeQuotaRetryAt > Date.now() &&
          s.runs[0].activity?.subagents?.items.length > 0,
      );
      const run = waiting.runs[0];
      assert.equal(run.status, "running");
      assert.equal(run.nativeQuotaWindowMinutes, 300);
      assert.equal(run.quotaWait, undefined);
      assert.equal(readFileSync(cwd + "/watchdog", "utf8"), "1");
      assert.equal(readFileSync(cwd + "/ceiling", "utf8"), "0");
      assert.equal(run.activity.subagents.items[0].status, "running");
      await restart();
      const recovered = await api("runs/" + runId);
      assert.equal(recovered.nativeQuotaRetryAt, run.nativeQuotaRetryAt);
      assert.equal(recovered.attempt, run.attempt);
      if (cancel) await api("runs/" + runId + "/cancel", {});
      else writeFileSync(cwd + "/available", "");
      const end = await until(
        (s) => s.runs[0]?.status === (cancel ? "cancelled" : "completed"),
      );
      assert.equal(end.runs[0].nativeQuotaRetryAt, undefined);
      assert.equal(end.runs[0].nativeQuotaWindowMinutes, undefined);
      assert.equal(end.runs[0].attempt, run.attempt);
      if (!cancel) {
        assert.equal(end.runs[0].result, "Resumed once");
        assert.equal(
          end.runs[0].activity.subagents.items[0].status,
          "completed",
        );
      }
      assert.equal(calls(cwd).length, 1);
      assert(!end.events.some((e: any) => e.topic === "run.waiting_quota"));
    },
  );

for (const [label, architect, watchdog, ceiling] of [
  [
    "another architect",
    { ...settings.architect, enabled: ["claude", "codex"] },
    undefined,
  ],
  [
    "disabled handoff",
    { ...settings.architect, autoHandoff: false },
    undefined,
  ],
  ["operator preference", settings.architect, "0", "45000"],
] as const)
  test("native retry defaults respect " + label, async (t) => {
    const f = await setup(
      { architect },
      {
        PATH: process.env.PATH,
        CLAUDE_CODE_RETRY_WATCHDOG: watchdog,
        CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: ceiling,
      },
    );
    t.after(f.close);
    await f.follow("native-settings");
    await f.until((s) => s.runs[0]?.status === "completed");
    assert.equal(
      readFileSync(f.cwd + "/watchdog", "utf8"),
      watchdog ?? "unset",
    );
    assert.equal(readFileSync(f.cwd + "/ceiling", "utf8"), ceiling ?? "0");
  });

test("a quota lookup completing after cancellation cannot resurrect a parked run", async (t) => {
  const { dir, cwd, follow, api, until, restart, close } =
    await setup(settings);
  t.after(close);
  const { runId } = await follow("limited");
  await until((s) => s.runs[0]?.status === "waiting_quota");
  const path = dir + "/claude";
  writeFileSync(
    path,
    readFileSync(path, "utf8").replace(
      'return log({type:"control_response"',
      `
  if(request.subtype==="get_usage"){
    fs.writeFileSync("probe-started","");
    const check=setInterval(()=>{
      if(fs.existsSync("release")){
        clearInterval(check);
        log({type:"control_response",response:{request_id,subtype:"success",response}})
      }
    },20)
    return
  }
  return log({type:"control_response"`,
    ),
  );
  const refresh = api("quota");
  await until(() => existsSync(dir + "/state/probe-started"));
  await api("runs/" + runId + "/cancel", {});
  writeFileSync(dir + "/state/release", "");
  assert.equal((await refresh).claude.state, "available");
  await restart();
  const stopped = await api("runs/" + runId);
  assert.equal(stopped.status, "cancelled");
  assert.equal(stopped.quotaWait, undefined);
  assert.equal(calls(cwd).length, 1);
});

test("workspace edits during the wait require a fresh user decision before resumption", async (t) => {
  const { follow, cwd, until, api, close } = await setup(settings);
  t.after(close);
  const { runId } = await follow("limited");
  await until((s) => s.runs[0]?.status === "waiting_quota");
  writeFileSync(cwd + "/new file", "external change");
  await api("quota");
  const review = await until((s) => s.runs[0]?.status === "waiting");
  const { questionId, question } = review.runs[0];
  assert.match(question, /workspace changed/);
  assert.equal(calls(cwd).length, 1);
  await api("runs/" + runId + "/answer", {
    questionId,
    text: "Keep the new file and continue",
  });
  await until((s) => s.runs[0].status === "completed");
  assert.equal(calls(cwd).length, 2);
  assert.match(calls(cwd)[1].input, /Keep the new file/);
});

test("read-only console inspection distinguishes live quota retries from a parked run", (t) => {
  const db = new Store();
  t.after(() => {
    db.db.exec("DELETE FROM owner");
    db.db.close();
  });
  const s = subject();
  db.create(s);
  const r = db.run(db.enqueue(s, "private request", true).runId);
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const inspect = () =>
    new Router(db, {
      id: id(),
      seq: 1,
      status: "running",
      text: "status",
    }).inspect(s.id).answer!;
  r.status = "running";
  r.attempt = id();
  r.nativeQuotaRetryAt = now + 60000;
  db.put("runs", r);
  const answer = inspect();
  assert.match(answer, /running · Client quota wait · next retry/);
  assert(answer.includes(new Date(now + 60000).toISOString()));
  assert.doesNotMatch(answer, /private request/);
  for (const change of [
    { nativeQuotaRetryAt: now },
    { cancel: true },
    { ended: now },
    { status: "waiting_quota" },
    { attempt: undefined },
  ]) {
    db.put("runs", { ...r, ...change });
    assert.doesNotMatch(inspect(), /Client quota wait/);
  }
  db.put("runs", { ...r, status: "completed", ended: now });
});

test("a reset schedules one check, unknown results back off and do not unlock the workspace", async (t) => {
  const db = new Store();
  t.after(() => {
    db.db.exec("DELETE FROM owner");
    db.db.close();
  });
  const d = testDispatcher(db, cfg);
  const s = subject();
  db.create(s);
  const r = db.run(db.enqueue(s, "work", true).runId);
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  d.quotas.record("claude", {
    state: "exhausted",
    checkedAt: now,
    windows: [{ resetsAt: now / 1000 + 10 }],
  });
  const probe = t.mock.method(d.quotas, "refresh", async () => {
    d.quotas.record("claude", {
      state: "unknown",
      checkedAt: now,
      windows: [],
    });
    return {};
  });
  d.tick();
  const wait = db.run(r.id);
  assert.equal(wait.status, "waiting_quota");
  assert.equal(wait.quotaWait?.checkAt, now + 10000);
  assert.equal(wait.attempt, undefined);
  assert.equal(probe.mock.callCount(), 0);
  assert(
    db
      .snapshot()
      .entries.some(
        (e) => e.subject === "main" && e.routing?.status === "waiting_quota",
      ),
  );
  assert.match(
    new Router(db, {
      id: id(),
      seq: 1,
      status: "running",
      text: "status",
    }).inspect(s.id).answer!,
    /Waiting for architect quota/,
  );
  d.tick();
  assert.equal(probe.mock.callCount(), 0);
  now += 10000;
  d.tick();
  d.tick();
  await flush();
  d.tick();
  assert.equal(probe.mock.callCount(), 1);
  assert.equal(db.run(r.id).quotaWait?.checkAt, now + 60000);
  assert.equal(db.run(r.id).attempt, undefined);
  const another = subject(s.cwd);
  db.create(another);
  const writer = db.run(db.enqueue(another, "other work").runId);
  const live = {
    ...writer,
    status: "uncertain",
    issue: "worker_lost",
  } as const;
  db.put("runs", live);
  d.quotas.record("claude", {
    state: "available",
    checkedAt: ++now,
    windows: [],
  });
  d.tick();
  assert.equal(db.run(r.id).status, "waiting_quota");
  assert.equal(db.run(r.id).attempt, undefined);
  db.put("runs", { ...writer, status: "failed" });
  writeFileSync(s.cwd + "/change", "edited");
  d.tick();
  assert.equal(db.run(r.id).status, "waiting");
  assert(
    history(db, s.id).some((e) => e.kind === "request" && e.text === r.text),
  );
});

test("wait verification handles a missing baseline and preserves answers without a second wake", (t) => {
  const db = new Store();
  t.after(() => {
    db.db.exec("DELETE FROM owner");
    db.db.close();
  });
  const d = testDispatcher(db, cfg);
  const s = subject();
  db.create(s);
  const r: Run = {
    id: id(),
    subject: s.id,
    text: "task",
    answer: "only tests",
    status: "queued",
    notify: true,
  };
  pause(db, s, r, d.quotas, ["claude"]);
  pause(db, s, r, d.quotas, ["claude"]);
  assert.equal(db.active().filter((row) => row.id === r.id).length, 1);
  r.quotaWait!.workspace = undefined;
  assert(!verify(db, s, r));
  assert.equal(r.status, "waiting");
  assert.equal(r.answer, undefined);
  assert(
    history(db, s.id).some(
      (e) => e.kind === "answer" && e.text === "only tests",
    ),
  );
  assert(
    db
      .snapshot()
      .entries.some(
        (e) => e.subject === "main" && e.text.includes("workspace changed"),
      ),
  );
  assert.equal(
    d.handoffs.prepare(db, cfg, d.quotas, s, { ...r, cancel: true }),
    false,
  );
});

test("workspace stamps include revisions, staged and untracked changes without reading link targets", () => {
  const s = subject();
  mkdirSync(s.cwd + "/sub");
  writeFileSync(s.cwd + "/sub/file", "initial");
  symlinkSync("missing", s.cwd + "/link");
  const mark = fingerprint(s);
  assert(mark);
  assert.equal(revision(s), undefined);
  assert.equal(fingerprint(s), mark);
  writeFileSync(s.cwd + "/sub/file", "changed");
  assert.notEqual(fingerprint(s), mark);
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=test@example.org",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: s.cwd, stdio: "ignore" },
    );
  git("init", "-q");
  assert.equal(revision(s), undefined);
  const untracked = fingerprint(s);
  assert(untracked);
  git("add", "sub/file", "link");
  const staged = fingerprint(s);
  assert(staged);
  assert.notEqual(staged, untracked);
  git("commit", "-qm", "test");
  const clean = fingerprint(s);
  assert(clean);
  assert.match(revision(s)!, /^[a-f0-9]{40,64}$/);
  assert.notEqual(clean, staged);
  assert.equal(fingerprint(s), clean);
  writeFileSync(s.cwd + "/sub/file", "modified");
  const dirty = fingerprint(s);
  assert(dirty);
  assert.notEqual(dirty, clean);
  writeFileSync(s.cwd + "/new file", "untracked");
  assert.notEqual(fingerprint(s), dirty);
  git("init", "-q", "nested");
  assert.equal(fingerprint(s), undefined);
  assert.equal(fingerprint({ ...s, cwd: s.cwd + "/sub/.." }), undefined);
  assert.equal(fingerprint({ ...s, cwd: s.cwd + "/missing" }), undefined);
});

test("a transfer records the Git revision without attributing unrelated edits", (t) => {
  const db = new Store();
  t.after(() => {
    db.db.exec("DELETE FROM owner");
    db.db.close();
  });
  const s = subject();
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: s.cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  git("init", "-q");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.org",
    "commit",
    "--no-gpg-sign",
    "--allow-empty",
    "-qm",
    "initial",
  );
  const head = git("rev-parse", "HEAD");
  writeFileSync(s.cwd + "/private", "unrelated");
  s.resume = true;
  s.generation = id();
  db.create(s);
  const r = db.run(db.enqueue(s, "Review").runId);
  const options = {
    ...cfg,
    architect: { ...cfg.architect, enabled: ["claude", "codex"] },
  };
  const d = testDispatcher(db, options);
  d.quotas.record("claude", {
    state: "exhausted",
    windows: [],
    checkedAt: Date.now(),
  });
  d.quotas.record("codex", {
    state: "available",
    windows: [],
    checkedAt: Date.now(),
  });
  assert(d.handoffs.prepare(db, options, d.quotas, s, r));
  const [observation] = history(db, s.id);
  assert.equal(observation.kind, "workspace");
  assert(observation.text.includes(head));
  assert.doesNotMatch(observation.text, /private|unrelated/);
});

test("an outstanding process group prevents release on an exhausted result", (t) => {
  const db = new Store();
  t.after(() => {
    db.db.exec("DELETE FROM owner");
    db.db.close();
  });
  const dispatcher = testDispatcher(db, cfg);
  const s = subject();
  db.create(s);
  const r: Run = {
    id: id(),
    subject: s.id,
    status: "running",
    text: "task",
    session: s.session,
    attempt: id(),
  };
  db.put("runs", r);
  db.put("attempts", { id: r.attempt!, run: r.id, started: Date.now() });
  const path = root + "/state/workers/" + r.attempt;
  writeFileSync(
    path + ".quota",
    JSON.stringify({ state: "exhausted", checkedAt: Date.now(), windows: [] }),
  );
  writeFileSync(
    path + ".done",
    JSON.stringify({ result: "", error: "limit", exhausted: true }),
  );
  writeFileSync(path + ".pid", JSON.stringify({ pid: process.pid }));
  dispatcher.observe(r);
  assert.equal(db.run(r.id).status, "uncertain");
  assert.equal(db.run(r.id).issue, "process_alive");
  assert.equal(db.run(r.id).quotaWait, undefined);
});

test("a changed workspace prevents a wake onto a different architect and preserves the parked binding", (t) => {
  const db = new Store();
  t.after(() => {
    db.db.exec("DELETE FROM owner");
    db.db.close();
  });
  const settings = {
    ...cfg,
    architect: { ...cfg.architect, enabled: ["claude", "codex"] },
  };
  const d = testDispatcher(db, settings);
  const s = subject();
  db.create(s);
  const r = db.run(db.enqueue(s, "review").runId);
  const now = Date.now();
  d.quotas.record("claude", {
    state: "exhausted",
    checkedAt: now,
    windows: [],
  });
  d.quotas.record("codex", { state: "exhausted", checkedAt: now, windows: [] });
  d.tick();
  assert.equal(db.run(r.id).status, "waiting_quota");
  d.quotas.record("codex", {
    state: "available",
    checkedAt: now + 1,
    windows: [],
  });
  writeFileSync(s.cwd + "/external", "edit");
  d.tick();
  assert.equal(db.run(r.id).status, "waiting");
  assert.equal(db.run(r.id).handoff, undefined);
  assert.equal(db.subject(s.id).adapter, "claude");
  assert.equal(db.subject(s.id).session, s.session);
});

test("restart can reconcile a pending exhaustion without a worker quota file", (t) => {
  const db = new Store();
  t.after(() => {
    db.db.exec("DELETE FROM owner");
    db.db.close();
  });
  const d = testDispatcher(db, cfg);
  const s = subject();
  db.create(s);
  const r = db.run(db.enqueue(s, "progress").runId);
  r.handoffPending = true;
  r.exhaustedAt = Date.now();
  r.attempt = id();
  db.put("runs", r);
  d.tick();
  assert.equal(db.run(r.id).status, "waiting_quota");
  assert(d.quotas.blocked("claude"));
  d.cfg = { ...cfg, architect: { ...cfg.architect, autoHandoff: false } };
  d.quotas.record("claude", {
    state: "available",
    checkedAt: r.exhaustedAt + 1,
    windows: [],
  });
  d.tick();
  assert.equal(db.run(r.id).status, "waiting_quota");
  d.action("/v1/runs/" + r.id + "/cancel", {});
  assert.equal(db.run(r.id).status, "cancelled");
});

test("the extended inspection covers archived gitfiles and refuses unsafe markers", () => {
  const s = subject();
  const dir = s.cwd + "/archive";
  mkdirSync(dir);
  writeFileSync(dir + "/.git", "gitdir: ../missing\n");
  assert.equal(fingerprint(s), undefined);
  const mark = fingerprint(s, "extended");
  assert(mark);
  assert.equal(fingerprint(s, "extended"), mark);
  writeFileSync(dir + "/nested", "edit");
  assert.notEqual(fingerprint(s, "extended"), mark);
  mkdirSync(s.cwd + "/missing");
  assert.equal(fingerprint(s, "extended"), undefined);
  writeFileSync(dir + "/.git", "invalid");
  assert.equal(fingerprint(s, "extended"), undefined);
  rmSync(dir + "/.git");
  symlinkSync("nested", dir + "/.git");
  assert.equal(fingerprint(s, "extended"), undefined);
  writeFileSync(s.cwd + "/.git", "gitdir: ../absent");
  assert.equal(fingerprint(s, "extended"), undefined);
});

test("an extended scan bounds a large ordinary tree without dropping late entries", () => {
  const s = subject();
  for (let i = 0; i < 12001; i++) writeFileSync(s.cwd + "/" + i, "");
  assert.equal(fingerprint(s), undefined);
  const mark = fingerprint(s, "extended");
  assert(mark);
  writeFileSync(s.cwd + "/9999", "changed");
  assert.notEqual(fingerprint(s, "extended"), mark);
});

for (const mode of ["match", "changed", "cancel", "overlap"] as const)
  test(
    "background quota inspection rechecks admission after restart: " + mode,
    async (t) => {
      let db = new Store();
      const s = subject();
      mkdirSync(s.cwd + "/archive");
      writeFileSync(s.cwd + "/archive/.git", "gitdir: ../missing");
      db.create(s);
      const { runId } = db.enqueue(s, "work");
      let d = testDispatcher(db, cfg);
      function stop() {
        d.handoffs.scans.stop();
        db.db.exec("DELETE FROM owner");
        db.db.close();
      }
      t.after(stop);
      const run = () => db.run(runId);
      const waitFor = async (done: () => boolean) => {
        for (let i = 0; i < 2000 && !done(); i++) {
          await delay(10);
          d.tick();
        }
        assert(done());
      };
      d.quotas.record("claude", {
        state: "exhausted",
        checkedAt: Date.now(),
        windows: [],
      });
      d.tick();
      assert(d.handoffs.scans.has(run()));
      assert.equal(run().status, "queued");
      await waitFor(() => run().status === "waiting_quota");
      const mark = run().quotaWait?.workspace;
      assert.match(mark!, /^extended:[0-9a-f]{64}$/);
      stop();
      db = new Store();
      d = testDispatcher(db, cfg);
      const starts: string[] = [];
      t.mock.method(d, "start", (r: Run, owner: Subject) => {
        if (!d.handoffs.prepare(db, cfg, d.quotas, owner, r)) return;
        starts.push(r.id);
        db.put("runs", { ...r, status: "completed" });
      });
      if (mode === "changed") writeFileSync(s.cwd + "/archive/new", "edited");
      d.quotas.record("claude", {
        state: "available",
        checkedAt: Date.now(),
        windows: [],
      });
      d.tick();
      assert(d.handoffs.scans.has(run()));
      assert.equal(run().quotaWait?.workspace, mark);
      if (mode === "cancel") d.action("/v1/runs/" + runId + "/cancel", {});
      if (mode === "overlap") {
        const other = subject(s.cwd);
        db.create(other);
        const writer = db.run(db.enqueue(other, "other").runId);
        db.put("runs", {
          ...writer,
          status: "uncertain",
          issue: "worker_lost",
        });
        d.tick();
        assert(!d.handoffs.scans.has(run()));
        writeFileSync(s.cwd + "/archive/other", "changed");
        db.put("runs", { ...writer, status: "completed" });
      }
      await waitFor(() => run().status !== "waiting_quota");
      d.tick();
      assert.equal(
        run().status,
        mode === "match"
          ? "completed"
          : mode === "cancel"
            ? "cancelled"
            : "waiting",
      );
      assert.deepEqual(starts, mode === "match" ? [runId] : []);
      assert(!d.handoffs.scans.has(run()));
    },
  );

test("workspace inspection stops at the time limit", (t) => {
  const s = subject();
  writeFileSync(s.cwd + "/file", "change");
  let now = 0;
  t.mock.method(performance, "now", () => (now += 2000));
  assert.equal(fingerprint(s), undefined);
});

test("newer evidence wins even if an in-flight lookup throws", async (t) => {
  const db = new Store();
  t.after(() => {
    db.db.exec("DELETE FROM owner");
    db.db.close();
  });
  const settings = {
    ...cfg,
    architect: { ...cfg.architect, enabled: ["claude", "codex"] },
  };
  const d = testDispatcher(db, settings);
  const s = subject();
  db.create(s);
  const r = db.run(db.enqueue(s, "follow up").runId);
  d.quotas.record("claude", {
    state: "exhausted",
    checkedAt: Date.now(),
    windows: [],
  });
  t.mock.method(d.quotas, "refresh", async () => {
    await flush();
    throw Error("disconnected");
  });
  assert.equal(d.handoffs.prepare(db, settings, d.quotas, s, r), false);
  d.quotas.record("codex", {
    state: "available",
    checkedAt: Date.now(),
    windows: [],
  });
  await flush();
  await flush();
  assert.equal(d.quotas.current("codex").state, "available");
});

test("an offline daemon reconciles an expired exhaustion receipt before requesting fresh availability", async (t) => {
  const db = new Store();
  t.after(() => {
    db.db.exec("DELETE FROM owner");
    db.db.close();
  });
  const d = testDispatcher(db, cfg);
  const s = subject();
  s.generation = id();
  s.through = 0;
  db.create(s);
  const r = db.run(db.enqueue(s, "original task").runId);
  const attempt = (r.attempt = id());
  r.generation = s.generation;
  r.session = s.session;
  r.status = "running";
  db.put("runs", r);
  const { prepare } = await import("../src/modules/sessions/index.ts");
  const { packet, source } = prepare(db, s, r, attempt, 5000);
  db.put("attempts", {
    id: attempt,
    run: r.id,
    started: Date.now() - 90000,
    generation: s.generation,
    packet,
    request: source,
  });
  const path = root + "/state/workers/" + attempt;
  writeFileSync(path + ".inputs", JSON.stringify({ [attempt]: "completed" }));
  writeFileSync(
    path + ".done",
    JSON.stringify({ result: "", error: "limit", exhausted: true }),
  );
  writeFileSync(
    path + ".quota",
    JSON.stringify({
      state: "exhausted",
      checkedAt: Date.now() - 80000,
      windows: [],
    }),
  );
  const probe = t.mock.method(d.quotas, "refresh", async () => {
    d.quotas.record("claude", {
      state: "unknown",
      checkedAt: Date.now(),
      windows: [],
    });
    return {};
  });
  d.tick();
  await flush();
  d.tick();
  const waiting = db.run(r.id);
  assert.equal(waiting.status, "waiting_quota");
  assert.equal(waiting.continuation, true);
  assert.equal(waiting.attempt, attempt);
  assert.equal(probe.mock.callCount(), 1);
  assert(d.quotas.blocked("claude"));
  assert.equal(db.subject(s.id).through, 1);
});

test("a multi-checkout workspace uses Git proofs, covers siblings and rejects changed linked worktrees", () => {
  const s = subject();
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=a@example.org",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: s.cwd, stdio: "ignore" },
    );
  git("init", "-q", "repo");
  git("-C", "repo", "commit", "--allow-empty", "-qm", "initial");
  git("-C", "repo", "worktree", "add", "--detach", "../trees/second", "HEAD");
  git("-C", "repo", "init", "-q", "child");
  git("-C", "repo/child", "commit", "--allow-empty", "-qm", "nested");
  const initial = fingerprint(s);
  assert(initial);
  assert.equal(fingerprint(s), initial);
  writeFileSync(s.cwd + "/repo/child/new", "1");
  const nested = fingerprint(s);
  assert(nested);
  assert.notEqual(nested, initial);
  writeFileSync(s.cwd + "/trees/second/new", "2");
  const second = fingerprint(s);
  assert(second);
  assert.notEqual(second, nested);
  writeFileSync(s.cwd + "/outside", "3");
  assert.notEqual(fingerprint(s), second);
  symlinkSync("repo", s.cwd + "/.git");
  assert.equal(fingerprint(s), undefined);
});
test("a transient comparison failure keeps its original proof and retries once across reload", (t) => {
  const db = new Store();
  t.after(() => db.db.close());
  const s = subject();
  db.create(s);
  const r = db.run(db.enqueue(s, "resume").runId);
  r.status = "waiting_quota";
  r.quotaWait = { since: Date.now(), workspace: fingerprint(s) };
  const unavailable = { ...s, cwd: s.cwd + "/missing" };
  assert(!verify(db, unavailable, r));
  const pending = db.run(r.id);
  assert(pending.quotaWait?.workspaceRetryAt);
  assert(!verify(db, s, pending));
  const now = pending.quotaWait.workspaceRetryAt;
  t.mock.method(Date, "now", () => now + 1);
  assert(verify(db, s, pending));
  const retry = db.run(r.id);
  assert(!verify(db, unavailable, retry));
  assert.equal(retry.status, "waiting");
});

test("closing a quota interval accounts once across restart and ignores selector polling", async () => {
  const { endQuotaWait } = await import("../src/core/wait-time.ts");
  const r: Run = {
    id: id(),
    text: "test",
    subject: id(),
    status: "waiting_quota",
    quotaWait: { since: 1000 },
  };
  endQuotaWait(r, 5000);
  endQuotaWait(r, 7000);
  assert.equal(r.quotaWaitMs, 4000);
  const saved = structuredClone(r);
  saved.quotaWait = { since: 8000, selector: "pending" };
  endQuotaWait(saved, 9000);
  assert.equal(saved.quotaWaitMs, 4000);
  saved.quotaWait = { since: 10000 };
  endQuotaWait(saved, 12000);
  assert.equal(saved.quotaWaitMs, 6000);
});
