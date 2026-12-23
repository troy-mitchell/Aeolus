import { test } from "node:test";
import assert from "node:assert/strict";
import { inChinese } from "./client-language.ts";
import {
  createProject,
  directories,
  projectForm,
  projectValues,
  refusedProject,
  suggestions,
  // @ts-expect-error Shared modules run directly without a compilation step.
} from "../client/project.js";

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
      label: "Codex",
      detail: "Default model",
      levels: [{ value: "", label: "Default" }],
    },
    {
      value: "claude",
      label: "Claude",
      detail: "sample",
      levels: [
        { value: "", label: "Default · high" },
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
  const cwd = "Enter a directory";
  const text = "Enter a message";
  for (const [change, missing] of [
    [{ cwd: " " }, { cwd }],
    [{ text: "\n" }, { text }],
    [
      { cwd: "", text: "" },
      { cwd, text },
    ],
  ])
    assert.deepEqual(createProject({ ...values, ...change }), { missing });
});

test("the directories in use are offered, the last one first", () => {
  const folders = ["shop", "web/api", "shop", "lab/api", "docs", "tools", "x"];
  const known = directories({
    subjects: [
      ...folders.map((folder, i) => ({ id: "p" + i, cwd: "/w/" + folder })),
      { id: "older" },
    ],
    entries: folders.map((_, i) => ({ subject: "p" + i, at: i + 1 })),
    runs: [{ subject: "p0", started: 100 }],
  });
  const all = ["shop", "x", "tools", "docs", "lab/api", "web/api"];
  assert.deepEqual(
    known,
    all.map((folder) => "/w/" + folder),
  );
  const offered = (typed: string) =>
    suggestions(known, typed).map((s: any) => s.label + (s.chosen ? "!" : ""));
  assert.deepEqual(offered(""), ["shop", "x", "tools", "docs", "api"]);
  // The same name twice needs more of the path.
  assert.deepEqual(offered("API"), ["lab/api", "web/api"]);
  assert.deepEqual(offered(" ~/shop/ "), ["shop"]);
  assert.deepEqual(offered("/elsewhere"), []);
  // A chosen one leaves the others where they are.
  assert.deepEqual(offered("/w/tools"), ["shop", "x", "tools!", "docs", "api"]);
  assert.deepEqual(offered("/w/web/api"), ["api!"]);
  assert.deepEqual(suggestions(known, "docs"), [
    { cwd: "/w/docs", label: "docs", chosen: false },
  ]);
  assert.deepEqual(suggestions([], ""), []);
});

test("a kept form returns with what is still offered", () => {
  const offer = (adapter: string, levels: string[], change = {}) => ({
    adapter,
    levels,
    ...change,
  });
  const form = (...profiles: object[]) => projectForm({ profiles });
  const both = form(
    offer("codex", ["low"]),
    offer("claude", ["low", "high"], { preferred: true }),
  );
  const kept = {
    cwd: "~/shop",
    title: "Shop",
    text: "Fix it",
    architect: "codex",
    level: "low",
  };
  assert.deepEqual(projectValues(both, kept), kept);
  assert.deepEqual(projectValues(both), {
    cwd: "",
    title: "",
    text: "",
    architect: "claude",
    level: "",
  });
  // The typed text stays when the choice beside it is gone.
  assert.deepEqual(projectValues(form(offer("claude", ["high"])), kept), {
    ...kept,
    architect: "claude",
    level: "",
  });
  assert.equal(projectValues(form(), kept).architect, "");
  assert.equal(projectValues(form(), kept).text, "Fix it");
});

test("a refusal is explained at the directory if that is the reason", () => {
  for (const [note, cwd] of [
    [
      "Error: ENOENT: no such file or directory, lstat '/tmp/missing'",
      "This directory does not exist",
    ],
    ["Error: Invalid working directory", "This directory does not exist"],
    [
      "Error: EACCES: permission denied, lstat '/root/a'",
      "The daemon cannot open this directory",
    ],
    ["Error: Specify an absolute working directory", "Start with / or ~/"],
    [
      "Error: Cannot run in an application data directory",
      "Aeolus keeps its own data in this directory",
    ],
  ])
    assert.deepEqual(refusedProject(note), { cwd });
  for (const note of ["Offline. Draft kept.", "Response not confirmed"])
    assert.deepEqual(refusedProject(note), { form: note });
});
