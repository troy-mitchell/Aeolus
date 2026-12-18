import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./fixture.ts";
test("explicit project creation pins an enabled profile and keeps its effort through restart", async (t) => {
  const { api, cwd, close, restart, until } = await setup({
    architect: { adapter: "claude", enabled: ["claude"], model: "fixture" },
  });
  t.after(close);
  assert.equal((await api()).profiles[0].model, "fixture");
  const path = "projects/create",
    data = {
      cwd,
      text: "first",
      profile: "claude",
      level: "high",
      requestId: crypto.randomUUID(),
    };
  for (const invalid of [
    { profile: "unknown" },
    { level: "bogus" },
    { model: "override" },
    { cwd: "relative" },
  ])
    await assert.rejects(api(path, { ...data, ...invalid }));
  const out = await api(path, data);
  assert.deepEqual(await api(path, data), out);
  await assert.rejects(api(path, { ...data, text: "another" }));
  await until((s) => s.runs[0]?.status === "completed");
  await restart();
  const s = await api();
  assert.equal(s.subjects.length, 1);
  assert.equal(s.subjects[0].model, "fixture");
  assert.deepEqual(s.subjects[0].effortPreference, {
    adapter: "claude",
    level: "high",
  });
  await assert.rejects(
    api("subjects/" + out.subjectId + "/send", {
      text: "x",
      profile: "claude",
    }),
  );
});
