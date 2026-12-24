import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { inChinese } from "./client-language.ts";
import type { Config } from "../src/core/config.ts";
import { sourceIdentity } from "../src/modules/executor-accounts/index.ts";
import { Accounts } from "../src/modules/executor-routing/accounts.ts";
import { configuration } from "../src/modules/executor-routing/config.ts";
import { digest, saveState } from "../src/modules/executor-routing/state.ts";
// @ts-expect-error Shared modules run directly without a compilation step.
import * as model from "../client/usage.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { date } from "../client/text.js";

const root = mkdtempSync("/tmp/aeolus-usage-");
process.env.AEOLUS_HOME = root;
const { Store } = await import("../src/core/db.ts");
const { Quotas } = await import("../src/modules/quota/index.ts");
const { claudeQuota } =
  await import("../src/modules/architects/claude/quota.ts");
const db = new Store();
after(() => {
  db.db.close();
  rmSync(root, { recursive: true, force: true });
});
const { focusUsage, overview, quotaPath, quotaReader, usage } = model;
const now = 1_790_000_000_000;
const seconds = now / 1000;
const state = { profiles: [{ adapter: "claude" }] };
const first = (quota: object) =>
  usage(state, { claude: quota }, "", now).cards[0];
const account = (item: object) =>
  usage(state, { executorAccounts: [{ id: "one", items: [item] }] }, "", now)
    .cards[1].meters[0];

test("the focus ring names one group and never combines providers or budgets", () => {
  const account = {
    id: "research",
    budgets: [{ name: "Daily", total: 25, remaining: 19 }],
  };
  const cards = usage(
    state,
    {
      claude: {
        groups: [
          {
            name: "First",
            windows: [
              { minutes: 300, limited: true },
              { minutes: 10080, usedPercent: 48, cached: true },
            ],
            checkedAt: now,
            state: "exhausted",
          },
          { name: "Other", windows: [{ minutes: 300, usedPercent: 89 }] },
        ],
      },
      executorAccounts: [account],
    },
    "",
    now,
  ).cards;
  const { first: ring, others } = focusUsage(cards);
  assert.equal(ring.title, "Claude · First");
  assert.equal(ring.share, "0%");
  assert.equal(ring.ratio, 0);
  assert.equal(ring.status, "exhausted");
  assert.deepEqual(
    others.map((m: any) => [m.title, m.label, m.share]),
    [
      ["Claude · First", "7d (cached)", "52%"],
      ["research", "Daily", "76%"],
    ],
  );
  assert.equal(focusUsage(cards.slice(2)).first.share, "76%");
});

test("an unknown or expired window never turns into a percentage in the ring", () => {
  const never = first({
    windows: [
      { minutes: 300 },
      { minutes: 60, usedPercent: 19, resetsAt: seconds },
      { minutes: -10, usedPercent: 0 },
      { minutes: 30, usedPercent: NaN },
    ],
  });
  assert.equal(focusUsage([never]), undefined);
  const tiny = first({ windows: [{ minutes: 300, usedPercent: 99.999 }] });
  const { first: amount, others } = focusUsage([never, tiny]);
  assert.equal(amount.share, "<0.01%");
  assert.equal(amount.status, "cached");
  assert(amount.ratio > 0 && amount.ratio < 0.0001);
  assert.deepEqual(others, []);
});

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
  const { cards } = usage(state, { claude: value }, "", now);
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
  const { cards: waiting } = usage(state, undefined, "", now);
  assert.deepEqual(
    waiting.map((c: any) => c.title),
    ["Claude"],
  );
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

test("only platforms and models with a problem are listed", () => {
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
      { id: "two", phase: "healthy", blocked: "quota" },
      { id: "three", phase: "recovering" },
    ],
  };
  const platforms = (value: object) =>
    usage(value, quota, "", now).platforms.map((l: any) => [
      l.label,
      l.text,
      l.detail,
    ]);
  runs.push({ ...running, executorTarget: { platform: "two" } });
  assert.deepEqual(platforms({ ...state, runs }), [
    ["one · bad", "Not available", undefined],
    ["two", "Out of quota", "Running 1"],
    ["three", "Recovering", undefined],
  ]);
  assert.equal(platforms(state)[1][2], undefined);
  quota.executorPlatforms.splice(1);
  quota.executorPlatforms[0].models!.pop();
  assert.deepEqual(platforms(state), []);
});

test("a blocked platform says why in words", () => {
  const reasons = [
    [{ phase: "healthy", blocked: "quota" }, "Out of quota", "额度不足"],
    [{ phase: "healthy", blocked: "throttled" }, "Rate limited", "限流中"],
    [
      { phase: "healthy", blocked: "authentication" },
      "Sign-in failed",
      "登录失败",
    ],
    [{ phase: "unhealthy" }, "Paused after failures", "多次失败，已暂停"],
    [{ phase: "recovering" }, "Recovering", "恢复中"],
    // What ends the pause says more than the failures before it.
    [{ phase: "unhealthy", blocked: "quota" }, "Out of quota", "额度不足"],
    // From a later daemon, or without anything to go by.
    [{ phase: "healthy", blocked: "sample" }, "Not available", "暂不可用"],
    [{ phase: "sample" }, "Not available", "暂不可用"],
    [{}, "Not available", "暂不可用"],
  ] as const;
  const quota = {
    executorPlatforms: reasons.map(([health], i) => ({
      id: "platform" + i,
      ...health,
    })),
  };
  const texts = () =>
    usage(state, quota, "", now).platforms.map((p: any) => p.text);
  assert.deepEqual(
    texts(),
    reasons.map(([, english]) => english),
  );
  inChinese(() =>
    assert.deepEqual(
      texts(),
      reasons.map(([, , chinese]) => chinese),
    ),
  );
});

test("one read blocks every refresh and marks what it covers", () => {
  const quota = {
    claude: { checkedAt: now },
    executorAccounts: [{ id: "one", billing: "Plan", failed: true }],
  };
  const buttons = (pending?: string) => {
    const { refresh, cards } = usage(state, quota, pending, now);
    return [refresh, ...cards.map((c: any) => c.refresh)];
  };
  assert.deepEqual(
    buttons().map((b: any) => [b.target, b.label, b.disabled]),
    [
      ["all", "Refresh all", false],
      ["architect=claude", "Updated " + date(now), false],
      ["account=one", "Refresh", false],
    ],
  );
  const busy = (pending: string) => {
    const list = buttons(pending);
    assert(list.every((b: any) => b.disabled));
    return list.filter((b: any) => b.busy).map((b: any) => b.target);
  };
  assert.equal(busy("all").length, 3);
  // The automatic check reads architects only.
  assert.deepEqual(busy("poll=1"), ["architect=claude"]);
  assert.deepEqual(busy("account=one"), ["account=one"]);
  assert.deepEqual(usage(state, quota, "", now).cards[1].notes, [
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

const second = 1000;
const minute = 60 * second;
/** A quota answer. `used` lists the windows as [minutes, percent, reset]. */
const windows = (...used: [number, number?, number?][]) =>
  used.map(([minutes, usedPercent, after]) => ({
    minutes,
    usedPercent,
    resetsAt: after === undefined ? undefined : seconds + after,
  }));
const sample = (...used: [number, number?, number?][]) => ({
  state: "available",
  checkedAt: now,
  windows: windows(...used),
});
const three = {
  quotaEnabled: true,
  profiles: ["claude", "codex", "agy"].map((adapter) => ({ adapter })),
};
const view = (quota: object | undefined, change = {}, options = {}) =>
  overview(quota, { state: { ...three, ...change }, now, ...options });
const brief = (role: any) =>
  role.sources.map((s: any) => [s.id, s.left && +s.left.toFixed(4), s.state]);
const executors = (...executorAccounts: object[]) =>
  view({ executorAccounts }).find((r: any) => r.key === "executors");

test("an architect has as much left as its tightest window", () => {
  const [role] = view({
    claude: sample([300, 0], [10080, 71, 600]),
    codex: sample([300, 92, 7800], [10080, 63]),
    agy: {
      // The pinned model belongs to one family. Its windows stand above.
      ...sample([300, 14]),
      groups: [
        { name: "Gemini", ...sample([300, 14]) },
        { name: "Claude / GPT", ...sample([300, 82]) },
      ],
    },
  });
  assert.deepEqual(brief(role), [
    ["claude", 0.29, "ok"],
    ["codex", 0.08, "low"],
    ["agy", 0.86, "ok"],
  ]);
  assert.deepEqual(
    role.sources.map((s: any) => [s.name, s.window, s.group]),
    [
      ["Claude", "7d", undefined],
      ["Codex", "5h", undefined],
      ["AGY", "5h", undefined],
    ],
  );
  assert.equal(model.share(role.left), "41%");
  assert.equal(role.label, "Architects");
  // Without a pin the next model can belong to the tightest family.
  const groups = [
    { name: "Gemini", ...sample([300, 14]) },
    { name: "Claude / GPT", ...sample([300, 82], [10080, 74]) },
  ];
  const [loose] = view({ agy: { windows: [], groups } });
  const agy = loose.sources[2];
  assert.deepEqual(
    [agy.group, agy.window, model.share(agy.left)],
    ["Claude / GPT", "5h", "18%"],
  );
});

test("a refused or exhausted architect has nothing left", () => {
  const left = (q: object) => view({ claude: q })[0].sources[0];
  const refused = { minutes: 300, limited: true, resetsAt: seconds + 60 };
  // A percentage can lag behind the refusal of its own window.
  for (const window of [refused, { ...refused, usedPercent: 97 }])
    assert.deepEqual(
      [0, "empty", "5h", now + minute],
      [
        ...["left", "state", "window", "resetAt"].map(
          (key) =>
            left({ checkedAt: now, state: "exhausted", windows: [window] })[
              key
            ],
        ),
      ],
    );
  // The refusal does not name its window.
  const unnamed = left({ ...sample([300, 40, 60]), state: "exhausted" });
  assert.deepEqual([unnamed.left, unnamed.window], [0, undefined]);
  // Of two windows without anything left both have to reset.
  assert.equal(left(sample([300, 100, 60], [10080, 100, 900])).window, "7d");
});

test("a limit that has reset is unknown until the next answer", () => {
  const source = (q: object) => {
    const { left, state, resetAt } = view({ claude: q })[0].sources[0];
    return [left, state, resetAt && (resetAt - now) / second];
  };
  const unknown = [undefined, "unknown", undefined];
  for (const used of [100, 60])
    assert.deepEqual(source(sample([300, used, 0])), unknown);
  // The other window is open, but this one decided and can be used up again.
  const both = sample([300, 100, 0], [10080, 50, 900]);
  assert.deepEqual(source(both), unknown);
  assert.deepEqual(source({ ...both, state: "exhausted" }), unknown);
  // It did not decide.
  assert.deepEqual(source(sample([300, 40, 0], [10080, 50, 900])), [
    0.5,
    "ok",
    900,
  ]);
  assert.deepEqual(source(sample([300, 100, 0], [10080, 100, 900])), [
    0,
    "empty",
    900,
  ]);
});

test("an average counts empty sources and leaves out what is unknown", () => {
  // Two of three have nothing left. An average of all windows would say 40%.
  const accounts = [
    [0, 60],
    [0, 70],
    [50, 60],
  ].map((left, i) => ({
    id: "account" + i,
    checkedAt: now,
    items: left.map((remaining, n) => ({
      id: "window" + n,
      type: "window",
      total: 100,
      remaining,
    })),
  }));
  const role = executors(...accounts);
  assert.deepEqual(
    role.sources.map((s: any) => [s.left, s.state]),
    [
      [0, "empty"],
      [0, "empty"],
      [0.5, "ok"],
    ],
  );
  assert.equal(model.share(role.left), "17%");
  assert.equal(model.starts(role), "1 of 3 can start");

  const [mixed] = view({
    claude: sample([300, 60]),
    codex: { checkedAt: now, state: "unknown", windows: [] },
    agy: { ...sample([300, 10]), setupRequired: true },
  });
  assert.deepEqual(brief(mixed), [
    ["claude", 0.4, "ok"],
    ["codex", undefined, "unknown"],
    ["agy", undefined, "failed"],
  ]);
  assert.equal(mixed.left, 0.4);
  // The one that needs a sign-in cannot start. The other one may.
  assert.equal(model.starts(mixed), "1 of 3 can start · 1 unknown");
  const failed = model.described(mixed.sources[2], now);
  assert.equal(failed.text, "Needs setup");
  assert.equal(failed.label, "AGY · Check architect sign-in and configuration");

  const [none] = view({ claude: { checkedAt: now, windows: [] } });
  assert.equal(none.bar, true);
  assert.equal(none.left, undefined);
  assert.equal(none.resetAt, undefined);
  assert.equal(model.share(none.left), "–");
  assert.equal(model.starts(none), "");
});

test("the best budget that can start work counts for its account", () => {
  const budget = (remaining: number, change = {}) => ({
    id: "daily",
    allowance: 10,
    remaining,
    unit: "USD",
    eligible: true,
    reason: "available",
    ...change,
  });
  const refused = { eligible: false, reason: "limit" };
  const only = (...budgets: object[]) =>
    executors({ id: "one", checkedAt: now, budgets }).sources[0];
  const best = only(budget(2), budget(6, { id: "weekly" }), budget(9, refused));
  assert.deepEqual([best.left, best.window], [0.6, "weekly"]);
  // The reservation needs more than the 5% that are left.
  const spent = only(budget(0.5, refused));
  assert.deepEqual([spent.left, spent.state], [0, "empty"]);
  // An account that was not read yet has no empty budget.
  const unread = { id: "daily", eligible: false, reason: "unavailable" };
  assert.deepEqual(brief({ sources: [only(unread)] }), [
    ["one", undefined, "unknown"],
  ]);
  assert.equal(only(unread, budget(0.5, refused)).left, 0);
  // The items of an account with a budget do not count.
  const both = executors({
    id: "one",
    checkedAt: now,
    budgets: [budget(6)],
    items: [{ id: "month", total: 10, remaining: 1 }],
  });
  assert.equal(both.sources[0].left, 0.6);
});

test("an account without a limit has a text and no share", () => {
  const role = executors(
    { id: "plan", checkedAt: now, items: [{ id: "chat", unlimited: true }] },
    {
      id: "wallet",
      checkedAt: now,
      items: [{ id: "balance", remaining: 12.5, unit: "USD" }],
    },
    {
      id: "yuan",
      checkedAt: now,
      budgets: [{ id: "rest", eligible: true, remaining: 3, unit: "CNY" }],
    },
    {
      id: "key",
      checkedAt: now,
      items: [{ id: "month", total: 4, remaining: 1, unit: "USD" }],
    },
  );
  // Amounts are neither added nor converted.
  assert.deepEqual(
    role.free.map((s: any) => [s.id, s.text]),
    [
      ["plan", "Unlimited"],
      ["wallet", "12.5 USD"],
      ["yuan", "3 CNY"],
    ],
  );
  assert.deepEqual(brief(role), [["key", 0.25, "ok"]]);
  assert.equal(role.left, 0.25);
  assert.equal(model.starts(role), "4 of 4 can start");
  // Nothing to draw, but still something to look up.
  const free = executors({ id: "plan", items: [{ unlimited: true }] });
  assert.deepEqual([free.bar, free.free.length], [false, 1]);
  // What cannot be used counts for nothing beside what can.
  const items = [
    { id: "old", total: 10, remaining: 0, expiresAt: seconds },
    { id: "shown", total: 10, remaining: 0, displayOnly: true },
    { id: "month", total: 10, remaining: 9 },
  ];
  assert.equal(executors({ id: "one", items }).sources[0].left, 0.9);
});

test("a failed account is named and has no share", () => {
  const budgets = [{ id: "daily", eligible: false, reason: "unavailable" }];
  const role = executors(
    { id: "one", failed: true, checkedAt: now, budgets },
    { id: "two", failed: true },
    { id: "three", checkedAt: now, items: [{ total: 2, remaining: 1 }] },
  );
  assert.deepEqual(brief(role), [
    ["one", undefined, "failed"],
    ["two", undefined, "failed"],
    ["three", 0.5, "ok"],
  ]);
  assert.equal(role.left, 0.5);
  assert.equal(model.starts(role), "1 of 3 can start");
  assert.equal(model.described(role.sources[0], now).text, "Refresh failed");
});

test("the next reset is the first one of a source that is low", () => {
  const resets = (...used: [number, number?, number?][][]) =>
    view(
      Object.fromEntries(
        used.map((rows, i) => [three.profiles[i].adapter, sample(...rows)]),
      ),
    )[0].resetAt;
  // Exactly a fifth is low. The first window resets sooner, but has enough.
  assert.equal(
    resets([[300, 79, 60]], [[300, 80, 7800]], [[300, 100, 9000]]),
    now + 7800 * second,
  );
  assert.equal(resets([[300, 79, 60]], [[300, 0, 10]]), undefined);
  assert.equal(resets([[300, 90]]), undefined);
});

test("an old answer keeps its numbers and is marked as such", () => {
  const quota = {
    claude: sample([300, 90, 6000]),
    codex: { ...sample([300, 100, 6000]), state: "exhausted" },
    executorAccounts: [
      { id: "one", checkedAt: now, items: [{ total: 10, remaining: 5 }] },
    ],
  };
  const states = (options: object) =>
    view(quota, {}, options).map((role: any) => {
      assert.equal(role.left, role.key === "executors" ? 0.5 : 0.05);
      return role.sources.map((s: any) => s.state);
    });
  const current = [["low", "empty", "unknown"], ["ok"]];
  const old = [["stale", "stale", "unknown"], ["stale"]];
  assert.deepEqual(states({}), current);
  assert.deepEqual(states({ answered: now - 5 * minute }), current);
  assert.deepEqual(states({ answered: now - 5 * minute - 1 }), old);
  assert.deepEqual(states({ online: false }), old);
});

test("the daemon says which numbers it could not confirm", () => {
  const state = (q: object, answered = now) =>
    view({ claude: q }, {}, { answered })[0].sources[0].state;
  const open = { ...sample([300, 50, 6000]), state: "unknown" };
  const used = { ...sample([300, 100, 6000]), state: "unknown" };
  const at = (q: object, minutes: number) => ({
    ...q,
    checkedAt: now - minutes * minute,
  });
  // One minute after its check every number is "unknown" to the daemon.
  assert.equal(state(at(open, 2)), "ok");
  assert.equal(state(at(open, 5)), "ok");
  assert.equal(state(at(open, 6)), "stale", "it could not be read again");
  // The clock of this device can be ahead of the daemon's.
  assert.equal(state(at({ ...open, state: "ok" }, 6)), "ok");
  // It was recent when the answer came. The answer has an age of its own.
  assert.equal(state(at(open, 6), now - 2 * minute), "ok");
  // Nobody reads a used-up limit again before it resets.
  assert.equal(state(at(used, 100)), "empty");
  // Without a reset it is read every minute.
  const [window] = windows([300, 100]);
  assert.equal(state(at({ ...used, windows: [window] }, 6)), "stale");
  assert.equal(state({ ...open, pendingConfirmation: true }), "stale");
  const cached = [{ ...open.windows[0], cached: true }];
  assert.equal(state({ ...open, windows: cached }), "stale");
  // A family has a state of its own.
  const groups = [{ name: "Gemini", ...at(open, 6) }];
  const [role] = view({ agy: { ...sample(), windows: [], groups } });
  assert.equal(role.sources[2].state, "stale");

  const account = (change: object) =>
    executors({
      id: "one",
      checkedAt: now - 19 * minute,
      items: [{ total: 10, remaining: 5 }],
      ...change,
    }).sources[0].state;
  assert.equal(account({ failed: false, stale: false }), "ok");
  assert.equal(account({ failed: false, stale: true }), "stale");
  assert.equal(account({ failed: true, stale: true }), "failed");
});

test("the daemon's rare checks leave current numbers as they are", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now });
  const accounts = { plan: { command: "/bin/true" } };
  const policy = configuration({ accounts }, root);
  assert.equal(policy.accounts.plan.refresh, 10 * minute);
  const source = digest(sourceIdentity(policy.accounts.plan, root));
  const items = [{ id: "month", total: 10, remaining: 5 }];
  const read = { items, checkedAt: now, attemptedAt: now, failures: 0 };
  saveState(db, "account:plan", { source, ...read, next: now + 10 * minute });
  const daemon = new Accounts(db, root, policy.accounts);
  t.after(() => daemon.stop());
  const quotas = new Quotas();
  const refusal = { status: "rejected", rateLimitType: "five_hour" };
  quotas.record(
    "claude",
    claudeQuota({ ...refusal, resetsAt: seconds + 7200 }),
  );
  const cfg = { architect: { enabled: ["claude"] } } as Config;

  const states = () => {
    const answer = { ...quotas.snapshot(cfg), executorAccounts: daemon.list() };
    return overview(answer, { state: three, now: Date.now() }).map(
      (role: any) => role.sources[0].state,
    );
  };
  // As the bars ask: every two minutes, up to the next check of the account.
  for (let at = 0; at <= 10 * minute; at += 2 * minute) {
    t.mock.timers.setTime(now + at);
    assert.deepEqual(states(), ["empty", "ok"], "after " + at / minute);
  }
  assert.equal(quotas.snapshot(cfg).claude.state, "unknown");
  // The account was missed twice. The architect resets after two hours.
  t.mock.timers.setTime(now + 20 * minute);
  assert.deepEqual(states(), ["empty", "stale"]);
  t.mock.timers.setTime(now + 120 * minute);
  assert.deepEqual(states(), ["unknown", "stale"]);
});

test("the snapshot reserves the bars before the first answer", () => {
  const bars = (quota: object | undefined, change = {}) =>
    view(quota, change).map((r: any) => [r.key, r.bar, r.sources.length]);
  assert.deepEqual(bars(undefined, { delegationAvailable: true }), [
    ["architects", true, 3],
    ["executors", true, 0],
  ]);
  const without = { delegationAvailable: false };
  assert.deepEqual(bars(undefined, without), [["architects", true, 3]]);
  assert.deepEqual(brief(view(undefined, without)[0])[0], [
    "claude",
    undefined,
    "unknown",
  ]);
  // Usage is off, or only a part of it.
  assert.deepEqual(bars({ claude: sample() }, { quotaEnabled: false }), []);
  assert.deepEqual(bars(undefined, { quotaEnabled: false }), []);
  const item = { total: 10, remaining: 5 };
  const executorAccounts = [{ id: "one", checkedAt: now, items: [item] }];
  assert.deepEqual(bars({ executorAccounts }), [["executors", true, 1]]);
  assert.deepEqual(bars({}), []);
  assert.deepEqual(bars({ claude: sample([300, 1]) }), [
    ["architects", true, 3],
  ]);
  // Accounts that no executor uses are only listed.
  assert.deepEqual(
    bars({ claude: sample([300, 1]), executorAccounts }, without),
    [
      ["architects", true, 3],
      ["executors", false, 1],
    ],
  );
});

test("shares and times fit into a few characters", () => {
  assert.deepEqual(
    [undefined, 0, 0.0001, 0.004, 0.5, 0.996, 1].map(model.share),
    ["–", "0%", "1%", "1%", "50%", "99%", "100%"],
  );
  assert.deepEqual([undefined, 0, 0.2, 0.201, 1].map(model.level), [
    "unknown",
    "empty",
    "low",
    "ok",
    "ok",
  ]);
  const hour = 60 * minute;
  for (const [after, text, brief] of [
    [1, "1m", "1m"],
    [59 * minute, "59m", "59m"],
    [hour, "1h", "1h"],
    [2 * hour + 10 * minute, "2h 10m", "2h"],
    [hour + 50 * minute - 1, "1h 50m", "2h"],
    [23 * hour + 40 * minute, "23h 40m", "1d"],
    [74 * hour + 5 * minute, "3d 2h", "3d"],
  ] as const) {
    assert.equal(model.until(now + after, now), text);
    assert.equal(model.until(now + after, now, true), brief);
  }
});

test("the strip and each row say in words what they draw", () => {
  const quota = {
    claude: sample([10080, 71, 86400]),
    codex: sample([300, 92, 7800]),
    executorAccounts: [
      { id: "Copilot", checkedAt: now, items: [{ total: 100, remaining: 62 }] },
      { id: "GLM", failed: true },
      { id: "Wallet", items: [{ remaining: 12.5, unit: "USD" }] },
    ],
  };
  const words = () => model.summary(view(quota), now);
  assert.equal(
    words(),
    "Usage. Architects 19% left: Claude 29% · 7d; " +
      "Codex 8% · 5h · resets in 2h 10m; AGY unknown. " +
      "Executors 62% left: Copilot 62%; GLM Refresh failed; Wallet 12.5 USD.",
  );
  assert.equal(
    inChinese(words),
    "用量。架构师剩余 19%：Claude 29% · 7d；" +
      "Codex 8% · 5h · 距重置 2h 10m；AGY 未知。" +
      "执行器剩余 62%：Copilot 62%；GLM 刷新失败；Wallet 12.5 USD。",
  );
  assert.equal(
    model.summary(view(undefined), now),
    "Usage. Architects · no current data: Claude unknown; Codex unknown; " +
      "AGY unknown. Executors · no current data.",
  );
  const [codex] = view(quota)[0].sources.slice(1);
  assert.deepEqual(model.described(codex, now), {
    name: "Codex",
    text: "5h · resets in 2h 10m",
    label: "Codex · 8% left · 5h · Reset " + date(now + 7800 * second, true),
  });
  const { label } = model.described({ ...codex, state: "stale" }, now);
  assert(label.endsWith(" · Updated " + date(now, true)), label);
});

/** A reader with a clock and a daemon that this test moves. */
function reading() {
  let time = now;
  let timer: { at: number; run: () => void } | undefined;
  const asked: string[] = [];
  const answers: { resolve(quota: object): void; reject(): void }[] = [];
  const reader = quotaReader({
    now: () => time,
    changed() {},
    after(ms: number, run: () => void) {
      assert(!timer, "one timer at a time");
      const own = (timer = { at: time + ms, run });
      return () => {
        if (timer === own) timer = undefined;
      };
    },
    read(path: string) {
      asked.push(path + " " + (time - now) / second);
      const { promise, resolve, reject } = Promise.withResolvers<object>();
      answers.push({ resolve, reject: () => reject(Error("failed")) });
      return promise;
    },
  });
  const settle = () => new Promise(setImmediate);
  return {
    reader,
    asked: () => asked.splice(0),
    waits: () => !!timer,
    async answer(quota?: object) {
      const next = answers.shift()!;
      if (quota) next.resolve(quota);
      else next.reject();
      await settle();
    },
    /** Let the clock run. The daemon answers or fails at once. */
    async pass(ms: number, fails = false) {
      for (const end = time + ms; ;) {
        while (answers.length)
          await this.answer(fails ? undefined : { claude: { at: time } });
        if (!timer || timer.at > end) return void (time = end);
        time = timer.at;
        const { run } = timer;
        timer = undefined;
        run();
        await settle();
      }
    },
  };
}
const strip = { strip: true, online: true, visible: true };

test("the header checks every two minutes and the sheet every half", async () => {
  const t = reading();
  assert.deepEqual(t.reader.view(), { pending: "", now });
  await t.pass(10 * minute);
  assert.deepEqual(t.asked(), [], "nobody looks");
  t.reader.watch(strip);
  assert.equal(t.reader.view().pending, "poll=1");
  await t.pass(5 * minute);
  assert.deepEqual(t.asked(), [
    "quota?poll=1 600",
    "quota?poll=1 720",
    "quota?poll=1 840",
  ]);
  // Opening the sheet asks at once if the last check is older than its pause.
  t.reader.watch({ sheet: true });
  await t.pass(minute);
  assert.deepEqual(t.asked(), [
    "quota?poll=1 900",
    "quota?poll=1 930",
    "quota?poll=1 960",
  ]);
  // Closing it returns to the longer pause, counted from the last request.
  t.reader.watch({ sheet: false });
  await t.pass(119 * second);
  assert.deepEqual(t.asked(), []);
  await t.pass(second);
  assert.deepEqual(t.asked(), ["quota?poll=1 1080"]);
  t.reader.watch({ strip: false });
  assert.equal(t.waits(), false, "no timer without a view");
  await t.pass(10 * minute);
  assert.deepEqual(t.asked(), []);
});

test("a hidden or disconnected client asks for no usage", async () => {
  for (const key of ["visible", "online"]) {
    const t = reading();
    t.reader.watch(strip);
    await t.pass(30 * second);
    t.reader.watch({ [key]: false });
    await t.pass(10 * minute);
    assert.deepEqual(t.asked(), ["quota?poll=1 0"], key);
    // Back again with an old answer it asks at once, and only once.
    t.reader.watch({ [key]: true });
    t.reader.watch({ [key]: true });
    await t.pass(second);
    assert.deepEqual(t.asked(), ["quota?poll=1 630"], key);
    // A short absence changes nothing.
    t.reader.watch({ [key]: false });
    await t.pass(20 * second);
    t.reader.watch({ [key]: true });
    await t.pass(98 * second);
    assert.deepEqual(t.asked(), [], key);
    await t.pass(second);
    assert.deepEqual(t.asked(), ["quota?poll=1 750"], key);
  }
});

test("a return after a failure does not wait for the pause", async () => {
  const t = reading();
  t.reader.watch(strip);
  await t.pass(119 * second);
  await t.pass(second, true);
  assert.deepEqual(t.asked(), ["quota?poll=1 0", "quota?poll=1 120"]);
  t.reader.watch({ visible: false });
  await t.pass(10 * second);
  // The last request is 10 seconds old, but the last answer is 130.
  t.reader.watch({ visible: true });
  assert.deepEqual(t.asked(), ["quota?poll=1 130"]);
});

test("one request runs at a time and a failure keeps the numbers", async () => {
  const t = reading();
  t.reader.watch({ ...strip, sheet: true });
  assert.equal(t.reader.ask("all"), undefined);
  await t.pass(0);
  const first = t.reader.view().quota;
  assert(first.claude);
  t.asked();
  await t.pass(second);
  const pressed = t.reader.ask("account=one");
  assert.equal(t.reader.view().pending, "account=one");
  // A slow answer is not asked for again, not even on a return.
  const { asked } = t;
  for (const visible of [false, true]) t.reader.watch({ visible });
  assert.equal(t.reader.ask("poll=1"), undefined);
  assert.deepEqual(asked(), ["quota?account=one 1"]);
  await t.answer();
  assert.equal(await pressed, false);
  assert.equal(t.reader.view().pending, "");
  assert.equal(t.reader.view().quota, first);
  // Its age is that of the last answer, not of the last request.
  assert.equal(t.reader.view().answered, now);
  await t.pass(30 * second);
  assert.deepEqual(asked(), ["quota?poll=1 31"]);
  assert.equal(t.reader.view().answered, now + 31 * second);
  const all = t.reader.ask("all");
  await t.answer({ codex: {} });
  assert.equal(await all, true);
  assert.deepEqual(t.reader.view().quota, { codex: {} });
});

test("an open view counts down to a reset without a request", async () => {
  const t = reading();
  t.reader.watch({ ...strip, online: false });
  const before = t.reader.view();
  await t.pass(3 * minute);
  assert.equal(t.reader.view().now, now + 3 * minute);
  assert.notEqual(t.reader.view(), before);
  assert.deepEqual(t.asked(), []);
  // A view that opens again does not show the time of the last one.
  t.reader.watch({ strip: false });
  await t.pass(5 * minute);
  assert.equal(t.reader.view().now, now + 3 * minute);
  t.reader.watch({ strip: true });
  assert.equal(t.reader.view().now, now + 8 * minute);
});
