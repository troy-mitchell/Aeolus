import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as settle } from "node:timers/promises";
import { call, consoleFixture, project } from "./console-fixture.ts";
import type { Subject } from "../src/core/db.ts";
import type { Inference } from "../src/contracts/model.ts";
import { subjectIcons } from "../src/core/appearance.ts";

const { readSuggestion } = await import("../src/modules/mainstage/titles.ts");
const { browserState } = await import("../src/server/browser-state.ts");

function subject(): Subject {
  return {
    id: crypto.randomUUID(),
    title: "Draft",
    cwd: project,
    key: project,
    adapter: "claude",
    session: crypto.randomUUID(),
    resume: true,
    turns: 3,
  };
}

test("a title may suggest only an installed mark, never drawing instructions", () => {
  for (const icon of subjectIcons)
    assert.deepEqual(
      readSuggestion(JSON.stringify({ title: "地图优化", icon })),
      { title: "地图优化", icon },
    );
  assert.deepEqual(readSuggestion(" Plain title\n"), { title: "Plain title" });
  for (const icon of [
    null,
    {},
    ["radio"],
    "__proto__",
    "x.svg",
    "https://invalid.example",
    " Radio ",
    "<svg/>",
  ])
    assert.deepEqual(
      readSuggestion(JSON.stringify({ title: "Sync", icon, color: "red" })),
      { title: "Sync" },
    );
  for (const title of [
    null,
    {},
    123,
    "",
    "a".repeat(81),
    "multi\nline",
    "token=unused-example-123456789",
    "\u202ehidden",
  ])
    assert.throws(() =>
      readSuggestion(JSON.stringify({ title, icon: "book" })),
    );
  for (const input of [
    "{",
    "{}",
    '{"title":"cut',
    "{".repeat(1100),
    "line\nbreak",
  ])
    assert.throws(() => readSuggestion(input));
});

test("a late title saves its suggestion without overriding choices or an active binding", async (t) => {
  const gate = Promise.withResolvers<Inference>();
  const f = consoleFixture(t, () => gate.promise);
  const a = subject(),
    b = subject();
  f.db.create({ ...a, naming: "ready" });
  f.db.create(b);
  f.db.entry(a.id, "You", "Map startup");
  f.stage.tick();
  await settle();
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].kind, "title");
  assert.match(f.requests[0].system, /mountain/);
  const configure = (appearance: object) =>
    f.dispatcher.action(`/v1/subjects/${a.id}/configure`, { appearance });
  const read = browserState(f.dispatcher);
  const before = read("");
  const receipt = configure({ icon: "radio", color: "mint" });
  const after = read(before.revision);
  assert.equal(receipt.throughSeq, f.db.seq());
  assert.deepEqual((after.patch?.subjects as any).edits[0][1].appearance, {
    icon: "radio",
    color: "mint",
  });
  const working = { ...f.db.subject(a.id), session: crypto.randomUUID() };
  f.db.put("subjects", working);
  gate.resolve({ text: '{"title":"Map launch","icon":"mountain"}' });
  await settle();
  const actual = f.db.subject(a.id);
  assert.deepEqual(actual, {
    ...working,
    naming: "generated",
    title: "Map launch",
    titleIcon: "mountain",
  });
  assert.deepEqual(f.db.subject(b.id), b);
  f.restart();
  f.stage.tick();
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.db.subject(a.id), actual);
  configure({ icon: null });
  assert.deepEqual(f.db.subject(a.id).appearance, { color: "mint" });
  configure({ color: null });
  assert(!Object.hasOwn(f.db.subject(a.id), "appearance"));
  assert.equal(f.db.subject(a.id).titleIcon, "mountain");
});

test("regeneration changes the recommendation only and manual naming keeps both choices", async (t) => {
  const a = subject();
  const f = consoleFixture(t, (request, exchangeId) => {
    if (request.kind === "title")
      return { text: '{"title":"Inspect database","icon":"database"}' };
    return call("manage_subject", {
      exchangeId,
      subjectId: a.id,
      ...(request.text.startsWith("Rename")
        ? { operation: "rename", title: "Storage" }
        : { operation: "regenerate" }),
    });
  });
  f.db.create({
    ...a,
    titleIcon: "book",
    appearance: { icon: "flask", color: "teal" },
  });
  f.db.entry(a.id, "You", "Check the database");
  assert.equal((await f.ask("Regenerate the title for Draft")).kind, "managed");
  assert.equal(f.db.subject(a.id).title, "Inspect database");
  assert.equal(
    (await f.ask("Rename Inspect database to Storage")).kind,
    "managed",
  );
  assert.equal(f.db.subject(a.id).title, "Storage");
  assert.deepEqual(f.db.subject(a.id).appearance, {
    icon: "flask",
    color: "teal",
  });
  assert.equal(f.db.subject(a.id).titleIcon, "database");
  assert.equal(f.requests.filter((r) => r.kind === "title").length, 1);
});

test("appearance has a closed, atomic patch independent of delegation and request replay", (t) => {
  const f = consoleFixture(t, () => assert.fail("no inference"));
  const a = subject();
  f.db.create({ ...a, delegation: "off" });
  const apply = (body: object) =>
    f.dispatcher.action(`/v1/subjects/${a.id}/configure`, { ...body });
  const first = { appearance: { icon: "terminal" } };
  const start = f.db.seq();
  for (const patch of [
    null,
    [],
    {},
    false,
    12,
    { icon: "constructor" },
    { icon: "database", color: "#0088ff" },
    { x: 1 },
    { color: [] },
    { color: "jade" },
    { icon: "book", image: "data:" },
  ])
    assert.throws(
      () => apply({ appearance: patch }),
      /Unknown conversation setting/,
    );
  for (const other of [
    { delegation: "off" },
    { text: "extra" },
    { title: "oops" },
    { profile: "foo" },
  ])
    assert.throws(
      () => apply({ ...first, ...other }),
      /Unknown conversation setting/,
    );
  assert.equal(f.db.seq(), start);
  assert.throws(
    () =>
      f.db.tx(() => {
        apply(first);
        throw Error("abort");
      }),
    /abort/,
  );
  assert.equal(f.db.seq(), start);
  assert.equal(f.db.subject(a.id).appearance, undefined);
  const receipt = () => f.db.once("client-1", "first", () => apply(first));
  const saved = receipt();
  assert.equal(f.db.seq(), start + 1);
  apply(first);
  assert.equal(f.db.seq(), start + 1);
  apply({ appearance: { color: "rose" } });
  apply({ appearance: { icon: "globe" } });
  assert.deepEqual(receipt(), saved);
  assert.throws(
    () => f.db.once("client-1", "different", () => apply(first)),
    /conflict/,
  );
  const final = f.db.subject(a.id);
  assert.deepEqual(final, {
    ...a,
    delegation: "off",
    appearance: { icon: "globe", color: "rose" },
  });
  assert.equal(f.db.active().length, 0);
  for (const unavailable of [{ detached: true }, { removing: "pending" }]) {
    f.db.put("subjects", { ...final, ...unavailable });
    assert.throws(() => apply(first), /detached|deletion/);
  }
});

test("old records need no migration and older whole-record edits preserve display hints", (t) => {
  const f = consoleFixture(t, () => assert.fail("no backfill"));
  const a = subject();
  f.db.create(a);
  const version = () => f.db.db.prepare("PRAGMA user_version").get();
  const original = version();
  f.restart();
  assert.deepEqual(f.db.subject(a.id), a);
  f.dispatcher.action(`/v1/subjects/${a.id}/configure`, {
    appearance: { color: "mint" },
  });
  const raw = () =>
    JSON.parse(
      String(
        f.db.db.prepare("SELECT body FROM subjects WHERE id=?").get(a.id)!.body,
      ),
    );
  const old = raw();
  old.title = "Edited elsewhere";
  f.db.db
    .prepare("UPDATE subjects SET body=? WHERE id=?")
    .run(JSON.stringify(old), a.id);
  f.restart();
  assert.deepEqual(f.db.subject(a.id), {
    ...a,
    title: "Edited elsewhere",
    appearance: { color: "mint" },
  });
  assert.deepEqual(version(), original);
  // A newer daemon might know a different icon. Never copy its untrusted value to a client.
  f.db.db
    .prepare("UPDATE subjects SET body=? WHERE id=?")
    .run(
      JSON.stringify({
        ...old,
        titleIcon: "../bad",
        appearance: { ...old.appearance, icon: "<svg>", extra: 1 },
      }),
      a.id,
    );
  const shown = f.db.snapshot().subjects.find((s) => s.id === a.id)!;
  assert.deepEqual(shown.appearance, { color: "mint" });
  assert.equal(shown.titleIcon, undefined);
  f.dispatcher.action(`/v1/subjects/${a.id}/configure`, {
    appearance: { color: "rose" },
  });
  assert.deepEqual(raw().appearance, {
    color: "rose",
    icon: "<svg>",
    extra: 1,
  });
});
