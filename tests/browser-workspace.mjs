import assert from "node:assert/strict";

// Serve the real bundle. Only the stream and data API use controlled
// fixtures, including the exact point a question or attempt is superseded.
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

export async function workspaceScenarios(browser, listen, settle) {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    colorScheme: "dark",
  });
  page.setDefaultTimeout(6000);
  const errors = [],
    writes = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const now = Date.now(),
    state = example(now);
  let stream, posted;
  await page.routeWebSocket("**/events", (ws) => {
    stream = ws;
  });
  const publish = () => stream.send(String(++state.throughSeq));
  await page.route("**/v1/**", (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    if (req.method() === "POST") {
      writes.push(path);
      posted = req.postDataJSON();
    }
    const json =
      path === "/v1/snapshot"
        ? { state, revision: String(state.throughSeq) }
        : path === "/v1/quota"
          ? quota(now)
          : path.includes("activity")
            ? { run: "checkout", attempt: "a", tail: [] }
            : {};
    return route.fulfill({ json });
  });
  const shot = async (name) => {
    await settle(page);
    const issues = await page.evaluate(() => {
      const overflow = [];
      for (const node of document.querySelectorAll(
        ".work,header,main,.composer,.thread,.page,dialog[open],.navigator,.inspector,.live-card",
      )) {
        if (node.clientWidth && node.scrollWidth > node.clientWidth + 1)
          overflow.push(node.className || node.nodeName);
      }
      if (document.getElementById("workspace").scrollLeft)
        overflow.push("workspace");
      return overflow;
    });
    assert.deepEqual(issues, [], name);
    if (/^(desktop|phone)-(light|dark)$/.test(name)) {
      const result = await page.evaluate(() => {
        function luminance(color) {
          const [r, g, b] = color.match(/\d+/g).map((n) => {
            const s = Number(n) / 255;
            return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        }
        const bg = luminance(
          getComputedStyle(document.documentElement).backgroundColor,
        );
        const text = [
          ...document.querySelectorAll(
            ".thread .excerpt span, .thread .markdown p",
          ),
        ];
        const starts = Array.from(
          document.querySelectorAll(".thread .message:has(.turn-tools)"),
        );
        return {
          contrast: Math.min(
            ...text.map((n) => {
              const fg = luminance(getComputedStyle(n).color);
              return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
            }),
          ),
          size: Math.min(
            ...text.map((n) => parseFloat(getComputedStyle(n).fontSize)),
          ),
          dividers: starts.filter(
            (n) => parseFloat(getComputedStyle(n).borderTopWidth) > 0,
          ).length,
          folded: document.querySelectorAll(".thread .folded .excerpt").length,
        };
      });
      assert.equal(result.folded, 2, name);
      assert.ok(result.contrast >= 10, name + " contrast " + result.contrast);
      assert.ok(result.size >= 15, name + " size " + result.size);
      assert.equal(result.dividers, 2, name);
    }
    if (process.env.AEOLUS_SCREENSHOTS)
      await page.screenshot({
        path: process.env.AEOLUS_SCREENSHOTS + "/" + name + ".png",
      });
  };
  const get = (selector) => page.locator(selector);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const tap = (name) => button(name).first().click();
  try {
    await page.goto("http://" + listen);
    await page.fill("#token", "synthetic");
    await tap("Connect");
    await get(".live-card").first().waitFor();
    assert.deepEqual(await get(".nav-group .numbers").allTextContents(), [
      "3",
      "2",
      "3",
    ]);
    assert.equal(await get(".live-card").count(), 2);
    assert.equal(await get(".live-card .step").count(), 4);
    assert.match(await get(".live-card").first().innerText(), /12,400/);
    assert.equal(await get(".nav-foot .nav-link").first().innerText(), "Usage");
    await shot("desktop-dark");
    await tap("Light");
    await shot("desktop-light");
    await page.setViewportSize({ width: 390, height: 844 });
    await shot("phone-light");
    const endGap = () =>
      get("main").evaluate(
        (n) => n.scrollHeight - n.clientHeight - n.scrollTop,
      );
    assert.ok((await endGap()) < 2);
    await get("main").evaluate((n) => (n.scrollTop = 0));
    await page.setViewportSize({ width: 360, height: 710 });
    await settle(page);
    assert.ok((await endGap()) > 80);
    await get("main").evaluate((n) => (n.scrollTop = n.scrollHeight));
    await page.setViewportSize({ width: 1280, height: 800 });
    await get(".composer textarea").fill("keep this draft");
    await tap("Hide activity");
    await tap("Hide sidebar");
    await shot("desktop-focus");
    await tap("Projects");
    await tap("Show activity");
    await get(".live-card .step").first().click();
    await get("dialog[open] .native-child").first().waitFor();
    state.runs.at(-1).attempt = "other";
    state.runs.at(-1).activity = {
      current: { at: now, label: "Reviewing the follow-up" },
    };
    publish();
    await get("dialog[open]")
      .getByText("Activity no longer matches this attempt")
      .waitFor();
    assert.equal(await get("dialog[open] .native-child").count(), 0);
    await page.keyboard.press("Escape");
    await get("dialog").waitFor({ state: "detached" });
    await get(".live-card").getByText("Reviewing the follow-up").waitFor();
    assert.equal(await get(".live-card").first().locator(".step").count(), 0);
    assert.equal(
      await page.inputValue(".composer textarea"),
      "keep this draft",
    );
    // A replacement attempt with identical button text must not accept an
    // old Stop and send event. Closing the drawer must retain this draft.
    await tap("Checkout retries");
    await get(".composer textarea").fill("one correction");
    state.runs.at(-1).inputClosed = true;
    publish();
    const live = get(".live-card").first();
    await live.getByText(/Input closed/).waitFor();
    assert.equal(
      await live.locator("p").textContent(),
      "Reviewing the follow-up",
    );
    assert(await button("Send").isDisabled());
    await page.keyboard.press("Enter");
    assert.equal(await page.inputValue(".composer textarea"), "one correction");
    assert.deepEqual(writes, []);
    Object.assign(state.runs.at(-1), {
      inputClosed: true,
      canStopAndSend: true,
    });
    publish();
    const stop = button("Stop and send");
    await stop.waitFor();
    const stale = await stop.elementHandle();
    state.runs.at(-1).attempt = "replacement";
    state.runs.at(-1).activity.current.label = "Following new attempt";
    publish();
    await page.waitForFunction((b) => !b.isConnected, stale);
    await stop.waitFor();
    assert.equal(
      await get(".live-card").first().locator("p").textContent(),
      "Waiting for client exit",
    );
    await stale.evaluate((b) => b.click());
    assert.equal(await page.inputValue(".composer textarea"), "one correction");
    assert.deepEqual(writes, []);
    const run = state.runs.at(-1);
    // Without a proven stop, ending the turn takes an explicit confirmation.
    Object.assign(run, { canStopAndSend: false, canEndAndSend: true });
    publish();
    await stop.waitFor({ state: "detached" });
    const end = button("End turn and send");
    await end.waitFor();
    assert.equal(
      await get(".composer textarea").getAttribute("placeholder"),
      "This client no longer accepts input · End turn and send · Queue",
    );
    const answer = async (choice, act) => {
      const [dialog] = await Promise.all([
        page.waitForEvent("dialog").then(async (d) => {
          await d[choice]();
          return d.message();
        }),
        act(),
      ]);
      assert.match(dialog, /current and background work stops/);
    };
    await shot("closed-input");
    await answer("dismiss", () => end.click());
    assert.equal(await page.inputValue(".composer textarea"), "one correction");
    assert.deepEqual(writes, []);
    await get(".composer textarea").focus();
    await answer("accept", () => page.keyboard.press("Control+x"));
    await page.waitForFunction(
      () => !document.querySelector(".composer textarea").value,
    );
    const target = {
      mode: "endAndSend",
      expectedRun: run.id,
      expectedAttempt: run.attempt,
    };
    const { requestId, ...body } = posted;
    assert.deepEqual(body, { text: "one correction", ...target });
    // A held message can go next as it is. Later ones keep their place.
    for (const [i, text] of ["First held", "Second held"].entries()) {
      state.inputs.push({ id: "held" + i, mode: "queue", status: "held" });
      state.entries.push({
        id: "held" + i,
        inputId: "held" + i,
        subject: "payment",
        run: run.id,
        role: "You",
        text,
      });
    }
    publish();
    await get(".thread").getByText("Second held").waitFor();
    const release = button("End turn and send now");
    assert.equal(await release.count(), 1);
    assert.equal(
      await page.locator(".message", { has: release }).getAttribute("data-entry"),
      "held0",
    );
    await answer("dismiss", () => release.click());
    assert.equal(writes.length, 1);
    await answer("accept", () => release.click());
    await page.waitForFunction(
      () => !sessionStorage.getItem("aeolus.retry.subjects/payment/send"),
    );
    assert.equal(writes.length, 2);
    assert.notEqual(posted.requestId, requestId);
    assert.deepEqual(posted, { requestId: posted.requestId, ...target });
    Object.assign(run, { canEndAndSend: false, endingForInput: true });
    publish();
    await release.waitFor({ state: "detached" });
    assert.equal(await end.count(), 0);
    assert.equal(await button("Queue").count(), 1);
    assert.equal(
      await get(".live-card").first().locator("p").textContent(),
      "Waiting for client exit",
    );
    delete run.endingForInput;
    writes.length = state.inputs.length = 0;
    state.entries.splice(-2);
    const previousCard = await get(
      '.thread [data-progress="checkout"]',
    ).elementHandle();
    const started = Date.now() - 3000;
    Object.assign(run, {
      inputClosed: false,
      canStopAndSend: false,
      interruptTimeline: {
        attempt: run.attempt,
        segments: [{ id: "follow", started, superseded: true }],
      },
    });
    state.inputs.push({ id: "follow", mode: "interrupt", status: "started" });
    state.entries.push({
      id: "correction",
      subject: "payment",
      run: run.id,
      role: "You",
      text: "New scope",
      inputId: "follow",
    });
    state.timeline[1].previous = { run: state.runs.length - 1, segment: 0 };
    state.timeline.push({
      target: state.entries.length - 1,
      entries: [state.entries.length - 1],
      run: state.runs.length - 1,
    });
    publish();
    await page.waitForFunction((b) => !b.isConnected, previousCard);
    const checkCards = async () => {
      const live = get('.thread [data-progress="checkout"]');
      await live.waitFor();
      assert.equal(await live.count(), 1);
      assert.equal(
        await live.locator(".activity [data-since]").getAttribute("data-since"),
        String(started),
      );
      assert.equal(
        await get('.live-card[data-run="checkout"] time').getAttribute(
          "data-since",
        ),
        String(started),
      );
      const text = await get(".thread").innerText();
      assert.match(text, /Superseded[\s\S]*New scope[\s\S]*Running/);
    };
    await checkCards();
    await tap("Console");
    await checkCards();
    state.timeline.pop();
    delete state.timeline[1].previous;
    state.entries.pop();
    state.inputs.pop();
    delete run.interruptTimeline;
    publish();
    assert.equal(
      await page.inputValue(".composer textarea"),
      "keep this draft",
    );
    await page.keyboard.press("Control+k");
    await get("dialog[open] input").fill("atlas-web");
    assert.equal(
      await get("dialog[open] .summary").count(),
      state.subjects.length,
    );
    await page.keyboard.press("Escape");
    await tap("Usage");
    await get(".quota").getByText("0% left", { exact: true }).waitFor();
    assert.equal(await get(".quota").count(), 6);
    assert.match(
      await get(".quota").first().innerText(),
      /7d \(cached\).*69% left/s,
    );
    await shot("usage");
    // Neither a small balance nor light use rounds to an endpoint.
    assert.deepEqual(
      await page.evaluate(async () => {
        const { usage } = await import("/panels.js");
        const now = Date.now();
        const windows = [
          { minutes: 10, usedPercent: 99.998 },
          { minutes: 20, usedPercent: 0.001 },
          { minutes: 30, usedPercent: 99.6 },
          { minutes: 40, usedPercent: 0.4 },
          { minutes: 50 },
          {
            minutes: 60,
            resetsAt: Math.floor(now / 1000) - 1,
            usedPercent: 60,
          },
          { minutes: 70, limited: true },
        ];
        const [, card] = usage(
          { state: { profiles: [{ adapter: "example" }] } },
          { example: { windows, checkedAt: now } },
        );
        return [...card.querySelectorAll(".meter b")].map((n) => n.textContent);
      }),
      [
        "<0.01% left",
        ">99.99% left",
        "0.4% left",
        "99.6% left",
        "unavailable",
        "0% left",
      ],
    );
    await tap("Console");
    await tap("Dark");
    Object.assign(state, example(now), { throughSeq: state.throughSeq });
    publish();
    await get(".live-card").first().getByText("Double-click tests").waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await get(".composer textarea").fill("");
    await shot("phone-dark");
    await tap("Show activity");
    await shot("phone-activity");
    assert.equal(await get(".work").getAttribute("inert"), "");
    await page.keyboard.press("Escape");
    assert(
      await button("Show activity").evaluate(
        (b) => b === document.activeElement,
      ),
    );
    await tap("Projects");
    await tap("Light");
    await shot("phone-inbox");
    await tap("Needs you · Offline cache");
    await get("dialog[open] .choice").first().waitFor();
    await shot("phone-question");
    await get("dialog[open] input").first().check();
    // Replace the same-looking question before the answer goes out.
    state.inbox[0].questionId = "second";
    state.subjects.at(-1).title = "Revised checkout";
    publish();
    await get(".projects")
      .getByText("Revised checkout")
      .waitFor({ state: "attached" });
    await get("dialog[open] .primary").click();
    await get("dialog[open] .error")
      .getByText("Question changed. Open Inbox again.")
      .waitFor();
    assert.deepEqual(writes, []);
    await tap("Open conversation");
    await get("dialog").waitFor({ state: "detached" });
    await page.waitForFunction(
      () =>
        document.querySelector("header strong")?.textContent ===
        "Offline cache",
    );
    await tap("Show activity");
    assert.equal(await get(".live-card").count(), 0);
    await page.setViewportSize({ width: 1111, height: 720 });
    await shot("resized");
    assert.equal(await get("[aria-modal=true]").count(), 0);
    assert(!(await get(".work").evaluate((el) => el.inert)));
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 320, height: 640 });
    await tap("Projects");
    assert.equal(
      await get("#navigator").evaluate(
        (node) => getComputedStyle(node).transitionDuration,
      ),
      "0s",
    );
    await page.clock.install();
    await tap("Unread · Webhook schema");
    await tap("Projects");
    await shot("phone-narrow");
    await page.clock.fastForward(1500);
    assert.deepEqual(writes, []);
    await page.keyboard.press("Escape");
    await page.waitForFunction(
      () => !document.getElementById("workspace").classList.contains("covered"),
    );
    const sent = page.waitForResponse((r) => r.url().endsWith("/webhook/read"));
    await page.clock.fastForward(1500);
    await sent;
    assert.deepEqual(writes, ["/v1/inbox/webhook/read"]);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}
