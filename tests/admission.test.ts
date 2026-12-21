import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { setup, fixtureModels, calls } from "./fixture.ts";

for (const [name, options, failure] of [
  [
    "missing Fast",
    { models: undefined },
    /fast unconfigured.*aeolus setup console/,
  ],
  [
    "disabled console",
    { modules: { mainstage: { enabled: false } } },
    /fast disabled.*aeolus setup console/,
  ],
  [
    "missing credential",
    {
      models: {
        fast: { ...fixtureModels.fast, apiKeyEnv: "UNSET_TEST_SECRET" },
      },
    },
    /fast credential.*aeolus setup console/,
  ],
  [
    "missing architect",
    { architect: { adapter: "codex" } },
    /architect.codex missing.*aeolus setup architect/,
  ],
] as const)
  test(
    name +
      " rejects new console, project and direct work before recording text",
    async (t) => {
      const f = await setup(options, { PATH: "/nonexistent" });
      t.after(f.close);
      const text = "do not store this request";
      await assert.rejects(f.api("mainstage/send", { text }), failure);
      await assert.rejects(
        f.api("projects/create", { cwd: f.cwd, text }),
        failure,
      );
      assert.equal((await f.api()).subjects.length, 0);
      await assert.rejects(f.follow(text), failure);
      const s = await f.api();
      assert.equal(s.subjects.length, 1); // The test seeded this subject.
      for (const key of ["runs", "inputs", "entries", "exchanges"])
        assert.equal(s[key].length, 0, key);
    },
  );

test("a missing optional architect only blocks explicit selection", async (t) => {
  const f = await setup({}, { PATH: "/nonexistent" });
  t.after(f.close);
  await assert.rejects(
    f.api("projects/create", { cwd: f.cwd, text: "select", profile: "codex" }),
    /architect.codex missing/,
  );
  assert.equal((await f.api()).subjects.length, 0);
});

test("a configuration regression leaves prior receipts, answers and cancellation usable", async (t) => {
  const f = await setup();
  t.after(f.close);
  const path = "projects/create";
  const body = { text: "ask", cwd: f.cwd, requestId: crypto.randomUUID() };
  const initial = await f.api(path, body);
  const other = await f.follow("ask");
  const s = await f.until(
    (s) =>
      s.runs.length === 2 && s.runs.every((r: any) => r.status === "waiting"),
  );
  writeFileSync(f.dir + "/config/config.json", "{}");
  await f.restart();
  assert.deepEqual(await f.api(path, body), initial);
  await f.api("runs/" + other.runId + "/cancel", {});
  await f.api("runs/" + initial.runId + "/answer", {
    text: "continue",
    questionId: s.runs[0].questionId,
  });
  const done = await f.until(
    (s) =>
      s.runs[0]?.status === "completed" && s.runs[1]?.status === "cancelled",
  );
  assert.equal(done.subjects.length, 2);
  assert.equal(calls(f.cwd).length, 3);
  const send = "subjects/" + initial.subjectId + "/send";
  const data = { text: "next", requestId: crypto.randomUUID() };
  await assert.rejects(f.api(send, data), /aeolus setup console/);
  assert.equal((await f.api()).runs.length, 2);
  writeFileSync(
    f.dir + "/config/config.json",
    JSON.stringify({ models: fixtureModels }),
  );
  await f.restart();
  const next = await f.api(send, data);
  assert.deepEqual(await f.api(send, data), next);
  await f.until((s) => s.runs[2]?.status === "completed");
  assert.equal(calls(f.cwd).length, 4);
});
