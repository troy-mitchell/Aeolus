import assert from "node:assert/strict";
import { connect, enter, sheet, simulate } from "./browser-client.mjs";

// Drive snapshots, responses and deadlines independently. The page has no
// daemon, so no answer arrives before it is given.
export async function activityScenarios(browser, listen) {
  for (const width of [1360, 390]) {
    await reminders(browser, listen, width);
    await attempts(browser, listen, width);
  }
}

/** An architect at work with two helpers. */
function example(time) {
  const one = {
    slot: 1,
    status: "running",
    tokens: 12008,
    step: "command",
    summary: { text: "Inspecting the build", at: time - 50000 },
    progress: { text: "Testing a change", at: time - 25000 },
    action: "cargo test",
    title: "Check routing",
  };
  const two = {
    slot: 2,
    status: "running",
    step: "read",
    progress: { text: "Reading <linux/gpio.h> && <b>irq[0]</b>", at: time },
    summary: { text: "hidden", at: time + 600000 },
  };
  const run = {
    id: "parent",
    architect: "Planner",
    subject: "s",
    attempt: "a",
    status: "running",
    started: time - 80000,
    text: "Check the routing",
    takeover: "review",
    reviewing: true,
    activity: {
      completed: 0,
      failed: 0,
      latest: {
        seq: 1,
        kind: "progress",
        text: "**Checking** web/app.js, observe() and --json",
        at: time,
      },
      subagents: { items: [one, two] },
    },
  };
  return { one, two, run };
}

/** A signed-in page. `show` replaces the runs of its only conversation. */
async function open(browser, listen, width, runs, answer) {
  const page = await browser.newPage({
    viewport: { width, height: 852 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const entry = { subject: "s", run: "parent" };
  const state = {
    throughSeq: 1,
    language: "en",
    mainstage: true,
    features: { send: [], inbox: [] },
    profiles: [],
    subjects: [{ id: "s", title: "Project", cwd: "/work/project" }],
    runs,
    inbox: [],
    inputs: [],
    exchanges: [],
    entries: [{ ...entry, id: "ask", role: "You", text: "Check the routing" }],
    // The turn is folded in the console, down to its request and one line.
    timeline: [{ target: 0, entries: [0], run: 0 }],
  };
  const publish = await simulate(page, state, answer);
  await connect(page, listen, "synthetic");
  return {
    page,
    state,
    errors,
    item: (id) => page.getByTestId(id),
    // The line of the folded turn, and its card once it is open.
    card: page.getByTestId("entries").getByTestId("run-parent"),
    unfold: () => page.getByTestId("fold-ask").click(),
    show(...runs) {
      state.runs = runs;
      publish();
    },
    async history() {
      await page.getByTestId("more").click();
      await page.getByTestId("action-history").click();
      await page.getByTestId("action-history").waitFor({ state: "detached" });
    },
    async close() {
      assert.deepEqual(errors, []);
      await page.close();
    },
  };
}

/** Notices that accompany a running turn without changing what it does. */
async function reminders(browser, listen, width) {
  const { run } = example(Date.now());
  const closed = {
    ...run,
    inputClosed: true,
    canEndAndSend: true,
    quietReview: {
      id: "w",
      subject: "s",
      attempt: "a",
      text: "Check background work",
    },
  };
  const writes = [];
  const app = await open(browser, listen, width, [closed], (path, request) => {
    if (request.method() === "POST") writes.push(path);
    return {};
  });
  const { page, item, card } = app;
  const quiet = "Quiet · Check background work";
  await card.getByText("Reviewing", { exact: true }).waitFor();
  await app.unfold();
  await card.getByRole("button", { name: "Planner · Reviewing" }).waitFor();
  await card.getByText(quiet, { exact: true }).waitFor();

  // The reminder is no unread reply. It addresses its own message.
  if (width <= 800) await item("projects").click();
  await item("group-inbox").click();
  const reminder = item("inbox-quiet");
  await reminder.getByText("Quiet · 1", { exact: true }).waitFor();
  await reminder.getByText("Check background work", { exact: true }).waitFor();
  assert.equal(await page.getByTestId(/^inbox-/).count(), 1);
  await item("dismiss-w").click();
  await eventually(() => writes.length, "the reminder is dismissed");
  assert.deepEqual(writes, ["inbox/w/read"]);
  await item("item-w").click();
  await enter(page);
  await item("inbox").waitFor({ state: "detached" });
  assert.equal(await item("entry-ask").count(), 1);
  const full = item("entries").getByTestId("run-parent");
  await full.getByText(quiet, { exact: true }).waitFor();

  // One state of each rule. The unit tests hold every combination.
  const status = async (change, label) => {
    app.show({ ...closed, reviewing: false, ...change });
    await full.getByRole("button", { name: "Planner · " + label }).waitFor();
  };
  await status({}, "Running");
  await status(
    { activity: {}, canStopAndSend: true },
    "Waiting for client exit",
  );
  // A reminder has the place of the step, until the user dismisses it.
  await full.getByText(quiet, { exact: true }).waitFor();
  const plain = { quietReview: undefined, takeover: undefined };
  await status(
    { ...plain, activity: { backgroundCommands: 2 } },
    "Background work",
  );
  await full.getByText("Background commands 2", { exact: true }).waitFor();
  assert.equal(await full.getByText(/Subagents/).count(), 0);
  await status(
    { ...plain, activity: { backgroundCommands: 1, gap: true } },
    "Running",
  );
  assert.equal(await full.getByText(/Background commands/).count(), 0);
  // Older clients may send only a category or an unrecognized tool.
  const steps = ["read", "edit", "write", "search", "new_tool"];
  const items = steps.map((step, i) => ({
    slot: i + 1,
    status: "running",
    step,
  }));
  app.show({ ...run, activity: { subagents: { items } } });
  await full.getByText("Subagents 5 · Running 5", { exact: true }).waitFor();
  const captions = async (place) =>
    (await helpers(place).allInnerTexts()).map((text) =>
      text.split("\n").findLast((part) => !/tokens|^#/.test(part)),
    );
  const names = ["Reading", "Editing", "Writing", "Searching", "Running"];
  assert.deepEqual(await captions(full), names.slice(0, 4));
  // The details have those that find no room on the card.
  await full.getByRole("button", { name: "+1 more" }).click();
  await helpers(sheet(page)).nth(4).waitFor();
  assert.deepEqual(await captions(sheet(page)), names);
  await app.close();
}

/** Rows of subagents, on a card or in the details. */
const helpers = (place) => place.getByLabel(/(^|· )#\d+ · /);

async function eventually(check, label) {
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail("never: " + label);
}

/** The details of one attempt, in every order of its answers and changes. */
async function attempts(browser, listen, width) {
  const { one, two, run } = example(Date.now());
  const a = run.activity;
  const requests = [];
  const app = await open(
    browser,
    listen,
    width,
    [run],
    (path) =>
      new Promise((resolve) => requests.push({ path, answer: resolve })),
  );
  const { page, item, card, show } = app;
  const update = "Progress · Checking web/app.js, observe() and --json";
  const line = (place, text) => place.getByText(text, { exact: true });
  // Every part of the line that has a style of its own, which has to be bold.
  const marked = (text) =>
    text.evaluate((node) =>
      [...node.querySelectorAll("*")].map((part) =>
        Number(getComputedStyle(part).fontWeight) >= 600 && !part.closest("a")
          ? part.textContent
          : part.outerHTML,
      ),
    );
  const gone = (place, text) =>
    line(place, text).waitFor({ state: "detached" });
  const asked = (count) =>
    eventually(() => requests.length === count, count + " history requests");
  const reply = (data = {}) => ({
    run: "parent",
    attempt: "a",
    tail: [],
    ...data,
  });

  // A corrected turn does not repeat the update of the earlier command.
  await line(card, update).waitFor();
  const segments = [{ id: "fix", started: Date.now() + 1 }];
  show({ ...run, interruptTimeline: { attempt: "a", segments } });
  await gone(card, update);
  show(run);
  await line(card, update).waitFor();

  if (width > 800) {
    // A number alone names its unit to a mouse. The row around it says more.
    const tail = line(item("step-parent-1"), "12,008");
    await tail.hover();
    assert.equal(await tail.getAttribute("title"), "12,008 tokens");
    const step = await item("step-parent-1").getAttribute("title");
    assert.match(step, /Check routing.*Inspecting the build/);
  }

  await app.unfold();
  await line(card, update).waitFor();
  const head = () => card.getByRole("button", { name: /^Planner · / });
  // On the console it opens the project, and there the details.
  await head().click();
  await enter(page);
  const press = () => head().click();
  await press();
  const d = sheet(page);
  const child = (slot) => d.getByLabel(new RegExp("^#" + slot + " · "));
  await asked(1);
  assert.equal(requests[0].path, "runs/parent/activity");
  await line(d, "Planner · Reviewing").waitFor();
  await line(d, "Delegation off · Executor review").waitFor();
  // Names of files and functions stay plain text above the helpers.
  for (const place of [card, d])
    assert.deepEqual(await marked(line(place, update)), ["Checking"]);
  const top = async (found) => (await found.boundingBox()).y;
  assert((await top(line(d, update))) < (await top(child(1))));
  assert.match(await child(1).innerText(), /Inspecting the build/);
  assert.doesNotMatch(await child(1).innerText(), /cargo/);
  // Code is text and never markup. A caption from the future is not shown.
  assert.match(
    await child(2).innerText(),
    /Reading <linux\/gpio\.h> && <b>irq\[0\]<\/b>/,
  );
  assert.doesNotMatch(await d.innerText(), /hidden/);
  const focus = await page.evaluateHandle(() => document.activeElement);
  const focused = async () =>
    assert(
      await focus.evaluate(
        (n) => n === document.activeElement && n !== document.body,
      ),
      "the focus moved",
    );
  await focused();

  // Helpers of the previous session are apart from the current ones.
  const earlier = {
    slot: 1,
    status: "unknown",
    previousSession: true,
    title: "Check earlier changes",
  };
  const recovered = (items, truncated = false) => ({
    ...run,
    activity: { ...a, subagents: { items, truncated } },
  });
  const active = [2, 3].map((slot) => ({ ...one, slot, resumed: true }));
  const previous = "Previous session · 1 unfinished";
  show(recovered([earlier, ...active]));
  await line(card, "Subagents 2 · Running 2 · " + previous).waitFor();
  await line(d, previous).waitFor();
  await line(d, "#1 ○ Not resumed · Check earlier changes").waitFor();
  for (const place of [card, d]) {
    assert.equal(await helpers(place).count(), 2);
    assert.equal(await place.getByText(/tokens$/).count(), 2);
    assert.equal(await place.getByText(/Unconfirmed/).count(), 0);
  }
  const unsafe = { ...earlier, title: "hidden\u202e" };
  show(recovered([unsafe], true));
  await line(card, previous).waitFor();
  assert.equal(await card.getByText(/Subagents \d|Running \d/).count(), 0);
  await line(d, "#1 ○ Not resumed").waitFor();
  await line(d, "More subagents not shown").waitFor();
  assert.equal(await helpers(d).count(), 0);
  assert.doesNotMatch(await d.innerText(), /hidden/);
  // An older daemon does not know where an unknown helper belongs.
  show(recovered([{ slot: 1, status: "unknown" }, ...active]));
  await child(1).getByText("Unconfirmed", { exact: true }).waitFor();
  assert.equal(await d.getByText(/^Previous session/).count(), 0);
  show(recovered([earlier, ...active]));
  await line(d, previous).waitFor();
  show(recovered([{ ...one, resumed: true }, ...active]));
  await line(card, "Subagents 3 · Running 3").waitFor();
  await gone(d, previous);
  for (const place of [card, d]) {
    assert.equal(await helpers(place).count(), 3);
    assert.equal(await place.getByLabel(/(^|· )#1 · /).count(), 1);
  }
  await asked(1);
  await focused();

  // Counters and the takeover change in place without another request.
  const moved = {
    ...run,
    reviewing: false,
    takeover: "resumed",
    activity: {
      ...a,
      subagents: { items: [{ ...one, tokens: 24080 }, two] },
    },
  };
  show(moved);
  await child(1).getByText("24,080 tokens", { exact: true }).waitFor();
  await line(d, "Planner · Running").waitFor();
  await line(d, "Delegation off · Architect resumed").waitFor();
  await card.getByRole("button", { name: "Planner · Running" }).waitFor();
  await asked(1);

  // Captions expire on their own at the exact time. The clock stands still
  // in between, because the page draws without it.
  const time = (await page.evaluate(() => Date.now())) + 1000;
  await page.clock.pauseAt(time);
  const caption = (text, age) => ({ text, at: time - 120000 + age });
  const timed = {
    ...one,
    tokens: 24081,
    summary: caption("Inspecting the build", 10000),
    progress: caption("Testing a change", 15000),
  };
  show({ ...moved, activity: { ...a, subagents: { items: [timed, two] } } });
  await child(1).getByText("24,081 tokens", { exact: true }).waitFor();
  for (const [wait, before, after] of [
    [9999, "Inspecting the build", "Testing a change"],
    [4999, "Testing a change", "Check routing · cargo test"],
  ]) {
    await page.clock.runFor(wait);
    for (const place of [card, d]) await line(place, before).waitFor();
    await page.clock.runFor(1);
    for (const place of [card, d]) await line(place, after).waitFor();
  }
  await page.clock.resume();
  await asked(1);

  // Changes during a request are read once, after it.
  const changed = {
    ...moved,
    activity: {
      ...a,
      completed: 1,
      latest: {
        seq: 4,
        at: Date.now(),
        kind: "child",
        slot: 1,
        status: "completed",
      },
    },
  };
  show(changed);
  await line(d, "Subagent #1 · Completed").waitFor();
  const latest = {
    ...changed,
    activity: {
      ...changed.activity,
      latest: { seq: 5, at: Date.now(), kind: "continued" },
      current: { tool: "Read", label: "Reading" },
      subagents: { items: [{ ...one, status: "completed" }, two] },
    },
  };
  show(latest);
  await line(d, "Architect started another tool").waitFor();
  await line(child(1), "Completed · Check routing").waitFor();
  await focused();
  await asked(1);
  requests[0].answer(reply({ tail: [{ kind: "tool.ended", label: "stale" }] }));
  await asked(2);
  assert.doesNotMatch(await d.innerText(), /stale/);
  const at = Date.now();
  requests[1].answer(
    reply({
      tail: [
        { seq: 2, kind: "tool.started", tool: "Read", at },
        {
          seq: 3,
          kind: "tool.ended",
          tool: "Read",
          startedSeq: 2,
          outcome: "succeeded",
          at,
        },
      ],
      notes: [
        { seq: 7, kind: "internal", text: "hidden" },
        latest.activity.latest,
        changed.activity.latest,
        a.latest,
        { seq: 6, kind: "summary", text: "Reviewing **public** changes", at },
      ],
      notesTruncated: true,
    }),
  );
  await line(d, "Activity history truncated or incomplete").waitFor();
  const events = d.locator("[aria-label]", {
    hasText: /^\d\d:\d\d:\d\d/,
  });
  assert.deepEqual(
    (await events.allInnerTexts()).map((text) =>
      text.replace(/^\d\d:\d\d:\d\d\n/, "").replaceAll("\n", " · "),
    ),
    // The newest one is first.
    [
      "Reasoning summary · Reviewing public changes",
      "Architect started another tool",
      "Subagent #1 · Completed",
      "Read · Completed",
      update,
    ],
  );
  assert.doesNotMatch(await d.innerText(), /hidden|\*/);
  assert.deepEqual(
    await marked(line(d, "Reasoning summary · Reviewing public changes")),
    ["public"],
  );
  // Only the seconds fit. The mouse finds the date.
  const seconds = events.first().getByText(/^\d\d:\d\d:\d\d$/);
  assert.match(await seconds.getAttribute("title"), /\d/);
  // With an answer in place too, counters of a helper need no other one.
  const counted = {
    ...latest,
    activity: {
      ...latest.activity,
      subagents: {
        items: [{ ...one, status: "completed", tokens: 24090 }, two],
      },
    },
  };
  show(counted);
  await child(1).getByText("24,090 tokens", { exact: true }).waitFor();
  await asked(2);
  // A selection survives as long as its text does.
  const selected = await selection(
    line(d, "Reasoning summary · Reviewing public changes"),
  );
  show({ ...latest, activity: { ...latest.activity, completed: 2 } });
  await line(d, "Completed 2 · Failed 0").waitFor();
  await asked(3);
  assert.equal(await page.evaluate(() => String(getSelection())), selected);

  // A card opens the attempt it shows. Nothing of the replaced one stays.
  const lost = "Activity no longer matches this attempt";
  show({ ...latest, attempt: "replacement" });
  await line(d, lost).waitFor();
  assert.equal(await helpers(d).count(), 0);
  requests[2].answer(reply({ tail: [{ label: "old attempt" }] }));
  await page.keyboard.press("Escape");
  await line(page, lost).waitFor({ state: "detached" });
  // The card is still the same one and has the focus again.
  await eventually(
    () => head().evaluate((n) => n === document.activeElement),
    "the focus returns to the card",
  );
  await press();
  await asked(4);
  requests[3].answer(reply({ tail: [{ label: "old attempt" }] }));
  const missing = "Activity details unavailable";
  await line(d, missing).waitFor();
  assert.doesNotMatch(await d.innerText(), /old attempt/);
  await page.keyboard.press("Escape");
  await line(page, missing).waitFor({ state: "detached" });

  // Another run's answer, a failure and an answer that comes too late.
  show(run);
  await card.getByRole("button", { name: "Planner · Reviewing" }).waitFor();
  await press();
  await asked(5);
  requests[4].answer(reply({ run: "another", tail: [{ label: "private" }] }));
  await line(d, missing).waitFor();
  assert.doesNotMatch(await d.innerText(), /private/);
  show(latest);
  await asked(6);
  requests[5].answer();
  await line(d, "Architect started another tool").waitFor();
  await line(d, missing).waitFor();
  show(run);
  await asked(7);
  await page.keyboard.press("Escape");
  await item("attempt").waitFor({ state: "detached" });
  requests[6].answer(reply({ tail: [{ label: "late" }] }));
  await press();
  await asked(8);
  await line(d, "Planner · Reviewing").waitFor();
  assert.doesNotMatch(await d.innerText(), /late/);
  show();
  await line(d, lost).waitFor();
  requests[7].answer(reply({ tail: [{ label: "late" }] }));
  await page.keyboard.press("Escape");
  await line(page, lost).waitFor({ state: "detached" });
  assert.equal(requests.length, 8);

  // The history has one line for each run, which opens the same details.
  await app.history();
  await line(d, "No activity").waitFor();
  assert.doesNotMatch(await d.innerText(), /late/);
  show({ ...run, status: "failed", ended: Date.now(), result: "Exit code 1" });
  const past = d.getByTestId("run-parent");
  await line(past, "Exit code 1").waitFor();
  await past.getByRole("button", { name: "Planner · Failed" }).click();
  await asked(9);
  await item("attempt").waitFor();
  await item("reason").getByText("Exit code 1", { exact: true }).waitFor();
  await app.close();
}

const selection = (found) =>
  found.evaluate((node) => {
    getSelection().selectAllChildren(node);
    return String(getSelection());
  });
