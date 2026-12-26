import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  connect,
  enter,
  navigate,
  openDrawer,
  settled,
  sheet,
  simulate,
} from "./browser-client.mjs";

const chinese = JSON.parse(readFileSync("ui/zh-CN.json", "utf8"));

/** A page of its own whose errors fail the scenario. */
async function open(browser, width, dark = false) {
  const page = await browser.newPage({
    viewport: { width, height: 852 },
    reducedMotion: "reduce",
    // Inside a project of a narrow page only a finger opens the list.
    hasTouch: width <= 800,
  });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  if (dark)
    await page.addInitScript(() => {
      localStorage.setItem("aeolus.language", "zh-CN");
      localStorage.setItem("aeolus.theme", "dark");
    });
  const item = (id) => page.getByTestId(id);
  return {
    page,
    item,
    errors,
    /** Open a place from the sidebar, which is a drawer on a phone. */
    async go(link) {
      await navigate(page, link);
    },
    /** Nothing reaches beyond the window or its sheet. */
    async check(name) {
      await page.evaluate(() => document.fonts.ready);
      const wide = await page.evaluate(() =>
        [
          document.documentElement,
          [...document.querySelectorAll("[data-testid=close]")].at(-1)
            ?.parentElement.parentElement,
          ...document.querySelectorAll(
            ["entries", "inbox", "usage", "settings"]
              .map((id) => `[data-testid=${id}]`)
              .join(),
          ),
        ].flatMap((node) => {
          if (!node) return [];
          const { left, right } = node.getBoundingClientRect();
          const fits =
            node.scrollWidth <= node.clientWidth + 1 &&
            left >= 0 &&
            right <= innerWidth + 1;
          return fits ? [] : [node.dataset.testid ?? node.tagName];
        }),
      );
      assert.deepEqual(wide, [], `${width} ${name} is too wide`);
      if (process.env.AEOLUS_SCREENSHOTS)
        await page.screenshot({
          path: process.env.AEOLUS_SCREENSHOTS + "/" + width + name + ".png",
        });
    },
  };
}

/** A state that no fixture client produces. */
const synthetic = (change) => ({
  throughSeq: 1,
  mainstage: true,
  features: { send: [], inbox: [] },
  profiles: [],
  subjects: [{ id: "project", title: "Test project", cwd: "/work/project" }],
  runs: [],
  inbox: [],
  inputs: [],
  exchanges: [],
  entries: [],
  timeline: [],
  ...change,
});

/** An interrupted job names its cause, its follow-up and what it used. */
async function recoveryCard(browser, listen, width, dark) {
  const { page, item, errors, check } = await open(browser, width, dark);
  const t = (key) => (dark ? chinese[key] : key);
  const run = {
    id: "sample",
    attempt: "attempt",
    parent: "parent",
    subject: "project",
    executor: "worker",
    status: "failed",
    text: "Check the remaining files",
    category: "checks",
    complexity: "routine",
    recoveryOf: "12345678-rest",
    executorTarget: { modelId: "sample-model", effort: "high" },
    interruption: {
      cause: "output_limit",
      recovery: { action: "take_over", change: "unchanged" },
    },
    activity: {
      timing: {
        modelMs: 3100,
        toolMs: 200,
        tokens: { context: 145, output: 90, reasoning: 70 },
        lastUsage: { output: 40, reasoning: 40 },
      },
    },
  };
  await simulate(page, synthetic({ runs: [run] }), () => ({
    run: run.id,
    attempt: run.attempt,
    tail: [],
  }));
  await connect(page, listen, "synthetic");
  await item("more").click();
  await item("action-history").click();
  // The history names the state. The details say how it came to that.
  await item("run-sample")
    .getByRole("button", { name: "worker · " + t("Interrupted") })
    .click();
  const d = sheet(page);
  await d.getByText("worker · " + t("Interrupted"), { exact: true }).waitFor();
  await d
    .getByText(t("Architect takeover") + " · " + t("No workspace change"))
    .waitFor();
  const facts = await d.innerText();
  assert.match(facts, /high/);
  assert.match(facts, /12345678/);
  assert(!facts.includes("12345678-rest"));
  const last = d.getByText(t("Last response reasoning"), { exact: true });
  assert.equal(
    (await last.locator("..").innerText()).split("\n").at(-1),
    "40 " + t("tokens"),
  );
  await check(dark ? "recovery-dark" : "recovery");
  await page.keyboard.press("Escape");
  await item("attempt").waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  await page.close();
}

/** What is missing on the host is named with its repair where it matters. */
async function unready(browser, listen, width) {
  const { page, item, errors, go } = await open(browser, width);
  const state = synthetic({
    features: { environment: ["checks", "requiresConsole"] },
    mainstage: false,
  });
  const fast = {
    id: "fast",
    level: "required",
    issue: "unconfigured",
    action: "aeolus setup console",
  };
  await simulate(page, state, (path) =>
    path === "environment" ? { ready: false, checks: [fast] } : {},
  );
  await connect(page, listen, "synthetic");
  await go("new-project");
  await sheet(page)
    .getByText(/aeolus setup console/)
    .waitFor();
  assert.equal(await sheet(page).locator("input, textarea").count(), 0);
  await page.keyboard.press("Escape");
  await item("close").waitFor({ state: "detached" });
  await go("settings-link");
  await item("tab-environment").click();
  await item("readiness").getByText("aeolus setup console").waitFor();
  assert.deepEqual(errors, []);
  await page.close();
}

/** Conversations of real workers, through the listener and its stream. */
export async function projects(browser, f, listen) {
  for (const width of [1360, 390]) {
    await recoveryCard(browser, listen, width, false);
    await recoveryCard(browser, listen, width, true);
    await unready(browser, listen, width);
    await workers(browser, f, listen, width);
    console.log(width, "passed");
  }
}

async function workers(browser, f, listen, width) {
  const { page, item, errors, go, check } = await open(browser, width);
  const phone = width <= 800;
  const text = (value, place = page) => place.getByText(value, { exact: true });
  const d = sheet(page);
  const closed = () => item("close").waitFor({ state: "detached" });
  const escape = async () => {
    await page.keyboard.press("Escape");
    await closed();
  };
  // The page pauses for up to ten seconds between two attempts.
  const online = () =>
    item("status")
      .filter({ hasNotText: /Offline|离线/ })
      .waitFor({ timeout: 15000 });
  const entries = item("entries");
  const draft = item("draft");
  /** The sidebar, also on a phone, where it is open for the check only. */
  const sidebar = async (look) => {
    if (phone) await openDrawer(page);
    await look(item("project-list"));
    if (phone) await page.keyboard.press("Escape");
  };
  const run = (id) => entries.getByTestId("run-" + id);
  const head = (card) => card.getByRole("button").first();
  /** The state at the top of the details. */
  const became = (word) =>
    item("attempt")
      .filter({ hasText: " · " + word })
      .waitFor();
  /** A job is a line in the card of its turn and opens its own details. */
  const job = (id) => entries.getByTestId("job-" + id);

  await connect(
    page,
    listen,
    readFileSync(f.dir + "/state/web.token", "utf8").trim(),
  );
  await go("new-project");
  await item("project-cwd").fill(f.cwd);
  await item("project-title").fill("Reader " + width);
  await item("project-text").fill("select");
  await item("create").click();
  await enter(page, "Reader " + width);
  // The client has to start first, which is no matter of the page.
  await f.until((s) => s.runs.at(-1)?.status === "waiting");
  await item("action-answer").waitFor();
  // Keep a draft bound to the question another client may resolve.
  await draft.fill("answer draft");
  await item("action-answer").click();
  await text("Library", d).click();
  await text("Terminal", d).click();
  await item("answer-send").click();
  await closed();
  await f.until((s) => s.runs.at(-1)?.status === "completed");
  await item("action-answer").waitFor({ state: "detached" });
  await item("send").click();
  await text(
    "Pending question changed. Clear the draft and try again.",
  ).waitFor();
  assert.equal(await draft.inputValue(), "answer draft");
  await draft.fill("");

  await draft.fill(
    '**Review**\n\n<img src="x" onerror="throw 1">\n\n|A|B|\n|---|---|\n|1|2|',
  );
  await item("send").click();
  await f.until((s) => {
    const run = s.runs.at(-1);
    return run?.text.startsWith("**Review**") && run.status === "completed";
  });
  for (const cell of ["A", "B", "1", "2"]) await text(cell, entries).waitFor();
  assert.equal(await page.locator("img").count(), 0);
  await check("chat");
  await draft.fill("local draft");
  await f.restart();
  await online();
  assert.equal(await draft.inputValue(), "local draft");
  const other = await f.api("projects/create", {
    cwd: f.cwd,
    title: "Peer " + width,
    text: "check",
  });
  await sidebar((list) => text("Peer " + width, list).waitFor());
  assert.equal(await draft.inputValue(), "local draft");
  await f.until((s) =>
    s.runs.some(
      (r) => r.subject === other.subjectId && r.status === "completed",
    ),
  );
  const snapshot = await f.api();
  const project = snapshot.subjects.find((s) => s.title === "Reader " + width);
  assert(project);

  // The same project rows appear in the console. A folded reply keeps
  // its original notice. Only reading the expanded reply consumes it.
  const entry = (e) => item("entry-" + e.id);
  const fold = (e) => entry(e).getByTestId(/^fold-/);
  const source = (e) => entry(e).getByRole("link");
  const peer = snapshot.entries.filter((e) => e.subject === other.subjectId);
  const reply = peer.at(-1);
  assert(snapshot.inbox.some((i) => i.id === reply.id));
  await go("main-link");
  await text("Unread", entry(reply)).waitFor();
  assert.equal(await entry(reply).getByText("Mark read").count(), 0);
  const toggle = fold(peer[0]);
  const folded = (yes) =>
    entry(peer[0])
      .locator(`[data-testid^=fold-][aria-expanded=${!yes}]`)
      .waitFor();
  await folded(true);
  await check("timeline");
  await toggle.click();
  await folded(false);
  await entry(reply).scrollIntoViewIfNeeded();
  await f.until((s) => !s.inbox.some((i) => i.id === reply.id));
  await source(peer[0]).click();
  await item("highlight").waitFor();
  await enter(page);
  await go("main-link");
  await folded(false);
  await toggle.click();
  await folded(true);
  const first = snapshot.entries.find((e) => e.subject === project.id);
  await source(first).click();
  await enter(page);
  assert.equal(await draft.inputValue(), "local draft");

  // Feed the browser through the real worker and snapshot stream so
  // live updates can't be replaced by an unrelated synthetic dialog.
  const gate = "fixture-native-" + width;
  const native = await f.api("subjects/" + project.id + "/send", {
    text: gate,
  });
  const card = run(native.runId);
  const team = "Subagents 4 · Running 2";
  await f.until(
    (s) =>
      s.runs.find((r) => r.id === native.runId)?.activity?.subagents?.items
        .length === 4,
  );
  await text(team, card).waitFor();
  await text("11,085 tokens", card).waitFor();
  const newer = await f.api("subjects/" + other.subjectId + "/send", {
    text: "later request",
  });
  const live = await f.until((s) =>
    s.runs.some((r) => r.id === newer.runId && r.status === "completed"),
  );
  const asked = (id) =>
    live.entries.find((e) => e.run === id && e.role === "You");
  const request = asked(native.runId);
  const later = asked(newer.runId);
  await go("main-link");
  // A folded turn that works has one line for its state.
  await text("Running", card).waitFor();
  assert.equal(await card.count(), 1);
  assert.equal(await text(team, card).count(), 0);
  await entry(later).waitFor();
  // Its result can arrive in a later snapshot, which moves the rows above.
  const answered = live.entries.findLast((e) => e.run === newer.runId);
  await text("ok later request", entry(answered)).waitFor();
  // The progress stays with its request, above the newer one.
  const order = await entries.evaluate((list) =>
    [
      ...list.querySelectorAll(
        "[data-testid^='entry-'], [data-testid^='run-']",
      ),
    ].map((node) => node.dataset.testid),
  );
  assert.equal(
    order[order.indexOf("run-" + native.runId) + 1],
    "entry-" + later.id,
  );
  // No card stands outside of a turn.
  assert.equal(await entries.getByTestId(/^cancel-/).count(), 0);
  await source(later).click();
  await enter(page);
  await page.getByText(/Other active sessions 1/).waitFor();
  await go("main-link");
  // The rows are drawn before the list has found its place.
  await fold(request).waitFor();
  await settled(page);
  const before = await fold(request).boundingBox();
  await fold(request).click();
  await text(team, card).waitFor();
  const after = await fold(request).boundingBox();
  assert(Math.abs(after.y - before.y) < 2, "the pressed row moved");
  await check("timeline-expanded");
  await source(request).click();
  await enter(page);
  await text(team, card).waitFor();
  assert.doesNotMatch(
    await card.innerText(),
    /untrusted|private|hidden|Delegating|Workers/,
  );
  await head(card).click();
  const rows = d.getByLabel(/^#\d+ · /);
  await rows.nth(3).waitFor();
  assert.equal(await rows.count(), 4);
  for (const [i, words] of [
    /Reading.*11,085 tokens/s,
    /Completed.*0 tokens/s,
    /Failed.*— tokens/s,
    /Comparing expected results.*— tokens/s,
  ].entries())
    assert.match(await rows.nth(i).innerText(), words);
  await text("Completed 0 · Failed 0", d).waitFor();
  await d.getByText(/Checking the work order/).waitFor();
  assert.equal(await text("Subagent call", d).count(), 4);
  assert(
    await rows.evaluateAll((nodes) =>
      nodes.every(
        (n) => n.scrollWidth <= n.clientWidth && n.offsetHeight <= 32,
      ),
    ),
  );
  await check("native");
  await page.emulateMedia({ colorScheme: "dark" });
  await check("native-dark");
  await page.emulateMedia({ colorScheme: "light" });
  writeFileSync(f.dir + "/" + gate, "");
  await text("21,007 tokens", d).waitFor();
  await text("Stopped · Check output order", rows.nth(3)).waitFor();
  await d.getByLabel(/ · Subagent #4 · Stopped$/).waitFor();
  await became("Completed");
  await text("Completed 4 · Failed 0", d).waitFor();
  const done = await f.until((s) =>
    s.runs.some((r) => r.id === native.runId && r.status === "completed"),
  );
  const parent = done.runs.find((r) => r.id === native.runId);
  assert.equal(parent.activity.subagents.items.length, 4);
  assert(!done.runs.some((r) => r.parent === native.runId));
  await escape();
  assert.equal(await draft.inputValue(), "local draft");

  // Exercise the dialog through the live snapshot stream. Child updates
  // can arrive in a different snapshot from the retry timestamp.
  const nativeQuota = async (dark) => {
    const t = (key) => (dark ? chinese[key] : key);
    const gate = "native-wait-" + width + (dark ? "-zh" : "-en");
    const { runId } = await f.api("subjects/" + project.id + "/send", {
      text: gate,
    });
    // The place read before stays, and only a card near it is drawn.
    if (await item("latest").isVisible()) await item("latest").click();
    const card = run(runId);
    const retry = (place) =>
      place.getByText(new RegExp("^" + t("Client retry at"))).first();
    await f.until((s) =>
      s.runs.some((r) => r.id === runId && r.nativeQuotaRetryAt > Date.now()),
    );
    await retry(card).waitFor();
    const words = await card.innerText();
    assert(words.includes(t("Waiting")));
    assert(!words.includes(t("Waiting for model")));
    await head(card).click();
    await became(t("Client quota wait"));
    await retry(d).waitFor();
    const first = rows.first();
    await text("200 " + t("tokens"), first).waitFor();
    assert((await first.getAttribute("aria-label")).includes(t("Resumed")));
    assert.match(await first.innerText(), /↻.*200/s);
    await check(dark ? "quota-retry-dark" : "quota-retry");
    writeFileSync(f.dir + "/" + gate, "");
    await became(t("Completed"));
    assert.equal(await retry(d).count(), 0);
    assert.equal(await retry(card).count(), 0);
    assert((await first.innerText()).includes(t("Completed")));
    await escape();
  };
  await nativeQuota(false);

  const code = (name, task, more) => ({
    name,
    category: "code",
    task,
    ...more,
  });
  const jobs = [
    code("writer", "Prepare synthetic interface", { resources: ["test-rig"] }),
    code("consumer", "Check synthetic interface", { after: ["writer"] }),
    code("probe", "Run synthetic verification", {
      verificationOnly: true,
      resources: ["TEST-RIG"],
    }),
  ];
  const assignment = await f.api("subjects/" + project.id + "/send", {
    text: "fixture-graph " + JSON.stringify({ jobs }),
  });
  const current = await f.until((s) =>
    s.runs.some((j) => j.parent === assignment.runId && j.status === "running"),
  );
  const [writer, consumer, probe] = current.runs.filter(
    (j) => j.parent === assignment.runId,
  );
  const batch = run(assignment.runId);
  const checkClaims = async () => {
    await text("Jobs 3 · Workers 1/3 · Queued 2", batch).waitFor();
    // The one at work stands first, and the others say what they wait for.
    assert.deepEqual(
      await batch
        .getByTestId(/^job-/)
        .evaluateAll((rows) => rows.map((row) => row.dataset.testid)),
      [writer, consumer, probe].map((j) => "job-" + j.id),
    );
    await job(probe.id)
      .getByText(/Waiting for shared resource$/)
      .waitFor();
    // Who holds the resource is a fact for the details.
    await job(probe.id).click();
    await d.getByText(/Verification only/).waitFor();
    await text("test-rig · writer · " + writer.id.slice(0, 8), d).waitFor();
    await escape();
  };
  await checkClaims();
  await batch.scrollIntoViewIfNeeded();
  await check("workers");
  await page.emulateMedia({ colorScheme: "dark" });
  await check("workers-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await head(batch).click();
  await text("3/3/1", d).waitFor();
  await d.getByText(/Workers 1\/3 · Peak 1 · Queued 2/).waitFor();
  await escape();
  const dependent = job(consumer.id);
  await dependent.getByText(/Waiting for prerequisites/).waitFor();
  assert.equal(await item("amend-" + consumer.id).count(), 0);
  await dependent.click();
  await item("amend-" + consumer.id).click();
  await item("job-text").fill("Cover <script> strictly as text");
  await item("job-send").click();
  // The details below the message stay open.
  await item("job-text").waitFor({ state: "detached" });
  await f.until(
    (s) => s.runs.find((j) => j.id === consumer.id)?.member?.revision === 1,
  );
  // The correction is a part of its request, as text.
  const corrected = () =>
    item("request")
      .getByText(/Cover <script>/)
      .waitFor();
  await corrected();
  await escape();
  await check("batch");

  const second = f.dir + "/peer-" + width;
  mkdirSync(second);
  const solo = await f.follow("develop", "claude", second);
  const held = await f.until((s) =>
    s.runs.some((r) => r.parent === solo.runId && r.slotWait === "account"),
  );
  assert(!held.runs.find((r) => r.parent === solo.runId).attempt);
  // The same directory can have several sessions, including one
  // currently visible only as a notification in the navigation list.
  const choose = async (path, title = "") => {
    if (phone) await openDrawer(page);
    await item("project-list")
      .locator(`[role=button][title*="${path}"]`)
      .filter({ hasText: title })
      .first()
      .click();
  };
  await choose(second);
  await page
    .getByText(/Waiting for account slot/)
    .first()
    .waitFor();
  await sidebar(async (list) =>
    assert.equal(
      await list
        .getByText("Running", { exact: true })
        .locator("..")
        .innerText(),
      "Running\n1",
    ),
  );
  await check("waiting");
  await head(run(solo.runId)).click();
  await d
    .getByText(/Serial ×1.*One outcome/)
    .first()
    .waitFor();

  const cancelling = page.waitForRequest(
    (req) =>
      req.method() === "POST" &&
      req.url().endsWith("/runs/" + solo.runId + "/cancel"),
  );
  await item("cancel-" + solo.runId).click();
  await page.getByText(/^Stop task “.+”\?$/).waitFor();
  await item("confirm").click();
  const stop = (await cancelling).postDataJSON();
  const displayed = held.runs.find((r) => r.id === solo.runId);
  assert.equal(stop.expectedStatus, displayed.status);
  assert.equal(stop.expectedAttempt, displayed.attempt);
  await f.until(
    (s) => s.runs.find((r) => r.id === solo.runId)?.status === "cancelled",
  );
  await became("Cancelled");
  await escape();
  await entries
    .getByText(/Waiting for account slot/)
    .first()
    .waitFor({ state: "detached" });
  await choose(f.cwd, project.title);
  await f.restart();
  await online();
  await checkClaims();
  await dependent.click();
  await corrected();
  await item("cancel-" + consumer.id).click();
  await text("Stop job “consumer”?").waitFor();
  await item("confirm").click();
  const cancelled = await f.until(
    (s) => s.runs.find((j) => j.id === consumer.id)?.status === "cancelled",
  );
  assert.equal(
    cancelled.runs.find((j) => j.id === writer.id).status,
    "running",
  );
  await became("Cancelled");
  await escape();
  assert.equal(await draft.inputValue(), "local draft");
  await f.api("runs/" + assignment.runId + "/cancel", {});
  await f.until(
    (s) =>
      s.runs.find((r) => r.id === assignment.runId)?.status === "cancelled",
  );

  await go("group-inbox");
  await item("inbox").waitFor();
  await check("inbox");
  await go("usage-link");
  await item("source-claude").click();
  await item("architect=claude:0").waitFor();
  await check("usage");
  await escape();
  await item("usage").waitFor({ state: "detached" });
  await go("settings-link");
  await item("theme-dark").waitFor();
  await check("settings");
  await item("tab-environment").click();
  const readiness = item("readiness");
  await text("Local requirements met", readiness).waitFor();
  await text("Fast model", readiness).waitFor();
  await text("Architect · claude", readiness).waitFor();
  assert(!(await readiness.innerText()).includes(f.dir));
  await check("environment");
  await item("tab-about").click();
  await item("source").waitFor();
  await item("license").click();
  // Its lines are joined to paragraphs.
  const words = (value) => value.split(/\s+/).join(" ");
  assert.equal(
    words(await item("license-text").innerText()),
    words(readFileSync("LICENSE", "utf8")),
  );
  await item("close").click();
  await closed();
  await item("tab-general").click();
  await item("theme-dark").click();
  await text("简体中文").click();
  await page.waitForSelector("html[lang=zh-CN][data-theme=dark]");
  await check("dark");
  await item("tab-environment").click();
  await text("本机条件已满足", readiness).waitFor();

  await choose(f.cwd, project.title);
  await item("more").click();
  await item("action-history").click();
  const past = d.getByTestId("run-" + native.runId);
  await past.waitFor();
  await past.getByRole("button", { name: / · 已完成$/ }).click();
  await became("已完成");
  assert.match(await d.innerText(), /子代理 4.*21,007 令牌/s);
  await page.keyboard.press("Escape");
  await item("attempt").waitFor({ state: "detached" });
  await escape();
  await nativeQuota(true);
  await go("main-link");
  await page.reload();
  await page.waitForSelector("html[lang=zh-CN][data-theme=dark]");
  await entries.getByRole("button", { name: "展开此轮" }).last().waitFor();
  await check("timeline-dark");
  await go("settings-link");
  await item("sign-out").click();
  await item("confirm").click();
  await item("token").waitFor();
  assert.deepEqual(errors, []);
  await page.close();
}
