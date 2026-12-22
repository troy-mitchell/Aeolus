import { test } from "node:test";
import assert from "node:assert/strict";
import { inChinese } from "./client-language.ts";
// @ts-expect-error Shared modules run directly without a compilation step.
import { createProject, projectForm } from "../client/project.js";

const features = { environment: ["requiresConsole"] };

test("a new project offers each architect's own effort levels", () => {
  const profiles = [
    { adapter: "codex", model: null, levels: [] },
    {
      adapter: "claude",
      model: "sample",
      preferred: true,
      effort: "high",
      levels: ["low", "high"],
    },
  ];
  const form = projectForm({ profiles, mainstage: true });
  assert.equal(form.architect, "claude");
  assert.deepEqual(form.architects, [
    {
      value: "codex",
      label: "codex · Default model",
      levels: [{ value: "", label: "Default" }],
    },
    {
      value: "claude",
      label: "claude · sample",
      levels: [
        { value: "", label: "high" },
        { value: "low", label: "low" },
        { value: "high", label: "high" },
      ],
    },
  ]);
  const closed = projectForm({ profiles, mainstage: false, features });
  assert.equal(closed.title, "Setup required");
  assert.equal(closed.notice, "Console disabled · Run aeolus setup console");
  // An older daemon starts projects without a console.
  assert.equal(projectForm({ profiles, mainstage: false }).notice, undefined);
  assert.equal(
    inChinese(() => projectForm({ profiles }).title),
    "新建项目",
  );
});

test("a project needs a directory and a message", () => {
  const values = {
    cwd: " ~/shop ",
    title: "",
    text: " Fix it\n",
    architect: "claude",
    level: "",
  };
  assert.deepEqual(createProject(values), {
    request: {
      path: "projects/create",
      body: {
        cwd: "~/shop",
        text: " Fix it\n",
        title: "",
        profile: "claude",
        level: undefined,
      },
    },
  });
  assert.equal(
    createProject({ ...values, level: "low" }).request.body.level,
    "low",
  );
  for (const change of [{ cwd: " " }, { text: "\n" }])
    assert.deepEqual(createProject({ ...values, ...change }), {
      error: "Enter a directory and a message",
    });
});
