import { test } from "node:test";
import assert from "node:assert/strict";
import { inChinese } from "./client-language.ts";
// @ts-expect-error Shared modules run directly without a compilation step.
import { hasChecks, readiness, version } from "../client/environment.js";

test("readiness separates what blocks work from what is only missing", () => {
  const report = {
    ready: false,
    checks: [
      { id: "fast", level: "ok" },
      { id: "architect.claude", level: "warning", issue: "missing" },
      {
        id: "delegation",
        level: "required",
        issue: "invalid",
        action: "aeolus setup delegation",
      },
      {
        id: "web.client",
        level: "warning",
        issue: "outdated",
        action: "Run pnpm build:web, then restart the daemon",
      },
      { id: "future.part", level: "warning", issue: "restart" },
    ],
  };
  const view = readiness(report);
  assert.deepEqual([view.title, view.issue], ["Setup required", true]);
  assert.deepEqual(
    view.rows.map((r: any) => [r.label, r.text, r.tone, r.command]),
    [
      ["Fast model", "Ready", undefined, undefined],
      ["Architect · claude", "Not installed", undefined, undefined],
      ["Delegation", "Invalid settings", "error", "aeolus setup delegation"],
      [
        "Web UI · client",
        "Rebuild needed",
        undefined,
        "Run pnpm build:web, then restart the daemon",
      ],
      ["future · part", "restart", undefined, undefined],
    ],
  );
  assert.equal(view.note, "These checks do not verify sign-in or quota.");
  const ready = readiness({ ready: true, checks: [] });
  assert.deepEqual(
    [ready.title, ready.issue],
    ["Local requirements met", false],
  );
  // A request that has not returned is not an issue. A failed one is.
  assert.deepEqual(
    [undefined, null].map((r) => {
      const { title, issue, note } = readiness(r);
      return [title, issue, note];
    }),
    [
      ["Checking local settings…", false, undefined],
      ["Checks unavailable", true, "aeolus doctor"],
    ],
  );
  const chinese = inChinese(() => readiness(report));
  assert.equal(chinese.title, "需要设置");
  assert.deepEqual(
    [chinese.rows[3].text, chinese.rows[3].command],
    ["需要重新构建", "请运行 pnpm build:web，然后重启守护进程"],
  );
  assert(hasChecks({ features: { environment: ["checks"] } }));
  for (const older of [undefined, {}, { features: {} }])
    assert.equal(hasChecks(older), false);
});

test("the source link names a commit only if it can exist", () => {
  const repository = "https://github.com/TroyMitchell911/Aeolus";
  const commit = "0123abc";
  const view = version({ version: "1.2.3", commit });
  assert.equal(view.source, repository + "/tree/0123abc");
  assert.deepEqual(
    view.lines.map((l: any) => [l.label, l.text]),
    [
      ["Version", "1.2.3"],
      ["Git commit", "0123abc"],
    ],
  );
  const dirty = version({ version: "1.2.3", commit, dirty: true });
  assert.equal(dirty.source, repository);
  assert.equal(dirty.lines[1].text, "0123abc-dirty");
  for (const other of [undefined, "", "main/../x"])
    assert.equal(version({ version: "1", commit: other }).source, repository);
  assert.equal(version({ version: "1" }).lines[1].text, "—");
});
