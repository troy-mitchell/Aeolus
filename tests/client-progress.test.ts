import { test } from "node:test";
import assert from "node:assert/strict";
import { inChinese } from "./client-language.ts";
// @ts-expect-error Shared modules run directly without a compilation step.
import { currentAction, elapsed, live, subagents } from "../client/progress.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { date } from "../client/text.js";

const now = 1_790_000_000_000;
const run = {
  id: "r",
  subject: "s",
  attempt: "a",
  status: "running",
  started: now - 80_000,
};
const lines = (change: object, brief = false) =>
  live({ ...run, ...change }, brief, now).map((l: any) =>
    l.label === undefined ? l.text : [l.label, l.text],
  );

test("a clock adds the running time to the time before it", () => {
  assert.equal(elapsed({ ms: 2000, since: now - 3000 }, now), "5s");
  assert.equal(elapsed({ ms: 2000 }, now), "2s");
  // The clocks of the daemon and the client can differ.
  assert.equal(elapsed({ since: now + 3000 }, now), "0s");
});

test("the live section lists what the attempt does in a fixed order", () => {
  const activity = {
    latest: { kind: "progress", text: "Checking the build", at: now - 1000 },
    current: { tool: "bash", label: "Running cargo test" },
    backgroundCommands: 2,
    lastProgressAt: now - 2000,
    subagents: { items: [{ slot: 1, status: "running" }] },
  };
  const busy = {
    activity,
    takeover: "finishing",
    parallel: { running: 2 },
    inputClosed: true,
    quietReview: { id: "w", subject: "s", attempt: "a", text: "Check it" },
  };
  const common = [
    "Delegation off · Finishing executor jobs 2",
    "Quiet · Check it",
    "Input closed",
    "Background commands 2",
    "Progress · Checking the build",
  ];
  assert.deepEqual(lines(busy), [
    ...common,
    ["bash", "Running cargo test"],
    ["Last progress", date(now - 2000, true)],
  ]);
  assert.deepEqual(lines(busy, true), [...common, "Subagents 1 · Running 1"]);
  // The subagent list already shows its own calls.
  const nested = { ...activity, current: { tool: "subagent", label: "Agent" } };
  assert(!lines({ activity: nested }).flat().includes("subagent"));
  const alone = { ...nested, subagents: undefined };
  assert(lines({ activity: alone }).flat().includes("subagent"));
  // An executor's own notes stay off its card.
  assert(
    !lines({ ...busy, parent: "p" })
      .join()
      .includes("Checking"),
  );
  assert.deepEqual(lines({ ...busy, status: "completed" }), [
    "Delegation off · Finishing executor jobs 2",
    ["Last progress", date(now - 2000, true)],
  ]);
  assert.deepEqual(live(undefined), []);
});

test("notes of an earlier attempt or an ended turn are dropped", () => {
  const change = {
    quietReview: { id: "w", subject: "s", attempt: "a", text: "Check it" },
    activity: { backgroundCommands: 2 },
  };
  const notes = ["Quiet · Check it", "Background commands 2"];
  assert.deepEqual(lines(change), notes);
  for (const stale of [
    { attempt: "b" },
    { subject: "x" },
    { parent: "p" },
    { cancel: true },
    { ended: now },
    { status: "completed" },
  ])
    assert(!lines({ ...change, ...stale }).includes(notes[0]));
  for (const stale of [
    { attempt: null },
    { parent: "p" },
    { cancel: true },
    { ended: now },
    { status: "completed" },
    { activity: { backgroundCommands: 1, gap: true } },
    ...[0, -1, 1.5, 17, "2"].map((backgroundCommands) => ({
      activity: { backgroundCommands },
    })),
  ])
    assert(
      !lines({ ...change, ...stale })
        .join()
        .includes("Background"),
    );
});

test("an update keeps its emphasis and a row gets plain text", () => {
  const activity = {
    latest: {
      at: now,
      seq: 1,
      kind: "progress",
      text: "**改动**：see [it](a)",
    },
    subagents: {
      items: [
        {
          slot: 1,
          status: "running",
          title: "**Check**",
          progress: { at: now, text: "Reads *all* of __init__.py" },
        },
        { slot: 2, status: "running", title: "**Check**" },
        { slot: 3, status: "unknown", previousSession: true, title: "*Old*" },
      ],
    },
  };
  const working = { ...run, activity };
  const [update] = live(working, false, now);
  assert.deepEqual(update, {
    key: "update",
    text: "Progress · 改动：see it",
    nodes: ["Progress · ", { type: "strong", children: ["改动"] }, "：see it"],
  });
  const { key, ...shown } = update;
  assert.deepEqual(currentAction(working), shown);
  const { rows, previous } = subagents(working, now);
  assert.deepEqual(
    rows.map((row: any) => row.text),
    ["Reads all of __init__.py", "Check"],
  );
  assert(!rows.some((row: any) => row.accessible.includes("*")));
  assert.equal(previous.rows[0].text, "#3 ○ Not resumed · Old");
  // Nothing to style: the caller draws the text.
  activity.latest.text = "Plain __init__ text";
  assert.deepEqual(live(working, false, now)[0], {
    key: "update",
    text: "Progress · Plain __init__ text",
  });
  // Code can have brackets. Every client draws them as text.
  for (const [text, shown] of [
    ["Read <linux/gpio.h>, Vec<u32> and {status: 1}"],
    ["dmesg | grep pcie && API_TOKEN=***"],
    ["`x`: handlers[irq](dev)"],
    [
      "int (\\*probe)(struct pci_dev \\*dev)",
      "int (*probe)(struct pci_dev *dev)",
    ],
  ]) {
    activity.latest.text = text;
    assert.equal(
      live(working, false, now)[0].text,
      "Progress · " + (shown ?? text),
    );
  }
  activity.latest.text = "two\nlines";
  assert.deepEqual(live(working, false, now), []);
});

test("a model request has a clock until the client waits for its own retry", () => {
  const activity = { requestStartedAt: now - 5000 };
  assert.deepEqual(live({ ...run, activity }, false, now), [
    {
      key: "model",
      label: "Waiting for model",
      text: "5s",
      ms: 0,
      since: now - 5000,
    },
  ]);
  const retry = {
    activity,
    nativeQuotaRetryAt: now + 60_000,
    nativeQuotaWindowMinutes: 300,
  };
  assert.deepEqual(lines(retry), [
    ["Client retry at", date(now + 60_000, true) + " · 5h"],
  ]);
  assert.deepEqual(lines({ ...retry, nativeQuotaRetryAt: now })[0], [
    "Waiting for model",
    "5s",
  ]);
});

test("updates from before the current command are not repeated", () => {
  const activity = {
    latest: { kind: "progress", text: "Old", at: now - 10_000 },
    lastProgressAt: now - 10_000,
  };
  const corrected = {
    activity,
    interruptTimeline: {
      attempt: "a",
      segments: [{ id: "fix", started: now - 5000 }],
    },
  };
  assert.deepEqual(lines(corrected), []);
  assert.equal(lines({ activity }).length, 2);
});

test("subagent rows carry a tone, an accessible label and their next change", () => {
  const items = [
    {
      slot: 1,
      status: "running",
      resumed: true,
      role: "explore",
      tools: 3,
      tokens: 12_008,
      title: "Check routing",
      summary: { text: "Reading the build", at: now - 50_000 },
    },
    {
      slot: 2,
      status: "running",
      step: "read",
      progress: { text: "Testing", at: now - 100_000 },
    },
    { slot: 3, status: "failed", tokens: -1, tools: 0 },
    { slot: 65, status: "running" },
  ];
  const view = (change: object = {}, at = now) =>
    subagents({ ...run, activity: { subagents: { items } }, ...change }, at);
  const { rows, total, running, until, previous, more } = view();
  assert.deepEqual([total, running], ["Subagents 3", "Running 2"]);
  assert.deepEqual([previous, more], [undefined, undefined]);
  assert.deepEqual(rows[0], {
    key: "1",
    label: "#1",
    text: "↻ Reading the build",
    tone: "current",
    detail: "Resumed · Explore · Tools 3",
    tokens: "12,008 tokens",
    accessible:
      "#1 · Reading the build · Resumed · Explore · Tools 3 · 12,008 tokens",
  });
  assert.equal(rows[1].text, "Testing");
  assert.deepEqual(
    [rows[2].text, rows[2].tone, rows[2].detail, rows[2].tokens],
    ["Failed", "error", "Tools 0", "— tokens"],
  );
  // An older daemon sends only a category, which may be unknown.
  const steps = ["edit", "write", "search", "new_tool"];
  const plain = steps.map((step, i) => ({
    slot: i + 1,
    status: "running",
    step,
  }));
  assert.deepEqual(
    view({ activity: { subagents: { items: plain } } }).rows.map(
      (c: any) => c.text,
    ),
    ["Editing", "Writing", "Searching", "Running"],
  );
  // The earliest caption decides when to read the list again.
  assert.equal(until, now + 20_000);
  assert.equal(view({}, until).rows[1].text, "Reading");
  assert.equal(view({}, until).until, now + 70_000);
  // No child outlives its architect.
  const ended = view({ status: "completed" });
  assert.equal(ended.running, undefined);
  assert.deepEqual(
    ended.rows.map((c: any) => c.tone),
    [undefined, undefined, "error"],
  );
  assert.equal(view({ parent: "p" }), undefined);
  assert.equal(subagents(run, now), undefined);
  assert.equal(subagents(undefined, now), undefined);
});

test("children of a previous session have a list of their own", () => {
  const earlier = {
    slot: 1,
    status: "unknown",
    previousSession: true,
    title: "Check earlier changes",
  };
  const hidden = { ...earlier, slot: 2, title: "a\u202eb" };
  const view = (items: object[], truncated = false) =>
    subagents({ ...run, activity: { subagents: { items, truncated } } }, now);
  const { rows, total, previous, more } = view([earlier, hidden], true);
  assert.deepEqual([rows, total], [[], undefined]);
  assert.deepEqual(previous, {
    label: "Previous session · 2 unfinished",
    rows: [
      { key: "1", text: "#1 ○ Not resumed · Check earlier changes" },
      { key: "2", text: "#2 ○ Not resumed" },
    ],
  });
  assert.equal(more, "More subagents not shown");
  const revived = view([{ ...earlier, status: "running", resumed: true }]);
  assert.equal(revived.previous, undefined);
  assert.equal(revived.rows.length, 1);
  assert.match(
    inChinese(() => view([earlier]).previous.rows[0].text),
    /^#1 ○ 未续接 · Check earlier changes$/,
  );
});
