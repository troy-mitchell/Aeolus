import { test } from "node:test";
import assert from "node:assert/strict";
import { inChinese } from "./client-language.ts";
// @ts-expect-error Shared modules run directly without a compilation step.
import { identity } from "../client/appearance.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { recent, search } from "../client/search.js";

const project = (id: string, change = {}) => ({
  id,
  title: "Project " + id,
  cwd: "/work/" + id,
  adapter: "claude",
  ...change,
});
const snapshot = (change = {}) => ({
  subjects: [],
  entries: [],
  runs: [],
  ...change,
});
const plain = (before: string) => ({ before, match: "", after: "" });
const whole = ({ before, match, after }: any) => before + match + after;

test("search lists projects before messages and visits neither", () => {
  const state = snapshot({
    subjects: ["one", "two", "three"].map((id) => project(id)),
    entries: [
      ...Array.from({ length: 70 }, (_, i) => ({
        id: "e" + i,
        subject: "one",
        text: "Work item " + i + "!".repeat(200),
      })),
      { id: "e69", subject: "main", text: "work" },
      { subject: "gone", text: "WORK" },
    ],
  });
  const { groups, empty } = search(state, "  Work ");
  assert.equal(empty, undefined);
  assert.deepEqual(
    groups.map((g: any) => [g.key, g.label, g.rows.length]),
    [
      ["projects", "Projects", 3],
      ["messages", "Messages", 60],
    ],
  );
  const [projects, messages] = groups.map((g: any) => g.rows);
  assert.deepEqual(projects[0], {
    key: "subject-three",
    kind: "project",
    mark: identity({ id: "three" }),
    title: plain("Project three"),
    text: { before: "/", match: "work", after: "/three" },
    open: { id: "three" },
  });
  assert.deepEqual(
    messages.slice(0, 3).map((r: any) => [r.title.before, r.open]),
    [
      ["Subject", { id: "gone", entry: undefined }],
      ["Console", { id: "main", entry: "e69" }],
      ["Project one", { id: "one", entry: "e69" }],
    ],
  );
  const keys = [...projects, ...messages].map((r: any) => r.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const key of ["projects", "messages"]) {
    const selected = search(state, "work", key);
    assert.deepEqual(
      selected.groups,
      groups.filter((group: any) => group.key === key),
    );
  }
  assert.equal(search(state, "item 3!", "projects").groups.length, 0);
  assert(search(state, "item 3!", "projects").empty);
  assert.equal(search(state, " ", "messages").groups[0].key, "recent");
  assert.equal(messages[0].mark, undefined);
  assert.deepEqual(messages[2].mark, identity({ id: "one" }));
  // A group without a match has no heading either.
  assert.deepEqual(
    search(state, "item 3!").groups.map((g: any) => g.key),
    ["messages"],
  );
});

test("a name counts more than a directory, which can be missing", () => {
  const state = snapshot({
    subjects: [
      project("a", { title: "Shop" }),
      project("b", { title: "Other", cwd: "/shop/b" }),
      project("c", { title: "Undefined", cwd: undefined }),
    ],
  });
  const found = (query: string) =>
    search(state, query).groups.flatMap((g: any) =>
      g.rows.map((r: any) => r.open.id),
    );
  assert.deepEqual(found("shop"), ["a", "b"]);
  assert.deepEqual(found("undefined"), ["c"]);
  // Not from the end of one into the start of the other.
  assert.deepEqual(found("shop /work"), []);
});

test("a row shows the text around the match", () => {
  const text = (text: string, query: string) =>
    search(snapshot({ entries: [{ subject: "main", text }] }), query).groups[0]
      .rows[0].text;
  assert.deepEqual(text("First\n\n- last\n", "LAST"), {
    before: "First · ",
    match: "last",
    after: "",
  });
  const long = text(
    "word ".repeat(400) + "the needle" + " more".repeat(400),
    "needle",
  );
  assert.equal(long.before, "…word word word the ");
  assert.equal(long.match, "needle");
  assert.equal(long.after.length, 160);
  // Without spaces there are only characters, and none of them is halved.
  const chinese = text(
    "退款通知".repeat(40) + "😀".repeat(30) + "竞态",
    "竞态",
  );
  assert.equal(chinese.before, "…" + "😀".repeat(20));
  // The query is a text and no pattern.
  assert.equal(text("call f(x) [1] twice", "f(x) [").match, "f(x) [");
  // Lower case of the first letter is longer than the letter.
  assert.equal(whole(text("İzmir İ needle", "needle")), "İzmir İ needle");
  assert.equal(text("İzmir İ needle", "needle").match, "needle");
  const title = search(
    snapshot({ subjects: [project("a", { title: "x".repeat(50) + " end" })] }),
    "end",
  ).groups[0].rows[0].title;
  assert.deepEqual(title, { before: "…", match: "end", after: "" });
});

test("a row shows the words of a reply and the end of a long path", () => {
  const text = (text: string, query: string) =>
    whole(
      search(snapshot({ entries: [{ subject: "main", text }] }), query)
        .groups[0].rows[0].text,
    );
  assert.equal(
    text(
      "The **retry limit** is in [the notes](https://a.example/b).",
      "retry",
    ),
    "The retry limit is in the notes.",
  );
  // Far into a long reply, and what is no marker stays.
  assert.equal(
    text("**Before** " + "word ".repeat(900) + "**needle** 2*3", "needle"),
    "…word word word needle 2*3",
  );
  // Only the markers match.
  assert.equal(text("**Done**", "**"), "Done");
  const path = (cwd: string, query = "") =>
    whole(
      search(snapshot({ subjects: [project("a", { cwd })] }), query).groups[0]
        .rows[0].text,
    );
  const long = "/home/someone/work/clients/example/services/checkout";
  assert.equal(path(long), "…/clients/example/services/checkout");
  assert.equal(path(long, "Project"), "…/clients/example/services/checkout");
  // The part that was looked for is not cut away.
  assert.equal(path(long, "someone"), long);
  assert.equal(path("/" + "x".repeat(60)), "…" + "x".repeat(37));
  assert.equal(path("/home/someone/checkout"), "/home/someone/checkout");
});

test("without a query the projects used last are offered", () => {
  const subjects = Array.from({ length: 10 }, (_, i) => project("p" + i));
  const state = snapshot({
    subjects,
    entries: [
      { subject: "p3", text: "", at: 500 },
      { subject: "p1", text: "", at: 900 },
      { subject: "main", text: "", at: 2000 },
      { subject: "p1", text: "", at: 100 },
    ],
    runs: [
      { subject: "p5", started: 100, ended: 1000 },
      { subject: "p2", started: 600 },
      { subject: "p9", started: 50, ended: null },
    ],
  });
  const order = ["p5", "p1", "p2", "p3", "p9", "p8", "p7", "p6", "p4", "p0"];
  assert.deepEqual(
    recent(state).map((s: any) => s.id),
    order,
  );
  for (const query of ["", " \n"]) {
    const { groups, empty } = search(state, query);
    assert.equal(empty, undefined);
    assert.deepEqual(
      groups.map((g: any) => [g.label, g.rows.map((r: any) => r.open.id)]),
      [["Recent projects", order.slice(0, 8)]],
    );
    assert.deepEqual(groups[0].rows[0].text, plain("/work/p5"));
  }
  assert.equal(subjects[0].id, "p0");
});

test("an empty result says why", () => {
  assert.deepEqual(search(snapshot(), ""), {
    groups: [],
    empty: {
      title: "No projects yet",
      hint: "Start a new project to see it here.",
    },
  });
  const state = snapshot({ subjects: [project("a")] });
  assert.deepEqual(search(state, " Missing "), {
    groups: [],
    empty: {
      title: "No matches for “Missing”",
      hint: "Try part of a title, a directory or a message.",
    },
  });
  assert.equal(
    inChinese(() => search(state, "abc").empty.title),
    "没有找到 “abc”",
  );
});
