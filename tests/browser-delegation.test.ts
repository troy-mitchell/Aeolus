import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// @ts-expect-error Browser modules run directly without a compilation step.
import * as web from "../client/delegation.js";

const zh = JSON.parse(readFileSync("ui/zh-CN.json", "utf8"));
const MAY = "The architect may delegate according to delegation.yaml.";
const NONE = "No assignments are configured in delegation.yaml.";
const QUIET = "Aeolus jobs are off. Native subagents may still run.";
const IN_FLIGHT =
  "Delegation is off. Running jobs finish first, then the architect takes over. Jobs not yet started are withdrawn.";
const LOST = "Not confirmed. Switch again to retry the same change.";
const CHANGED = "Delegation changed again. Showing the latest value.";
const OFFLINE = "Offline. Try again after reconnecting.";

function configurable(): any {
  return {
    throughSeq: 10,
    features: { subjects: ["configure"] },
    delegationAvailable: true,
    subjects: [
      { id: "child", delegation: "off" },
      { id: "busy", delegation: "off" },
      { id: "quiet", delegation: "off" },
      { id: "idle" },
    ],
    runs: [
      { id: "p", subject: "busy", status: "delegated" },
      { id: "pc", subject: "child", status: "running" },
      { id: "c", subject: "child", status: "queued", parent: "pc" },
    ],
  };
}
// The next snapshot, as the daemon publishes it. "On" is an absent field.
function next(state: any, id: string, value?: string, throughSeq?: number) {
  const copy = structuredClone(state);
  copy.throughSeq = throughSeq ?? copy.throughSeq + 1;
  const subject = copy.subjects.find((s: any) => s.id === id);
  if (value) subject.delegation = value;
  else delete subject.delegation;
  return copy;
}
// One open view. Requests are numbered so reuse is visible.
function open(id: string) {
  const change = web.delegationSwitch(id);
  let ids = 0;
  const press = (state: any, online = true) =>
    change.begin(state, online, () => "request-" + ++ids);
  return { ...change, press };
}

test("the switch needs the daemon's offer, and marks follow stored state without it", () => {
  const state = configurable();
  assert.equal(web.supported(state), true);
  for (const features of [
    undefined,
    {},
    { subjects: [] },
    { inbox: ["ignore"] },
  ])
    assert.equal(web.supported({ ...state, features }), false);
  assert.equal(web.supported(null), false);
  const expected = [
    ["child", true],
    ["busy", true],
    ["quiet", false],
  ];
  assert.deepEqual([...web.marks(state)], expected);
  assert.deepEqual([...web.marks({ ...state, features: {} })], expected);
});

test("each value names its effect, and only unsettled delegated work counts as in flight", () => {
  const state = configurable();
  for (const [id, value, inFlight, effect] of [
    ["idle", "on", false, MAY],
    ["quiet", "off", false, QUIET],
    ["busy", "off", true, IN_FLIGHT],
    ["child", "off", true, IN_FLIGHT],
  ])
    assert.deepEqual(web.view(state, id), { value, inFlight, effect });
  for (const [status, inFlight] of Object.entries({
    running: true,
    queued: true,
    waiting_quota: true,
    uncertain: true,
    completed: false,
    failed: false,
    cancelled: false,
  })) {
    state.runs = [{ id: "c", subject: "quiet", parent: "p", status }];
    assert.equal(web.view(state, "quiet").inFlight, inFlight, status);
    assert.equal(web.marks(state).get("quiet"), inFlight, status);
  }
  // The architect's own turn is not delegated work.
  state.runs = [{ id: "p", subject: "quiet", status: "running" }];
  assert.equal(web.view(state, "quiet").inFlight, false);
  assert.equal(web.marks(state).get("quiet"), false);
});

test("a press sends one request and never flips the value early", () => {
  let state = configurable();
  const view = open("idle");
  assert.deepEqual(view.describe(state, true), {
    on: true,
    enabled: true,
    label: "On",
    effect: MAY,
    note: undefined,
  });
  assert.equal(view.path, "subjects/idle/configure");
  assert.deepEqual(view.press(state), {
    requestId: "request-1",
    delegation: "off",
  });
  // Neither a pending response nor an accepted value moves the switch.
  assert.equal(view.press(state), undefined);
  assert.equal(view.describe(state, true).label, "Saving…");
  view.accept(state, { subjectId: "idle", throughSeq: 11 });
  assert.equal(view.press(state), undefined);
  assert.deepEqual(view.describe(state, true), {
    on: true,
    enabled: false,
    label: "Saving…",
    effect: QUIET,
    note: undefined,
  });
  state = next(state, "idle", "off");
  view.observe(state);
  assert.deepEqual(view.describe(state, true), {
    on: false,
    enabled: true,
    label: "Off",
    effect: QUIET,
    note: undefined,
  });
  assert.deepEqual(view.press(state), {
    requestId: "request-2",
    delegation: "inherit",
  });
  view.accept(state, { throughSeq: 12 });
  state = next(state, "idle");
  view.observe(state);
  assert.equal(view.describe(state, true).label, "On");
});

test("an offline press sends nothing and explains itself until reconnection", () => {
  const state = configurable();
  const view = open("idle");
  assert.equal(view.press(state, false), undefined);
  const { enabled, note, label } = view.describe(state, false);
  assert.deepEqual([enabled, note, label], [false, OFFLINE, "On"]);
  assert.equal(view.describe(state, true).note, undefined);
  assert.equal(view.press(state).requestId, "request-1");
});

test("a refusal shows the daemon's message and its request is not repeated", () => {
  const state = configurable();
  const view = open("idle");
  view.press(state);
  view.fail(state, "Delegation cannot change now");
  const now = view.describe(state, true);
  assert.equal(now.note, "Delegation cannot change now");
  assert.deepEqual([now.on, now.enabled, now.label], [true, true, "On"]);
  assert.deepEqual(view.press(state), {
    requestId: "request-2",
    delegation: "off",
  });
  assert.equal(view.describe(state, true).note, undefined);
});

test("a lost response repeats the exact request only for the same value", () => {
  let state = configurable();
  const view = open("idle");
  const first = view.press(state);
  view.fail(state);
  assert.equal(view.describe(state, true).note, LOST);
  assert.equal(view.describe(state, true).label, "On");
  // Losing the connection meanwhile keeps the request for later.
  assert.equal(view.press(state, false), undefined);
  assert.equal(view.describe(state, false).note, OFFLINE);
  assert.equal(JSON.stringify(view.press(state)), JSON.stringify(first));
  view.accept(state, { throughSeq: 11 });
  state = next(state, "idle", "off");
  view.observe(state);
  state = next(state, "idle");
  view.observe(state);

  // The lost request may have applied. A snapshot that shows its value
  // makes the next press ask for the other one with a new identity.
  assert.equal(view.press(state).requestId, "request-2");
  view.fail(state);
  state = next(state, "idle");
  view.observe(state);
  assert.equal(view.describe(state, true).note, LOST);
  state = next(state, "idle", "off");
  view.observe(state);
  assert.equal(view.describe(state, true).note, undefined);
  assert.equal(view.describe(state, true).label, "Off");
  assert.deepEqual(view.press(state), {
    requestId: "request-3",
    delegation: "inherit",
  });

  // A snapshot can also overtake the failure itself.
  state = next(state, "idle");
  view.observe(state);
  view.fail(state);
  assert.equal(view.describe(state, true).note, undefined);
  assert.equal(view.press(state).requestId, "request-4");
});

test("a change waits for its receipt cursor and reconciles later writes", () => {
  for (const [initial, latest, off] of [
    [10, 12, true],
    [10, 13, false],
    [14, 14, false],
  ] as const) {
    let state = next(configurable(), "idle", undefined, initial);
    const view = open("idle");
    view.press(state);
    view.accept(state, { throughSeq: 12 });
    if (initial < 12) {
      // A snapshot already in flight can even show the desired value.
      state = next(state, "idle", "off", 11);
      view.observe(state);
      assert.equal(view.describe(state, true).label, "Saving…");
      assert.equal(view.press(state), undefined);
      state = next(state, "idle", off ? "off" : undefined, latest);
      view.observe(state);
    }
    const now = view.describe(state, true);
    assert.deepEqual([now.enabled, now.on], [true, !off]);
    assert.equal(now.note, off ? undefined : CHANGED);
  }
  // Without a receipt cursor only the requested value confirms the change.
  let state = configurable();
  const view = open("idle");
  view.press(state);
  view.accept(state, {});
  state = next(state, "idle");
  view.observe(state);
  assert.equal(view.describe(state, true).label, "Saving…");
  state = next(state, "idle", "off");
  view.observe(state);
  assert.equal(view.describe(state, true).label, "Off");
});

test("without assignments the switch can only be turned back on", () => {
  let state = { ...configurable(), delegationAvailable: false };
  const spare = open("idle");
  assert.deepEqual(spare.describe(state, true), {
    on: false,
    enabled: false,
    label: "Not configured",
    effect: NONE,
    note: undefined,
  });
  assert.equal(spare.press(state), undefined);
  const quiet = open("quiet");
  assert.equal(quiet.describe(state, true).enabled, true);
  assert.equal(quiet.press(state).delegation, "inherit");
  quiet.accept(state, { throughSeq: 11 });
  state = next(state, "quiet");
  quiet.observe(state);
  assert.equal(quiet.describe(state, true).label, "Not configured");
  // An older daemon says nothing about its assignments.
  delete state.delegationAvailable;
  assert.equal(quiet.describe(state, true).label, "On");
});

test("turning delegation off with jobs running explains the takeover at once", () => {
  const state = next(configurable(), "busy");
  const view = open("busy");
  assert.equal(view.describe(state, true).effect, MAY);
  view.press(state);
  view.accept(state, { throughSeq: 12 });
  assert.equal(view.describe(state, true).effect, IN_FLIGHT);
});

test("every label, effect and note has a translation", () => {
  // These pass through tr() as values, out of reach of the literal lookup test.
  for (const key of [
    ...[MAY, NONE, QUIET, IN_FLIGHT, LOST, CHANGED, OFFLINE],
    ...["Saving…", "On", "Off", "Not configured"],
  ])
    assert.ok(zh[key]?.trim(), key);
});
