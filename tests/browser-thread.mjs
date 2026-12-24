import assert from "node:assert/strict";
import {
  connect,
  enter,
  navigate,
  openDrawer,
  opened,
  overflowing,
  settled,
} from "./browser-client.mjs";

// Write, read and answer in a conversation with a mouse and a keyboard. The
// stream and the data API are controlled, including the exact moment at which
// a run or a question is replaced below the pointer.
const question = {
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
};

function example(now) {
  const subject = (id, title) => ({
    id,
    title,
    cwd: "/work/atlas-web",
    adapter: "claude",
    model: "Opus 5.6",
  });
  const reply = { role: "Architect", architect: "claude" };
  return {
    throughSeq: 1,
    language: "en",
    mainstage: true,
    features: { send: ["queue", "interrupt"], inbox: ["ignore"] },
    profiles: [{ adapter: "claude", levels: [] }],
    subjects: [
      subject("dark", "Dark mode tokens"),
      subject("keys", "Keyboard navigation"),
      subject("schema", "Webhook schema"),
      subject("offline", "Offline cache"),
      subject("log", "Release log"),
      subject("payment", "Checkout retries"),
    ],
    runs: [
      {
        id: "checkout",
        subject: "payment",
        architect: "claude",
        attempt: "a",
        status: "running",
        started: now - 222000,
        text: "Check duplicate submissions and retries.",
        activity: { current: { at: now, label: "Reviewing the follow-up" } },
      },
    ],
    inbox: [
      { ...question },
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
        ...reply,
        id: "review-note",
        subject: "dark",
        at: now - 900000,
        text: "All 18 color tokens pass the contrast check. The last fix was the placeholder text in the search field.",
      },
      {
        ...reply,
        id: "review-order",
        subject: "payment",
        run: "checkout",
        at: now - 200000,
        text: "I found a race in `submitOrder()`. Two clicks could fire before the checkout button was disabled.\n\nRetries now reuse the same order key. The API stays compatible, and all 18 existing tests pass.\n\nI’m checking double clicks and network timeouts in parallel.",
      },
      {
        ...reply,
        id: "offline-prompt",
        subject: "offline",
        text: "Should saved articles stay available after sign-out?",
      },
      {
        ...reply,
        id: "webhook",
        subject: "schema",
        run: "delivery",
        text: "Schema is compatible",
      },
      {
        id: "keys-request",
        subject: "keys",
        role: "You",
        at: now - 100000,
        text: "Check keyboard navigation at narrow widths.",
      },
      {
        ...reply,
        id: "keys-answer",
        subject: "keys",
        at: now - 90000,
        text: "Focus now returns to the selected project when you close the editor.",
      },
      // Far more than the page keeps in the document at once.
      ...Array.from({ length: 400 }, (_, i) => ({
        ...(i % 2 ? reply : { role: "You" }),
        id: "log-" + i,
        subject: "log",
        at: now - 500000 + i,
        text: "Record " + i + ". " + "It names the change. ".repeat(i % 7),
      })),
    ],
    timeline: [
      { exchange: 0, entries: [0] },
      { exchange: 1, entries: [1] },
      { target: 4, entries: [4, 5] },
    ],
  };
}

// The scenario in one window. Its parts share the page and its state.
async function open(browser, listen, options) {
  const { width } = options.viewport;
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [],
    posts = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const state = example(Date.now());
  const test = {
    page,
    state,
    posts,
    width,
    touch: !!options.hasTouch,
    name: (text) => width + " " + text,
    /** Answer the next commands with this instead of a receipt. */
    refuse: undefined,
    item: (id) => page.getByTestId(id),
    close() {
      assert.deepEqual(errors, []);
      return context.close();
    },
  };
  let stream;
  await page.routeWebSocket("**/events", (ws) => {
    stream = ws;
  });
  await page.route("**/v1/**", (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      const { requestId, ...body } = req.postDataJSON();
      const path = new URL(req.url()).pathname.slice("/v1/".length);
      posts.push({ path, body, requestId });
      if (test.refuse) return test.refuse(route);
    }
    return route.fulfill({
      json: req.url().includes("/v1/snapshot")
        ? { state, revision: String(state.throughSeq) }
        : {},
    });
  });
  /** Change the state and wait until the page has drawn it. */
  test.publish = async (change) => {
    change?.();
    const answer = page.waitForResponse((r) => r.url().includes("/snapshot"));
    stream.send(String(++state.throughSeq));
    await answer;
    await test.frames();
  };
  test.frames = () =>
    page.evaluate(async () => {
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
    });
  test.go = async (id) => {
    await navigate(page, id);
    await settled(page);
  };
  await connect(page, listen, "synthetic");
  await settled(page);
  return test;
}

/** Colors, sizes and lines of the console, where turns begin folded. */
async function appearance({ page, item, name, width }) {
  const texts = [
    "All 18 color tokens pass",
    "Retries now reuse the same order key.",
    "Check keyboard navigation",
    "Focus now returns",
  ];
  for (const text of texts) {
    const { contrast, size } = await item("entries")
      .getByText(text)
      .last()
      .evaluate((node) => {
        const channels = (color) => color.match(/[\d.]+/g).map(Number);
        function luminance(color) {
          const [r, g, b] = channels(color).map((n) => {
            const s = n / 255;
            return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        }
        let around = node;
        const fill = () => getComputedStyle(around).backgroundColor;
        while (channels(fill())[3] === 0) around = around.parentElement;
        const style = getComputedStyle(node);
        const [a, b] = [luminance(style.color), luminance(fill())];
        return {
          contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
          size: parseFloat(style.fontSize),
        };
      });
    assert(contrast >= 10, name(text + " contrast " + contrast));
    assert(size >= 15, name(text + " size " + size));
  }
  // The columns of a wide window.
  if (width > 1110) {
    const wide = async (part) => Math.round((await part.boundingBox()).width);
    const composer = item("message-composer");
    assert.deepEqual(
      [await wide(item("entry-review-order")), await wide(composer)],
      [
        756,
        Math.min(
          780,
          Math.round((await item("entries").boundingBox()).width * 0.92),
        ),
      ],
    );
  }
  const cut = await item("entries")
    .getByRole("heading")
    .evaluateAll((names) =>
      names
        .filter((n) => n.scrollWidth > n.clientWidth)
        .map((n) => n.innerText),
    );
  assert.deepEqual(cut, [], name("cut names"));
  // One turn is folded, so its two messages show no way to copy them.
  assert.equal(await item("fold-keys-request").count(), 1, name("fold"));
  for (const [id, copies] of [
    ["review-order", 1],
    ["keys-request", 0],
    ["keys-answer", 0],
  ])
    assert.equal(
      await item("entry-" + id)
        .getByRole("button", { name: "Copy", exact: true })
        .count(),
      copies,
      name("folded " + id),
    );
  const lines = await page
    .locator('[data-testid^="entry-"]')
    .evaluateAll(
      (rows) =>
        rows.filter((n) => parseFloat(getComputedStyle(n).borderTopWidth) > 0)
          .length,
    );
  assert.equal(lines, 2, name("lines between turns"));
}

/** A reader at the end stays there in another window size, any other not. */
async function resizing({ page, item, name, frames, width }) {
  const entries = item("entries");
  const gap = () =>
    entries.evaluate((n) => n.scrollHeight - n.clientHeight - n.scrollTop);
  // Free room below the last message, which is what the reader sees.
  const below = () =>
    entries.evaluate((n) => {
      const last = [...n.querySelectorAll('[data-testid^="entry-"]')].at(-1);
      const { bottom } = last.getBoundingClientRect();
      return n.getBoundingClientRect().bottom - bottom;
    });
  const { height } = page.viewportSize();
  const to = (width, height) =>
    page.setViewportSize({ width, height }).then(frames);
  await to(width, height - 280);
  assert(
    await entries.evaluate((n) => n.scrollHeight > n.clientHeight + 100),
    name("something to scroll"),
  );
  // Nothing remains to scroll to, once the height has settled.
  const arrive = () =>
    page.waitForFunction(() => {
      const n = document.querySelector('[data-testid="entries"]');
      return n.scrollHeight - n.clientHeight - n.scrollTop < 2;
    });
  await arrive();
  const room = await below();
  // The window, its text and the list change one after another.
  const atEnd = async (where) => {
    let now;
    for (let i = 0; i < 60; i++) {
      now = await below();
      if (Math.abs(now - room) < 2 && (await gap()) < 2) return;
      await frames();
    }
    assert.fail(name(`${where}: ${room} -> ${now}`));
  };
  await atEnd("first");
  await to(width - 30, height - 340);
  await atEnd("a smaller window");
  await entries.hover();
  await page.mouse.wheel(0, -5000);
  await item("latest").waitFor();
  // The wheel also stops the way back to the end, which takes 600 ms at most.
  await item("latest").click();
  await page.waitForFunction(
    () => document.querySelector('[data-testid="entries"]').scrollTop > 40,
  );
  await page.mouse.wheel(0, -5000);
  await page.evaluate(() => new Promise((done) => setTimeout(done, 800)));
  assert((await gap()) > 80, name("a wheel on the way to the end"));
  await to(width, height - 370);
  assert((await gap()) > 80, name("a reader above the end"));
  await item("latest").click();
  await item("latest").waitFor({ state: "detached" });
  await arrive();
  await to(width, height - 280);
  await atEnd("a larger window");
  await to(width, height);
}

/** What a run accepts decides how a message can go to it. */
async function sending(test) {
  const { page, state, posts, item, name, publish, go, frames } = test;
  const draft = item("draft");
  const button = (name) => page.getByRole("button", { name, exact: true });
  const text = () => draft.inputValue();
  const live = item("work-checkout");
  const answer = async (choice, act) => {
    await act();
    const dialog = page.getByRole("dialog");
    await dialog.getByText(/current and background work stops/).waitFor();
    await item(choice).click();
    await dialog.waitFor({ state: "detached" });
  };
  await draft.fill("keep this draft");
  await go("subject-payment");
  assert.equal(await text(), "");
  await draft.fill("one correction");

  // Enter is an ordinary message. The daemon refuses one after the client
  // has closed its input, so the draft stays and a note says why.
  const [run] = state.runs;
  await publish(() => (run.inputClosed = true));
  assert(await item("send").isDisabled(), name("send with a closed input"));
  // Closed input says nothing about the work, which goes on.
  if (test.width > 1110) {
    await live.getByText(/Input closed/).waitFor();
    await live.getByText("Reviewing the follow-up").waitFor();
  }
  await draft.press("Enter");
  await page.getByText(/no longer accepts input/).waitFor();
  assert.equal(await text(), "one correction");
  assert.deepEqual(posts, []);

  // Another attempt with the same buttons must not take the press that was
  // meant for the one before.
  await publish(() => (run.canStopAndSend = true));
  const stop = button("Stop and send");
  const stale = await stop.elementHandle();
  await publish(() => {
    run.attempt = "replacement";
    run.activity.current.label = "Following new attempt";
  });
  assert(!(await stale.evaluate((n) => n.isConnected)), name("stale button"));
  await stop.waitFor();
  await stale.evaluate((n) => n.click());
  await frames();
  assert.equal(await text(), "one correction");
  assert.deepEqual(posts, []);
  if (test.width > 1110)
    await live.getByText("Waiting for client exit").waitFor();

  // Without a proven stop, ending the turn takes an explicit confirmation.
  await publish(() =>
    Object.assign(run, { canStopAndSend: false, canEndAndSend: true }),
  );
  assert.equal(await stop.count(), 0);
  const end = button("End turn and send");
  assert.equal(
    await draft.getAttribute("placeholder"),
    "This client no longer accepts input · End turn and send · Queue",
  );
  assert.deepEqual(await overflowing(page), [], name("closed input"));
  await answer("dismiss", () => end.click());
  assert.equal(await text(), "one correction");
  assert.deepEqual(posts, []);
  // The focus is back where it was, or the shortcut would do nothing.
  await draft.focus();
  await answer("dismiss", () => page.keyboard.press("Control+x"));
  await page.keyboard.type("!");
  assert.equal(await text(), "one correction!");
  await page.keyboard.press("Backspace");
  await answer("confirm", () => page.keyboard.press("Control+x"));
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="draft"]').value,
  );
  const target = {
    mode: "endAndSend",
    expectedRun: run.id,
    expectedAttempt: run.attempt,
  };
  const path = "subjects/payment/send";
  const [first] = posts;
  assert.deepEqual(posts, [
    {
      path,
      body: { text: "one correction", ...target },
      requestId: first.requestId,
    },
  ]);
  await page.keyboard.type("next");
  assert.equal(await text(), "next", name("the field keeps the focus"));
  await draft.fill("");

  // A held message can go next as it is. Later ones keep their place.
  await publish(() => {
    for (const [i, text] of ["First held", "Second held"].entries()) {
      const id = "held" + i;
      state.inputs.push({ id, mode: "queue", status: "held" });
      state.entries.push({
        id,
        inputId: id,
        subject: "payment",
        run: run.id,
        role: "You",
        text,
      });
    }
  });
  await item("entries").getByText("Second held").waitFor();
  const release = button("End turn and send now");
  assert.equal(await release.count(), 1);
  assert.equal(await item("entry-held0").locator(release).count(), 1);
  await answer("dismiss", () => release.click());
  assert.equal(posts.length, 1);
  await answer("confirm", () => release.click());
  await page.waitForFunction(
    () => !sessionStorage.getItem("aeolus.retry.subjects/payment/send"),
  );
  assert.equal(posts.length, 2);
  assert.notEqual(posts[1].requestId, first.requestId);
  assert.deepEqual(posts[1], {
    path,
    body: target,
    requestId: posts[1].requestId,
  });
  await publish(() =>
    Object.assign(run, { canEndAndSend: false, endingForInput: true }),
  );
  assert.equal(await release.count(), 0);
  assert.equal(await end.count(), 0);
  assert.equal(await button("Queue").count(), 1);
  if (test.width > 1110)
    await live.getByText("Waiting for client exit").waitFor();

  // A correction that has started splits the work: one line for what it
  // interrupted, then the message and the same run with a fresh timer.
  const cards = item("entries").getByTestId("run-checkout");
  const interrupted = await cards.elementHandle();
  const started = Date.now() - 3000;
  await publish(() => {
    state.inputs.length = 0;
    state.entries.splice(-2);
    Object.assign(run, {
      inputClosed: false,
      endingForInput: false,
      interruptTimeline: {
        attempt: run.attempt,
        segments: [{ id: "follow", started, superseded: true }],
      },
    });
    state.inputs.push({ id: "follow", mode: "interrupt", status: "started" });
    const last = state.entries.push({
      id: "correction",
      subject: "payment",
      run: run.id,
      role: "You",
      text: "New scope",
      inputId: "follow",
    });
    state.timeline[1].previous = { run: 0, segment: 0 };
    state.timeline.push({ target: last - 1, entries: [last - 1], run: 0 });
  });
  assert(
    !(await interrupted.evaluate((n) => n.isConnected)),
    name("the interrupted card"),
  );
  const split = async (where) => {
    await cards.waitFor();
    assert.equal(await cards.count(), 1, name(where));
    assert.match(
      await item("entries").innerText(),
      /Superseded[^]*New scope[^]*Running/,
      name(where),
    );
    // Seconds and no minutes, so it counts from the correction.
    // The clock of the turn is the first one. A step has its own.
    const clock = async (part) =>
      assert.match(
        (await part.innerText())
          .split("\n")
          .find((text) => /^[\dhm ]*\d+s$/.test(text)) ?? "",
        /^\d+s$/,
        name(where),
      );
    await clock(cards);
    if (test.width > 1110) await clock(live);
  };
  await split("project");
  await go("main-link");
  await split("console");
  await publish(() => {
    state.timeline.pop();
    delete state.timeline[1].previous;
    state.entries.pop();
    state.inputs.pop();
    delete run.interruptTimeline;
  });
  assert.equal(await text(), "keep this draft");
  await draft.fill("");
  posts.length = 0;
}

/** The keys of a desktop, and none of them on a touch screen. */
async function keys(test) {
  const { page, state, posts, item, name, publish, go, frames } = test;
  const draft = item("draft");
  const text = () => draft.inputValue();
  /** The field is empty with the press, and the daemon has the message. */
  const cleared = async () => {
    assert.equal(await text(), "");
    await page.getByTestId(/^entry-pending:/).waitFor({ state: "detached" });
  };
  const bodies = () => posts.splice(0).map(({ body }) => body);
  const enter = test.touch ? "Control+Enter" : "Enter";
  await go("subject-payment");
  await draft.click();
  await page.keyboard.type("one");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("two");
  assert.equal(await text(), "one\ntwo");
  await frames();
  assert.deepEqual(bodies(), [], name("Shift+Enter"));
  await page.keyboard.press("Enter");
  if (test.touch) {
    assert.equal(await text(), "one\ntwo\n", name("Enter on a touch screen"));
    assert.deepEqual(bodies(), []);
    await page.keyboard.press(enter);
  }
  await cleared();
  assert.deepEqual(bodies(), [
    { text: test.touch ? "one\ntwo\n" : "one\ntwo" },
  ]);
  // Enter that accepts a word of an input method is no message.
  await page.keyboard.type("draft");
  await draft.evaluate((n) =>
    n.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  await frames();
  assert.deepEqual(bodies(), [], name("input method"));
  // Every other key with Ctrl is the browser's, and so is Ctrl by itself.
  for (const key of ["Control", "Control+ArrowLeft", "Control+b"])
    await page.keyboard.press(key);
  await frames();
  assert.deepEqual(bodies(), [], name("other keys with Ctrl"));
  await page.keyboard.press("End");

  // A client without interruption leaves the key and the draft alone.
  const [run] = state.runs;
  await page.keyboard.press("Control+x");
  await frames();
  assert.equal(await text(), "draft");
  assert.deepEqual(bodies(), [], name("no interruption"));
  // Ctrl+X cuts a selection. Without one it interrupts, and Ctrl+E queues. On
  // an empty draft the first asks before it stops the turn.
  await publish(() => (run.canInterrupt = true));
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+x");
  assert.equal(await text(), "");
  await page.keyboard.press("Control+x");
  await item("confirm").waitFor();
  await page.keyboard.press("Escape");
  await item("confirm").waitFor({ state: "detached" });
  await page.keyboard.press("Control+e");
  await frames();
  assert.deepEqual(bodies(), [], name("selection and empty draft"));
  const target = { expectedRun: run.id, expectedAttempt: run.attempt };
  for (const [key, mode] of [
    ["e", "queue"],
    ["x", "interrupt"],
  ]) {
    await page.keyboard.type("go " + key);
    await page.keyboard.press("Control+" + key);
    await cleared();
    assert.deepEqual(bodies(), [{ text: "go " + key, mode, ...target }]);
  }

  // Without an answer the message stays in sight, and sending it again repeats
  // the same request.
  test.refuse = (route) => route.abort();
  await page.keyboard.type("lost");
  await page.keyboard.press(enter);
  await item("action-again").waitFor();
  assert.equal(await text(), "");
  test.refuse = undefined;
  await item("action-again").click();
  await cleared();
  await page
    .getByText("Response not confirmed")
    .waitFor({ state: "detached", timeout: 1500 });
  const [first, second] = posts.splice(0);
  assert.deepEqual(first, second, name("the same request again"));
  await draft.click();

  // The mouse leaves the focus in the field.
  await page.keyboard.type("by mouse");
  await item("send").click();
  await cleared();
  assert.equal(posts.splice(0).length, 1);
  await page.waitForFunction(
    () => document.activeElement.dataset.testid === "draft",
  );

  // An idle project takes only the ordinary message.
  await publish(() => (run.status = "completed"));
  await page.keyboard.type("idle");
  await page.keyboard.press("Control+x");
  await page.keyboard.press("Control+e");
  await frames();
  assert.equal(await text(), "idle");
  assert.deepEqual(bodies(), [], name("idle"));
  await draft.fill("");
  await publish(() => (run.status = "running"));
}

/** What a resting mouse, a dragged one and the keyboard do in a thread. */
async function reading(test) {
  const { page, item, name, go, frames, width } = test;
  await go("main-link");
  // Every screen shows a short local time. The copy button appears on
  // hover with a fine pointer. Neither may change the row's height.
  const row = item("entry-review-order");
  const time = row.getByText(/\d:\d\d/);
  const copy = row.getByRole("button", { name: "Copy", exact: true });
  const opacity = () =>
    copy.evaluate((n) => {
      let opacity = 1;
      for (let el = n; el; el = el.parentElement)
        opacity *= Number(getComputedStyle(el).opacity);
      return opacity;
    });
  const before = await row.boundingBox();
  await item("draft").hover();
  await frames();
  assert.match(await time.innerText(), /^\d{2}:\d{2}$/);
  if (width > 800) assert.equal(await opacity(), 0);
  await row.getByText("I found a race").hover();
  await frames();
  assert.equal(await opacity(), 1);
  assert.equal(await time.count(), 1, name("time"));
  assert.deepEqual(await row.boundingBox(), before, name("hover"));

  // A press opens the project of the reply. The end of a selection is none.
  const excerpt = item("entries").getByText("Focus now returns");
  const fold = item("fold-keys-request");
  const expanded = () => fold.getAttribute("aria-expanded");
  assert.match(
    await excerpt.locator("xpath=ancestor::*[@title][1]").getAttribute("title"),
    /\d:\d\d.*\nClaude · Focus now returns to the selected project/s,
  );
  const box = await excerpt.boundingBox();
  await page.mouse.move(box.x + 4, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + 120, box.y + 8, { steps: 6 });
  await page.mouse.up();
  await frames();
  assert.match(await page.evaluate(() => String(getSelection())), /ocus no/);
  const float = item("float");
  assert.equal(await float.count(), 0, name("selected excerpt"));
  await excerpt.click();
  await float.getByText("Focus now returns").waitFor();
  await page.keyboard.press("Escape");
  await float.waitFor({ state: "detached" });
  assert.equal(await expanded(), "false");
  // The button stays, and with it the focus and the keyboard.
  for (const [key, state] of [
    ["Enter", "true"],
    ["Space", "false"],
    ["Space", "true"],
    ["Space", "false"],
  ]) {
    await fold.focus();
    await page.keyboard.press(key);
    await page.waitForFunction(
      ([id, state]) => {
        const node = document.activeElement;
        return (
          node.dataset.testid === id &&
          node.getAttribute("aria-expanded") === state
        );
      },
      ["fold-keys-request", state],
    );
    await frames();
  }
  // The name beside the arrow leads to the message in its project.
  await item("entry-keys-request").getByRole("link").click();
  await enter(page);
  await page
    .getByRole("heading", { name: "Keyboard navigation", exact: true })
    .first()
    .waitFor();
}

/** A selection and the browser's own search reach every row of the page. */
async function selecting(test) {
  const { page, item, name, go, frames } = test;
  await go("subject-log");
  const rows = page.locator('[data-testid^="entry-log-"]');
  assert.equal(await rows.count(), 36, name("rows of the first page"));
  await item("entry-log-399").waitFor();
  // Deep in the history only the rows near the reader exist. The selected
  // ones among them must stay, whatever the wheel does.
  await item("more").click();
  await item("action-search").click();
  await item("search").fill("Record 40.");
  await item("result-log-log-40").click();
  await item("search").waitFor({ state: "detached" });
  await settled(page);
  await item("entry-log-40").waitFor();
  assert((await rows.count()) < 100, name("rows far back"));
  await item("entry-log-40")
    .getByText("Record 40.")
    .evaluate((n) => getSelection().selectAllChildren(n));
  await item("entries").hover();
  const top = () => item("entries").evaluate((n) => n.scrollTop);
  const from = await top();
  for (let i = 0; i < 12; i++) {
    await page.mouse.wheel(0, 700);
    await frames();
  }
  assert((await top()) - from > 5000, name("scrolled"));
  assert.match(
    await page.evaluate(() => String(getSelection())),
    /^Record 40\./,
    name("selection after scrolling"),
  );
  await page.evaluate(() => getSelection().removeAllRanges());
}

/** Answer a question, unless it is another one by now. */
async function deciding(test) {
  const { page, state, posts, item, name, publish } = test;
  const dialog = page.getByRole("dialog", { name: "Offline cache" });
  const choice = (i) => item("choice-" + i);
  const checked = (i) => choice(i).getAttribute("aria-checked");
  await navigate(page, "notice-offline-prompt");
  await dialog.getByText("Should saved articles stay").waitFor();
  await opened(page);
  assert.deepEqual(await overflowing(page), [], name("question"));
  await choice(0).click();
  assert.equal(await checked(0), "true");
  await page.keyboard.press("ArrowDown");
  assert.deepEqual([await checked(0), await checked(1)], ["false", "true"]);
  // The answer that is chosen already stays chosen.
  await choice(0).focus();
  await page.keyboard.press("ArrowDown");
  assert.deepEqual([await checked(0), await checked(1)], ["false", "true"]);
  await page.keyboard.press("ArrowUp");
  assert.deepEqual([await checked(0), await checked(1)], ["true", "false"]);
  // Replace the same-looking question before the answer goes out.
  await publish(() => (state.inbox[0].questionId = "second"));
  await item("answer-send").click();
  await dialog
    .getByRole("alert")
    .getByText("Question changed. Open Inbox again.")
    .waitFor();
  assert.deepEqual(posts, []);
  await item("open-conversation").click();
  await item("answer-send").waitFor({ state: "detached" });
  await enter(page);
  await page
    .getByRole("heading", { name: "Offline cache", exact: true })
    .first()
    .waitFor();
  // The new question is answered from the conversation, without a mouse.
  // The inline action is also available before the phone dock opens.
  await item("action-answer").waitFor();
  await item("draft").focus();
  await item("compose-answer").focus();
  await page.keyboard.press("Enter");
  await choice(2).focus();
  await page.keyboard.press("Space");
  assert.equal(await checked(2), "true");
  await item("answer-send").focus();
  await page.keyboard.press("Enter");
  await dialog.waitFor({ state: "detached" });
  assert.equal(posts.length, 1);
  const [{ path, body }] = posts.splice(0);
  assert.equal(path, "inbox/offline-prompt/answer");
  assert.deepEqual(body, { questionId: "second", choices: [2] });
  // A sheet that is closed before it was drawn leaves nothing behind.
  await page.evaluate(async () => {
    const at = (id) => document.querySelector(`[data-testid="${id}"]`);
    at("more").click();
    while (!at("action-new")) await new Promise((done) => setTimeout(done));
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  await page.getByRole("dialog").waitFor({ state: "detached" });
}

/** A drawer in front of a reply that nobody has read yet. */
async function covered(test) {
  const { page, state, posts, item, publish } = test;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.clock.install();
  // It is unread only once the drawer is open. Until then time goes on.
  const notice = state.inbox.pop();
  await publish();
  await navigate(page, "subject-schema");
  await openDrawer(page);
  await item("settings-link").waitFor();
  await publish(() => state.inbox.push(notice));
  await item("notice-webhook").waitFor();
  assert.deepEqual(await overflowing(page), [], "320 drawer");
  // Each step runs only the timers that the one before has started.
  const pass = async () => {
    for (let i = 0; i < 3; i++) {
      await page.clock.fastForward(1500);
      await test.frames();
    }
  };
  await pass();
  assert.deepEqual(posts, []);
  await page.keyboard.press("Escape");
  await item("settings-link").waitFor({ state: "hidden" });
  await test.frames();
  await pass();
  assert.deepEqual(
    posts.map(({ path }) => path),
    ["inbox/webhook/read"],
  );
  posts.length = 0;
}

export async function threadScenarios(browser, listen, settle) {
  for (const width of [1360, 390]) {
    const test = await open(browser, listen, {
      viewport: { width, height: 844 },
      colorScheme: "light",
    });
    const { page } = test;
    for (const theme of ["dark", "light"]) {
      await page.emulateMedia({ colorScheme: theme });
      await settle(page);
      await appearance(test);
      assert.deepEqual(await overflowing(page), [], test.name(theme));
      if (process.env.AEOLUS_SCREENSHOTS)
        await page.screenshot({
          path: `${process.env.AEOLUS_SCREENSHOTS}/thread-${width}-${theme}.png`,
        });
    }
    await resizing(test);
    await sending(test);
    await keys(test);
    await reading(test);
    await selecting(test);
    await deciding(test);
    await test.close();
  }
  const phone = await open(browser, listen, {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  await keys(phone);
  await covered(phone);
  await phone.close();
}
