import { test } from "node:test";
import assert from "node:assert/strict";
import { inChinese } from "./client-language.ts";
// @ts-expect-error Shared modules run directly without a compilation step.
import { quotaPath, quotaReader, usage } from "../client/usage.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { date } from "../client/text.js";

const now = 1_790_000_000_000;
const seconds = now / 1000;
const state = { profiles: [{ adapter: "claude" }] };
const first = (quota: object) =>
  usage(state, { claude: quota }, "", now)[0].cards[0];
const account = (item: object) =>
  usage(state, { executorAccounts: [{ id: "one", items: [item] }] }, "", now)[1]
    .cards[0].meters[0];

test("windows show what is left and never round to an endpoint", () => {
  const used = [99.998, 0.001, 99.6, 0.4, 80, 79.9, undefined];
  const windows = [
    ...used.map((usedPercent) => ({ minutes: 300, usedPercent })),
    { minutes: 10080, limited: true, resetsAt: seconds + 60 },
    { usedPercent: 100 },
  ];
  const { meters, notes } = first({
    windows,
    checkedAt: now,
    state: "available",
  });
  assert.deepEqual(
    meters.map((m: any) => [m.label, m.text, m.low]),
    [
      ["5h", "<0.01% left", true],
      ["5h", ">99.99% left", false],
      ["5h", "0.4% left", true],
      ["5h", "99.6% left", false],
      ["5h", "20% left", true],
      ["5h", "20.1% left", false],
      ["5h", "unavailable", false],
      ["7d", "0% left", true],
      ["—", "0% left", true],
    ],
  );
  assert.equal(meters[6].ratio, null);
  assert.equal(meters[7].ratio, 0);
  assert.equal(meters[7].note, "Reset " + date(now + 60_000, true));
  assert.equal(meters[0].note, undefined);
  assert.equal(new Set(meters.map((m: any) => m.key)).size, meters.length);
  assert.deepEqual(notes, ["available"]);
});

test("a period that ended is dropped and asks for a refresh if it was measured", () => {
  const live = { minutes: 300, usedPercent: 10, resetsAt: seconds + 1 };
  const ended = { ...live, resetsAt: seconds };
  const view = (windows: object[], change = {}) => {
    const q = { windows, checkedAt: now, state: "available", ...change };
    const { meters, notes } = first(q);
    return [meters.length, notes[0]];
  };
  assert.deepEqual(view([live, ended]), [1, "reset · refresh"]);
  assert.deepEqual(view([live, { ...ended, cached: true }]), [1, "available"]);
  assert.deepEqual(view([live], { pendingConfirmation: true }), [
    1,
    "confirming",
  ]);
  assert.deepEqual(view([live], { checkedAt: now - 60_001 }), [1, "cached"]);
  assert.deepEqual(view([live], { checkedAt: now - 60_000 }), [1, "available"]);
  assert.deepEqual(view([], { checkedAt: 0, state: "unknown" }), [
    0,
    "no current data",
  ]);
  // One window can be older than the answer that contains it.
  const label = (observedAt: number) =>
    first({ checkedAt: now, windows: [{ ...live, observedAt }] }).meters[0]
      .label;
  assert.equal(label(now - 60_000), "5h (cached)");
  assert.equal(label(now - 59_999), "5h");
});

test("model families have cards of their own beside credit refusals", () => {
  const value = {
    groups: [{ name: "Large" }, { name: "Small" }],
    name: "ignored",
  };
  const [{ cards }] = usage(state, { claude: value }, "", now);
  assert.deepEqual(
    cards.map((c: any) => [c.title, c.agent, c.refresh.target]),
    [
      ["Claude · Large", "claude", "architect=claude"],
      ["Claude · Small", "claude", "architect=claude"],
    ],
  );
  assert.notEqual(cards[0].key, cards[1].key);
  const { lines } = first({
    usageCredits: { state: "limit_reached" },
    creditLimits: [{ model: "sample", resetsAt: seconds + 60 }],
  });
  assert.deepEqual(
    lines.map((l: any) => [l.label, l.text]),
    [
      ["Usage credits", "limit_reached"],
      ["sample", "usage credits required " + date(now + 60_000, true)],
    ],
  );
  // Before the first answer there is a card without data.
  assert.equal(usage(state, {}, "", now)[0].cards[0].title, "Claude");
  assert.equal(usage(state, {}, "", now).length, 1);
});

test("account items show an amount, a share or no limit", () => {
  assert.deepEqual(
    account({
      name: "Monthly",
      unit: "USD",
      remaining: 5,
      total: 20,
      used: 15,
      reserved: 1,
      emergencyRemaining: 0,
      resetsAt: seconds + 60,
    }),
    {
      key: "item:0",
      label: "Monthly",
      text: "25% left",
      ratio: 0.25,
      low: false,
      note: "5 / 20 USD",
      details: [
        { key: "used", label: "used", text: "15" },
        { key: "held", label: "held", text: "1" },
        { key: "reset", label: "Reset", text: date(now + 60_000, true) },
      ],
    },
  );
  const brief = (item: object) => {
    const { label, text, ratio } = account(item);
    return [label, text, ratio];
  };
  assert.deepEqual(brief({ id: "balance", remaining: 3, unit: "USD" }), [
    "balance",
    "3 USD",
    null,
  ]);
  assert.deepEqual(brief({ remaining: 3, total: 0 }), ["Budget", "3", null]);
  assert.deepEqual(brief({ total: 20 }), ["Budget", "unavailable", null]);
  assert.deepEqual(brief({ unlimited: true, remaining: 1, total: 2 }), [
    "Budget",
    "Unlimited",
    null,
  ]);
  assert.deepEqual(brief({ remaining: 30, allowance: 20 }), [
    "Budget",
    "100% left",
    1,
  ]);
  const { details } = account({ spent: 0, used: null, emergencyRemaining: 9 });
  assert.deepEqual(
    details.map((l: any) => l.text),
    ["0", "9"],
  );
});

test("platforms list running jobs and only the models with a problem", () => {
  const running = {
    parent: "p",
    status: "running",
    executorTarget: { platform: "one" },
  };
  const runs = [
    running,
    { ...running, status: "queued" },
    { ...running, parent: undefined },
  ];
  const quota = {
    executorPlatforms: [
      {
        id: "one",
        phase: "healthy",
        models: [{ id: "good", phase: "healthy" }, { id: "bad" }],
      },
      { id: "two", phase: "healthy", blocked: "credential" },
    ],
  };
  const platforms = (value: object) =>
    usage(value, quota, "", now)[1].cards[0].lines.map((l: any) => [
      l.label,
      l.text,
      l.detail,
    ]);
  assert.deepEqual(platforms({ ...state, runs }), [
    ["one", "healthy", "Running 1"],
    ["bad", "unknown", undefined],
    ["two", "credential", undefined],
  ]);
  assert.equal(platforms(state)[0][2], undefined);
});

test("one read blocks every refresh and marks what it covers", () => {
  const quota = {
    claude: { checkedAt: now },
    executorAccounts: [{ id: "one", billing: "Plan", failed: true }],
    executorPlatforms: [{ id: "one" }],
  };
  const buttons = (pending?: string) =>
    usage(state, quota, pending, now).flatMap((s: any) => [
      ...(s.refresh ? [s.refresh] : []),
      ...s.cards.map((c: any) => c.refresh),
    ]);
  assert.deepEqual(
    buttons().map((b: any) => [b.target, b.label, b.disabled]),
    [
      ["all", "Refresh all", false],
      ["architect=claude", "Updated " + date(now), false],
      ["account=one", "Refresh", false],
      ["platforms=1", "Refresh", false],
    ],
  );
  const busy = (pending: string) => {
    const list = buttons(pending);
    assert(list.every((b: any) => b.disabled));
    return list.filter((b: any) => b.busy).map((b: any) => b.target);
  };
  assert.equal(busy("all").length, 4);
  // The automatic check reads architects only.
  assert.deepEqual(busy("poll=1"), ["architect=claude"]);
  assert.deepEqual(busy("account=one"), ["account=one"]);
  assert.deepEqual(usage(state, quota, "", now)[1].cards[0].notes, [
    "Plan",
    "Refresh failed",
  ]);
  assert.equal(
    inChinese(() => buttons("all")[0].label),
    "刷新中",
  );
  assert.deepEqual(["all", "poll=1", "account=one"].map(quotaPath), [
    "quota",
    "quota?poll=1",
    "quota?account=one",
  ]);
});

test("usage is read once at a time and checked every half minute", () => {
  const reader = quotaReader();
  assert.deepEqual(reader.view(), { quota: {}, pending: "" });
  assert(reader.due(now), "nothing was read yet");
  assert.equal(reader.begin("poll=1", now), "quota?poll=1");
  assert.equal(reader.view().pending, "poll=1");
  assert.equal(reader.begin("all", now), undefined);
  assert(!reader.due(now + 60_000), "a slow answer is not asked for again");
  const answer = { claude: { checkedAt: now } };
  reader.settle(answer);
  assert.deepEqual(reader.view(), { quota: answer, pending: "" });
  // The pause counts from the request, whoever asked for it.
  assert(!reader.due(now + 30_000));
  assert(reader.due(now + 30_001));
  assert.equal(reader.begin("all", now + 5000), "quota");
  reader.settle();
  assert.deepEqual(reader.view(), { quota: answer, pending: "" });
  assert(!reader.due(now + 35_000));
  assert(reader.due(now + 35_001));
});
