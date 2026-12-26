import assert from "node:assert/strict";
import {
  connect,
  enter,
  navigate,
  opened,
  overflowing,
  settled,
  sheet,
  simulate,
} from "./browser-client.mjs";

// What surrounds a conversation: the two panels, the pages, the search and
// the keys that work everywhere. The stream and the data API are controlled,
// including the exact moment at which a row moves or an attempt is replaced.
function example(now) {
  const subject = (id, title, adapter = "claude", model = "Opus 5.6") => ({
    id,
    title,
    cwd: "/work/atlas-web",
    adapter,
    model,
  });
  const sub = (slot, title, text, tokens) => ({
    slot,
    title,
    tokens,
    status: "running",
    step: "read",
    summary: { text, at: now },
  });
  const job = (id, name, executor, label) => ({
    id,
    parent: "queue",
    subject: "backoff",
    attempt: "attempt-" + id,
    status: "running",
    member: { name },
    executor,
    activity: { current: { label, at: now } },
  });
  return {
    throughSeq: 1,
    language: "en",
    mainstage: true,
    quotaEnabled: true,
    features: { send: ["queue", "interrupt"], inbox: ["ignore"] },
    profiles: [
      { adapter: "claude", levels: [] },
      { adapter: "codex", levels: [] },
      { adapter: "agy", levels: [] },
    ],
    subjects: [
      subject("kit", "SDK quickstart"),
      subject("links", "Deep links"),
      subject("keys", "Keyboard navigation"),
      subject("dark", "Dark mode tokens", "agy", "Gemini"),
      subject("schema", "Webhook schema"),
      subject("offline", "Offline cache"),
      subject("backoff", "Queue backoff", "codex", "GPT-6.3-Astra"),
      subject("payment", "Checkout retries"),
    ],
    runs: [
      {
        id: "queue",
        subject: "backoff",
        architect: "codex",
        attempt: "b",
        status: "delegated",
        started: now - 138000,
        group: { jobs: ["retry", "restart"] },
        activity: {
          latest: {
            kind: "progress",
            text: "Testing webhook delivery across restarts.",
            at: now,
          },
        },
      },
      job("retry", "Retry backoff", "Neon", "Implementing jitter"),
      job("restart", "Restart recovery", "GLM", "Running queue tests"),
      {
        id: "checkout",
        subject: "payment",
        architect: "claude",
        attempt: "a",
        status: "running",
        started: now - 222000,
        text: "Check duplicate submissions and retries.",
        activity: {
          latest: {
            kind: "progress",
            text: "Verifying duplicate submissions and retries.",
            at: now,
          },
          subagents: {
            items: [
              sub(
                1,
                "Double-click tests",
                "Checking concurrent submissions",
                12400,
              ),
              sub(2, "Network retries", "Replaying a timeout", 8100),
            ],
          },
        },
      },
    ],
    inbox: [
      {
        id: "offline-prompt",
        subject: "offline",
        questionId: "first",
        kind: "question",
        needs: true,
        text: "Clear cache on sign-out?",
        form: {
          custom: true,
          choices: [
            "Clear all cached articles on sign-out",
            "Keep downloads, require sign-in to read",
            "Ask the user on each device",
          ],
        },
      },
      {
        id: "dark-review",
        source: "previous",
        subject: "dark",
        kind: "unread",
        text: "All 18 colors pass",
      },
      {
        id: "webhook",
        source: "delivery",
        subject: "schema",
        kind: "unread",
        text: "Schema is compatible",
      },
    ],
    inputs: [],
    exchanges: [
      {
        id: "review",
        text: "How did the dark mode review go?",
        status: "done",
        subject: "dark",
      },
      {
        id: "order",
        text: "Make checkout safe against double clicks. Keep the existing API compatible.",
        status: "done",
        subject: "payment",
      },
    ],
    entries: [
      {
        id: "review-note",
        subject: "dark",
        architect: "agy",
        role: "Architect",
        text: "All 18 color tokens pass the contrast check. The last fix was the placeholder text in the search field.",
      },
      {
        id: "review-order",
        subject: "payment",
        architect: "claude",
        role: "Architect",
        run: "checkout",
        text: "I found a race in `submitOrder()`. Two clicks could fire before the checkout button was disabled.\n\nRetries now reuse the same order key. The API stays compatible, and all 18 existing tests pass.\n\nI’m checking double clicks and network timeouts in parallel.",
      },
      {
        id: "offline-prompt",
        subject: "offline",
        role: "Architect",
        text: "Should saved articles stay available after sign-out?",
      },
      {
        id: "webhook",
        subject: "schema",
        role: "Architect",
        run: "delivery",
        text: "Schema is compatible",
      },
      {
        id: "keys-request",
        subject: "keys",
        role: "You",
        text: "Check keyboard navigation at narrow widths.",
      },
      {
        id: "keys-answer",
        subject: "keys",
        role: "Architect",
        architect: "Architect-Claude",
        text: "Focus now returns to the selected project when you close the editor.",
      },
    ],
    timeline: [
      { exchange: 0, entries: [0] },
      { exchange: 1, entries: [1] },
      { target: 4, entries: [4, 5] },
    ],
  };
}

function quota(now) {
  const window = (minutes, usedPercent, delta) => ({
    minutes,
    usedPercent,
    resetsAt: Math.floor((now + delta) / 1000),
  });
  const sample = (a, b) => ({
    state: "available",
    checkedAt: now,
    windows: [window(300, a, 5520000), window(10080, b, 292000000)],
  });
  return {
    claude: {
      ...sample(100, 31),
      state: "exhausted",
      windows: [
        { ...window(300, undefined, 5520000), limited: true },
        { ...window(10080, 31, 292000000), cached: true },
      ],
    },
    codex: sample(47.6, 37),
    agy: {
      groups: [
        { name: "Gemini", ...sample(14, 53) },
        { name: "Claude / GPT", ...sample(82, 74) },
      ],
    },
    executorAccounts: [
      {
        id: "Copilot",
        checkedAt: now,
        budgets: [
          { name: "Daily budget", total: 10, remaining: 6.2, unit: "USD" },
        ],
        items: [{ name: "Subscription", unlimited: true }],
      },
      {
        id: "GLM",
        checkedAt: now,
        budgets: [
          { name: "Daily budget", total: 20, remaining: 16.6, unit: "USD" },
        ],
      },
    ],
  };
}

/** What the keyboard is on. */
const focused = (page) =>
  page.evaluate(() => document.activeElement.dataset.testid);
const frames = (page) =>
  page.evaluate(async () => {
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
  });

export async function workspaceScenarios(browser, listen, settle) {
  const errors = [];
  /** A page with a daemon of its own. `writes` lists what it was sent. */
  async function open(options) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    page.on("pageerror", (e) => errors.push(e.message));
    const now = Date.now(),
      state = example(now),
      writes = [];
    const publish = await simulate(page, state, (path, request) => {
      if (request.method() === "POST")
        writes.push([path, request.postDataJSON()]);
      return path.startsWith("quota")
        ? quota(now)
        : path.includes("activity")
          ? { run: "checkout", attempt: "a", tail: [] }
          : {};
    });
    await connect(page, listen, "synthetic");
    await settled(page);
    const box = (id) =>
      page
        .getByTestId(id)
        .evaluate((n) =>
          (({ x, width }) => ({ x, width }))(n.getBoundingClientRect()),
        );
    /** Wait until neither a panel nor a sheet moves any more. */
    async function still() {
      await settle(page);
      for (let last, same = 0; same < 5;) {
        await frames(page);
        const now = await page
          .locator('[data-testid^="panel-"], [data-testid="close"]')
          .evaluateAll((all) =>
            JSON.stringify(all.map((n) => n.getBoundingClientRect())),
          );
        same = now === last ? same + 1 : 0;
        last = now;
      }
    }
    return {
      page,
      state,
      writes,
      item: (id) => page.getByTestId(id),
      box,
      /** Announce the state and wait until the page has drawn it. */
      async publish() {
        const answer = page.waitForResponse((r) =>
          r.url().includes("/v1/snapshot"),
        );
        publish();
        await answer;
        await frames(page);
      },
      still,
      async shot(name) {
        await still();
        assert.deepEqual(await overflowing(page), [], name);
        if (process.env.AEOLUS_SCREENSHOTS)
          await page.screenshot({
            path: process.env.AEOLUS_SCREENSHOTS + "/" + name + ".png",
          });
      },
      close: () => context.close(),
    };
  }

  await desktop(open);
  await widths(open);
  await stable(open);
  await phone(open);
  assert.deepEqual(errors, []);
}

/** Everything beside the conversation at once, and either panel hidden. */
async function desktop(open) {
  const t = await open({
    viewport: { width: 1280, height: 800 },
    colorScheme: "dark",
  });
  const { page, state, item, box, publish, shot, still } = t;
  const press = (key) => page.keyboard.press(key);
  assert.match(
    await item("project-list").innerText(),
    /^Inbox\s+Needs you\s+1\s+Unread\s+2\s+Running\s+2\s[^]*\sIdle\s+6\s/,
  );
  const cards = page.locator('[data-testid^="work-"]');
  const steps = page.locator('[data-testid^="step-"]');
  assert.equal(await cards.count(), 2);
  assert.equal(await steps.count(), 4);
  assert.match(await cards.first().innerText(), /12,400/);
  assert(
    (await item("usage-link").boundingBox()).y <
      (await item("settings-link").boundingBox()).y,
  );
  assert.deepEqual(
    await item("panel-left").locator("[aria-current=page]").allInnerTexts(),
    ["Console"],
  );
  await shot("desktop-dark");
  await item("theme").click();
  await shot("desktop-light");
  const background = () =>
    page.evaluate(() => {
      return getComputedStyle(document.querySelector("[data-testid=sky]"))
        .backgroundColor;
    });
  assert.equal(await background(), "rgb(242, 242, 246)");
  const needs = item("summary-needs"),
    unread = item("summary-unread");
  await needs.click();
  await item("peek-notice-offline-prompt").waitFor();
  await unread.click();
  assert.equal(await needs.getAttribute("aria-expanded"), "false");
  assert.equal(await unread.getAttribute("aria-expanded"), "true");
  await item("peek-notice-webhook").waitFor();
  await unread.click();
  assert.equal(await item("peek-notice-webhook").count(), 0);
  assert.equal(await item("notice-webhook").count(), 1);

  const height = async (id) => (await item(id).boundingBox()).height;
  for (const id of ["main-link", "summary-needs", "subject-kit", "usage-link"])
    assert((await height(id)) >= 44 && (await height(id)) <= 48, id);
  assert.equal(await height("group-inbox"), 36);

  // A row that cannot show everything tells it to a resting mouse.
  const row = item("notice-offline-prompt");
  await row.hover();
  assert.equal(
    await row.getAttribute("title"),
    "Needs you · Offline cache · Clear cache on sign-out? · /work/atlas-web",
  );
  assert.equal(await item("theme").getAttribute("title"), "Dark");

  // Either panel gives its room to the conversation. The key that hid it is
  // then on the button that brings it back.
  await item("draft").fill("keep this draft");
  const [left, right] = [await box("panel-left"), await box("panel-right")];
  const middle = () => box("entries");
  assert.deepEqual(await middle(), {
    x: left.width,
    width: 1280 - left.width - right.width,
  });
  assert.equal(await item("projects").count(), 0);
  assert.equal(await item("activity").count(), 0);
  await item("hide-activity").focus();
  await press("Enter");
  await item("panel-right").waitFor({ state: "hidden" });
  await still();
  assert.equal(await focused(page), "activity");
  assert.equal(await item("activity").getAttribute("aria-expanded"), "false");
  assert.deepEqual(await middle(), {
    x: left.width,
    width: 1280 - left.width - 16,
  });
  await item("hide-projects").focus();
  await press("Enter");
  await item("panel-left").waitFor({ state: "hidden" });
  await still();
  assert.equal(await focused(page), "projects");
  assert.deepEqual(await middle(), { x: 16, width: 1248 });
  await shot("desktop-focus");
  // This browser remembers it, and the draft, which belongs to the tab.
  await page.reload();
  await settled(page);
  assert.deepEqual(await middle(), { x: 16, width: 1248 });
  assert.equal(await item("draft").inputValue(), "keep this draft");
  await item("projects").focus();
  await press("Enter");
  await still();
  assert.equal(await focused(page), "hide-projects");
  await item("activity").focus();
  await press("Space");
  await still();
  assert.equal(await focused(page), "hide-activity");
  assert.equal(
    await item("hide-activity").getAttribute("aria-expanded"),
    "true",
  );
  assert.deepEqual(await middle(), {
    x: left.width,
    width: 1280 - left.width - right.width,
  });
  assert.equal(await page.locator("[aria-modal=true]").count(), 0);
  await sliding(t);

  // The details follow the attempt that was pressed and no other. A busy page
  // reports both heights of their sheet late, the second one to the handler
  // that waited for the first.
  await page.evaluate(() => {
    const { setTimeout } = window;
    const held = [];
    window.setTimeout = (run, ms, ...rest) =>
      ms ? setTimeout(run, ms, ...rest) : (held.push(run), 0);
    window.report = async () => {
      window.setTimeout = setTimeout;
      for (const run of held) {
        run();
        for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
      }
    };
  });
  await steps.first().click();
  await sheet(page).getByText("Checking concurrent submissions").waitFor();
  await frames(page);
  Object.assign(state.runs.at(-1), {
    attempt: "other",
    activity: { current: { at: Date.now(), label: "Reviewing the follow-up" } },
  });
  await publish();
  await sheet(page)
    .getByText("Activity no longer matches this attempt")
    .waitFor();
  await page.evaluate(() => window.report());
  await opened(page);
  assert.equal(await sheet(page).getByText("Replaying a timeout").count(), 0);
  await press("Escape");
  await item("close").waitFor({ state: "detached" });
  await cards.first().getByText("Reviewing the follow-up").waitFor();
  assert.equal(
    await cards.first().locator('[data-testid^="step-"]').count(),
    0,
  );
  assert.equal(await item("draft").inputValue(), "keep this draft");

  // The search opens from anywhere, but not above something else.
  await item("draft").focus();
  // The field has the focus as it appears. A timer could take it from
  // something that got it in the meantime, and would lose the first letters.
  await page.evaluate(() => {
    const { setTimeout } = window;
    window.setTimeout = () => 0;
    window.resumeTimers = () => (window.setTimeout = setTimeout);
  });
  await press("Control+k");
  await item("search").waitFor();
  assert.equal(await focused(page), "search");
  await page.evaluate(() => window.resumeTimers());
  await press("Control+k");
  assert.equal(await item("search").count(), 1);
  await press("Escape");
  await item("search").waitFor({ state: "detached" });
  assert.equal(await focused(page), "draft");
  await press("Meta+k");
  const results = page.locator('[data-testid^="result-"]');
  assert.equal(await results.count(), 8);
  await item("search").fill("atlas-web");
  await item("results").getByText("Projects", { exact: true }).waitFor();
  assert.equal(await results.count(), state.subjects.length);
  await item("scope-messages").click();
  await item("results")
    .getByText("Projects", { exact: true })
    .waitFor({ state: "detached" });
  await item("scope-projects").click();
  await item("results").getByText("Projects", { exact: true }).waitFor();
  assert.equal(await results.count(), state.subjects.length);
  await shot("search");
  await item("clear-search").click();
  await item("results").getByText("Recent projects").waitFor();
  assert.equal(await focused(page), "search");
  assert.equal(await item("search").inputValue(), "");
  await item("search").fill("race in");
  assert.equal(await item("scope-all").getAttribute("aria-checked"), "true");
  await page.locator('[data-testid^="result-payment-"]').click();
  await enter(page, "Checkout retries");
  const heading = (name) =>
    page.waitForFunction(
      (name) =>
        document.querySelector("[data-testid=title]").textContent === name,
      name,
    );
  await heading("Checkout retries");
  await item("entry-review-order").waitFor();
  await item("search").waitFor({ state: "detached" });
  await item("search-projects").click();
  await item("search").waitFor();
  await press("Escape");
  await item("search").waitFor({ state: "detached" });
  assert.equal(await focused(page), "search-projects");

  // The usage opens above the conversation. A row unfolds its numbers.
  await item("usage-link").click();
  const sources = item("usage").getByTestId(/^source-/);
  await sources.first().getByText("0%", { exact: true }).waitFor();
  assert.equal(await sources.count(), 5);
  const quotas = item("usage").getByTestId(/^\w+=\w+(:\d)?$/);
  assert.equal(await quotas.count(), 0);
  assert.equal(await item("panel-right").isVisible(), true);
  await shot("usage");
  // Two columns, as wide as other pages and no wider.
  const columns = [];
  for (const role of ["architects", "executors"])
    columns.push(await item("role-" + role).boundingBox());
  assert.equal(columns[0].y, columns[1].y);
  assert(columns[1].x > columns[0].x + columns[0].width);
  assert(columns.every(({ width }) => width > 300 && width < 400));
  for (const row of await sources.all()) await row.click();
  assert.equal(await quotas.count(), 6);
  assert.match(await quotas.first().innerText(), /0% left/);
  assert.match(await quotas.first().innerText(), /7d \(cached\)[^]*69% left/);
  await shot("usage-open");
  await heading("Checkout retries");
  assert.equal(await page.title(), "(3) Checkout retries · Aeolus");
  assert.equal(await item("panel-right").isVisible(), true);
  await press("Escape");
  await item("usage").waitFor({ state: "detached" });
  assert.equal(await focused(page), "usage-link");

  await item("group-inbox").click();
  await heading("Inbox");
  assert.equal(await item("group-inbox").getAttribute("aria-current"), "page");
  await shot("inbox");
  await settings(t);
  // The browser's own way back passes each place. Whatever was open above
  // one of them leaves no step of its own.
  assert.equal(await page.title(), "(3) Settings · Aeolus");
  for (const name of ["Inbox", "Checkout retries"]) {
    await page.goBack();
    await heading(name);
    assert.equal(await page.title(), `(3) ${name} · Aeolus`);
  }
  await page.goBack();
  await page.waitForFunction(() => document.title === "(3) Aeolus");
  await page.goForward();
  await heading("Checkout retries");
  assert.deepEqual(t.writes, []);
  await t.close();
}

/** The panel slides and the conversation follows it, unless motion is off. */
async function sliding({ page, still }) {
  // Where the panel ends and where the conversation begins, in every frame.
  const record = (id) =>
    page.evaluate(async (id) => {
      const at = (id) => document.querySelector(`[data-testid="${id}"]`);
      const [panel, list] = [at("panel-left"), at("entries")];
      const seen = [];
      at(id).click();
      for (const end = performance.now() + 700; performance.now() < end;) {
        await new Promise(requestAnimationFrame);
        seen.push([
          Math.max(0, panel.getBoundingClientRect().right),
          list.getBoundingClientRect().left,
        ]);
      }
      return seen;
    }, id);
  const between = (seen, i, width) =>
    seen.filter((at) => at[i] > (i === 1 ? 17 : 1) && at[i] < width - 1).length;
  const width = 234;
  for (const [id, sign] of [
    ["hide-projects", -1],
    ["projects", 1],
  ]) {
    const seen = await record(id);
    for (const i of [0, 1]) {
      const end = sign > 0 ? width : i === 1 ? 16 : 0;
      assert(between(seen, i, width) > 4, id + " " + JSON.stringify(seen));
      assert(
        seen.every((at, n) => !n || (at[i] - seen[n - 1][i]) * sign >= -0.5),
        id + " turns back: " + JSON.stringify(seen),
      );
      assert(Math.abs(seen.at(-1)[i] - end) < 1.5, id);
    }
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await frames(page);
  for (const id of ["hide-projects", "projects"]) {
    const seen = await record(id);
    for (const i of [0, 1]) assert.equal(between(seen, i, width), 0, id);
  }
  await page.emulateMedia({ reducedMotion: null });
  await still();
}

/** One column, tabs that the arrow keys choose, and real links. */
async function settings({ page, item, shot }) {
  await item("settings-link").click();
  const tabs = page.getByRole("tab");
  assert.equal((await page.getByRole("tablist").boundingBox()).width, 686);
  await shot("settings");
  await item("tab-general").focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await focused(page), "tab-about");
  assert.deepEqual(
    await tabs.evaluateAll((all) =>
      all.map((n) => [n.ariaSelected, n.tabIndex]),
    ),
    [
      ["false", -1],
      ["true", 0],
    ],
  );
  await page.keyboard.press("Tab");
  assert.equal(await focused(page), "license");
  const source = item("source");
  assert.deepEqual(
    await source.evaluate((n) => [n.nodeName, n.href, n.target, n.rel]),
    [
      "A",
      "https://github.com/troy-mitchell/Aeolus",
      "_blank",
      "noopener noreferrer",
    ],
  );
  await item("tab-about").focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await focused(page), "tab-general");
  // Another language draws the page anew. The keyboard goes on where it was.
  for (const [id, label] of [
    ["language-zh-CN", "设置"],
    ["language-default", "Settings"],
  ]) {
    await item(id).focus();
    await page.keyboard.press("Space");
    await item("settings-link").getByText(label, { exact: true }).waitFor();
    assert.equal(await focused(page), id);
  }
}

/** How wide the panels are, and from where on they stay open. */
async function widths(open) {
  const t = await open({ viewport: { width: 2000, height: 800 } });
  const { page, item, box, still, shot } = t;
  for (const [width, left, right] of [
    [2000, 292, 346],
    [1440, 292, 346],
    [1360, 263, 299],
    [1280, 234, 252],
    [1111, 234, 252],
    [1000, 234],
    [801, 234],
  ]) {
    await page.setViewportSize({ width, height: 800 });
    await still();
    const near = (a, b) => assert(Math.abs(a - b) < 0.6, width + ": " + a);
    near((await box("panel-left")).width, left);
    assert.equal(await item("projects").count(), 0);
    assert.equal(await item("panel-right").isVisible(), !!right);
    if (right) near((await box("panel-right")).width, right);
    near((await box("entries")).width, width - left - (right ?? 16));
  }
  // A sheet that is open stays while the window changes.
  await item("usage-link").click();
  for (const width of [801, 390, 1360]) {
    await page.setViewportSize({ width, height: 800 });
    await still();
    const boxes = [];
    for (const role of ["architects", "executors"])
      boxes.push(await item("role-" + role).boundingBox());
    assert.equal(boxes[0].y === boxes[1].y, width > 390, width + " columns");
    await shot("usage-" + width);
  }
  await page.keyboard.press("Escape");
  await item("usage").waitFor({ state: "detached" });
  await item("group-inbox").click();
  await still();
  assert.equal((await box("inbox-needs")).width, 762);
  await page.setViewportSize({ width: 1600, height: 800 });
  await still();
  assert.equal((await box("inbox-needs")).width, 790);
  await item("main-link").click();
  await settled(page);

  // A drawer is modal. The same panel beside the conversation is not.
  await page.setViewportSize({ width: 1000, height: 720 });
  await item("activity").click();
  await still();
  assert.equal((await box("panel-right")).width, 348);
  const drawer = page.getByRole("dialog", { name: "Activity" });
  assert.equal(await drawer.getAttribute("aria-modal"), "true");
  const inert = () => item("status").evaluate((n) => !!n.closest("[inert]"));
  assert.equal(await inert(), true);
  // It stays at its edge while it turns into one.
  const places = page.evaluate(async () => {
    const panel = document.querySelector("[data-testid=panel-right]");
    const seen = [];
    while (innerWidth === 1000) await new Promise(requestAnimationFrame);
    for (const end = performance.now() + 500; performance.now() < end;) {
      await new Promise(requestAnimationFrame);
      seen.push(innerWidth - panel.getBoundingClientRect().right);
    }
    return [...new Set(seen)];
  });
  await page.setViewportSize({ width: 1111, height: 720 });
  assert.deepEqual(await places, [0]);
  await shot("resized");
  assert.equal(await page.locator("[aria-modal=true]").count(), 0);
  assert.equal(await drawer.count(), 0);
  assert.equal(await inert(), false);
  await page.setViewportSize({ width: 1000, height: 720 });
  await still();
  assert.equal(await item("panel-right").isVisible(), false);

  // What is hidden on a wide page is still a drawer on a narrow one.
  await item("hide-projects").click();
  await still();
  await page.setViewportSize({ width: 600, height: 720 });
  await item("projects").click();
  await still();
  assert.equal((await box("panel-left")).width, 304);
  await item("hide-projects").click();
  await item("panel-left").waitFor({ state: "hidden" });
  assert.equal(await focused(page), "projects");
  assert.deepEqual(
    await page.evaluate(() => [
      localStorage.getItem("aeolus.left"),
      localStorage.getItem("aeolus.right"),
    ]),
    ["hidden", null],
  );
  await t.close();
}

/** A row that moves to another group keeps the keyboard, and the rest stays. */
async function stable(open) {
  const t = await open({ viewport: { width: 1000, height: 600 } });
  const { page, state, item, publish, still } = t;
  for (let i = 0; i < 40; i++)
    state.subjects.unshift({
      id: "more" + i,
      title: "Project " + i,
      cwd: "/work/more",
      adapter: "claude",
      model: "Opus 5.6",
    });
  await publish();
  const list = item("project-list");
  const row = item("subject-more5");
  await list.evaluate((n) => (n.scrollTop = 400));
  await row.focus();
  await still();
  // The first row in sight and where it is.
  const place = (id) =>
    list.evaluate((list, id) => {
      const { top } = list.getBoundingClientRect();
      const rows = [...list.querySelectorAll('[data-testid^="subject-"]')];
      const y = (n) => n.getBoundingClientRect().top - top;
      const row = id
        ? rows.find((n) => n.dataset.testid === id)
        : rows.find((n) => y(n) > 0);
      return [row.dataset.testid, y(row)];
    }, id);
  const [first, y] = await place();
  assert.notEqual(first, "subject-more5");
  const run = {
    id: "moved",
    subject: "more5",
    architect: "claude",
    attempt: "a",
    status: "running",
    started: Date.now(),
  };
  for (const change of [
    () => state.runs.push(run),
    () => (run.status = "queued"),
    () => state.runs.pop(),
  ]) {
    change();
    await publish();
    assert.equal(await focused(page), "subject-more5");
    assert.deepEqual(await place(first), [first, y]);
  }
  // The panel is the same one after it was a drawer for a while.
  for (const width of [600, 1000]) {
    await page.setViewportSize({ width, height: 600 });
    await still();
  }
  assert.deepEqual(await place(first), [first, y]);
  await t.close();
}

/** Both panels are drawers, for a finger, a mouse and a keyboard. */
async function phone(open) {
  const t = await open({
    viewport: { width: 390, height: 844 },
    colorScheme: "dark",
  });
  const { page, item, shot, still, writes } = t;
  const press = (key) => page.keyboard.press(key);
  const inert = () => item("status").evaluate((n) => !!n.closest("[inert]"));
  const hidden = (side) => item("panel-" + side).waitFor({ state: "hidden" });
  await shot("phone-dark");
  await item("activity").click();
  await shot("phone-activity");
  assert.equal(await inert(), true);
  await press("Escape");
  await hidden("right");
  assert.equal(await inert(), false);
  assert.equal(await focused(page), "activity");
  await item("projects").click();
  assert((await item("subject-kit").boundingBox()).height >= 50);
  await item("theme").click();
  await shot("phone-inbox");
  // The keyboard stays in the drawer.
  for (let i = 0; i < 24; i++) {
    await press("Tab");
    assert(
      await page.evaluate(() => {
        const { activeElement: active, body } = document;
        return active === body || active.closest("[data-testid=panel-left]");
      }),
    );
  }
  await item("left-projects").click();
  await hidden("left");
  await item("projects").click();
  await press("Control+k");
  await item("search").waitFor();
  await hidden("left");
  assert.equal(await item("close").count(), 1);
  await press("Escape");
  await item("search").waitFor({ state: "detached" });
  assert.equal(await inert(), false);
  // A form that is closed gives the keyboard back to the button.
  await item("projects").click();
  await item("new-project").click();
  await item("project-cwd").waitFor();
  await shot("phone-new-project");
  await press("Escape");
  await item("project-cwd").waitFor({ state: "detached" });
  assert.equal(await focused(page), "projects");
  await navigate(page, "usage-link");
  await hidden("left");
  await item("usage").waitFor();
  await shot("phone-usage");
  await press("Escape");
  await item("usage").waitFor({ state: "detached" });
  for (const [link, name] of [
    ["group-inbox", "inbox"],
    ["settings-link", "settings"],
  ]) {
    await navigate(page, link);
    await hidden("left");
    await item(name).waitFor();
    await shot("phone-page-" + name);
  }
  await item("back").click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 320, height: 640 });
  await item("projects").click();
  const { x, width } = await t.box("panel-left");
  assert.deepEqual([x, width], [0, 320]);
  await still();
  await shot("phone-narrow");
  assert.deepEqual(writes, []);
  await t.close();
}
