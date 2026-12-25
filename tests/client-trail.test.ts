import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Shared modules run directly without a compilation step.
import * as trail from "../client/trail.js";

const { home, passed, place, address, exists, floats, same } = trail;
const page = (page: string) => ({ page, subject: "main" });
const project = (subject: string) => ({ page: "chat", subject });

test("an address names the place it was made from", () => {
  for (const at of [
    home,
    page("inbox"),
    page("settings"),
    project("7b1c-22"),
    project("a/b#c d%"),
  ])
    assert.deepEqual(place(address(at)), at, address(at));
  assert.equal(address(home), "");
  // A page keeps the last conversation, but its address does not name it.
  assert.equal(address({ page: "inbox", subject: "one" }), "#inbox");
});

test("the old address of the usage opens it above the console", () => {
  assert.deepEqual(place("#usage"), { ...home, usage: true });
  // It is no place, so nothing leads back to it.
  assert.equal(address(place("#usage")), "");
  assert(same(place("#usage"), home));
});

test("an unknown address is the console", () => {
  for (const hash of [
    "",
    "#",
    "#chat",
    "#nothing",
    "#project",
    "#project/",
    "#project/%E0%A4%A",
    "#inbox/more",
    "#usage/more",
    "#settings?x",
    "# inbox",
  ])
    assert.deepEqual(place(hash), home, hash);
});

test("a place exists as long as its project or its page does", () => {
  const state = { subjects: [{ id: "one" }] };
  assert.equal(exists(state, home), true);
  assert.equal(exists(state, project("one")), true);
  assert.equal(exists(state, project("two")), false);
  assert.equal(exists(state, page("inbox")), true);
  assert.equal(exists(state, page("settings")), true);
});

test("a project floats above the console and nowhere else", () => {
  assert.equal(floats(home, "one"), true);
  // The inbox and the settings are a step from the console.
  assert.equal(floats(page("inbox"), "one"), true);
  // Inside a project the list changes the project, also from a page.
  assert.equal(floats(project("two"), "one"), false);
  assert.equal(floats({ page: "inbox", subject: "two" }, "one"), false);
  // The console takes the page, wherever it is chosen.
  assert.equal(floats(home, "main"), false);
  assert.equal(floats(project("one"), "main"), false);
});

test("the last conversation makes no other page of a page", () => {
  assert(same(page("inbox"), { page: "inbox", subject: "one" }));
  assert(!same(page("inbox"), page("settings")));
  assert(!same(project("one"), project("two")));
});

test("the way back has each place once and ends at the console", () => {
  const [one, two, inbox] = [project("one"), project("two"), page("inbox")];
  let past = passed([], home, one);
  past = passed(past, one, two);
  past = passed(past, two, inbox);
  assert.deepEqual(past, [home, one, two]);
  // Between the same places it does not grow.
  past = passed(past, inbox, one);
  assert.deepEqual(past, [home, two, inbox]);
  past = passed(past, one, two);
  assert.deepEqual(past, [home, inbox, one]);
  // Choosing the console begins anew. A link into it is one more step.
  assert.deepEqual(passed(past, two, home), []);
  assert.deepEqual(passed(past, two, home, true), [inbox, one, two]);
});

test("a phone goes back to what still exists, then to the console", () => {
  const shown: object[] = [];
  const gone = new Set(["two"]);
  const way = trail.trail((place: any) => {
    if (gone.has(place.subject)) return false;
    shown.push(place);
    return true;
  });
  const [one, two, inbox] = [project("one"), project("two"), page("inbox")];
  assert.equal(way.start(), undefined);
  // The end of the way leaves the app.
  assert.equal(way.returns(home), false);
  way.enter(home, one, false);
  way.enter({ ...one, state: {} }, two, false);
  way.enter(two, inbox, false);
  assert.equal(way.returns(inbox), true);
  assert.equal(way.back(), true);
  assert.deepEqual(shown, [one]);
  assert.equal(way.back(), true);
  assert.deepEqual(shown, [one, home]);
  assert.equal(way.back(), false);
  // A place without a way, for example after its last one is gone.
  assert.equal(way.returns(one), true);
  way.enter(home, one, false);
  way.clear();
  assert.equal(way.returns(home), false);
  // A deleted conversation must not cost a press on the way out.
  way.enter(two, home, true);
  assert.equal(way.returns(home), true);
  way.prune((place: any) => !gone.has(place.subject));
  assert.equal(way.returns(home), false);
});
