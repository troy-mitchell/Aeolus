// Operate the project screens of the app's web export against a fixture
// daemon: the project drawer, a new project, the inbox, questions, the
// settings of a conversation, the search and the Actions menu. Only lost,
// late and refused responses are injected between the two.
// Usage from the checkout root, with the daemon's dependencies installed:
//   CHROME_BIN=/usr/bin/chromium node app/tests/projects.mjs EXPORT SCREENSHOTS
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { once } from "node:events";
import { chromium } from "playwright-core";
import { language, tr, translations } from "../../client/text.js";
import { freeAddress } from "../../tests/client-fixture.ts";
import { setup } from "../../tests/fixture.ts";
import { router } from "../../tests/router-fixture.ts";
import {
  enter,
  leave,
  openDrawer,
  reload,
} from "../../tests/browser-client.mjs";
import { serveExport } from "./serve.mjs";

const [dir, screenshots] = process.argv.slice(2);
assert(dir && screenshots, "usage: projects.mjs EXPORT SCREENSHOTS");
translations(JSON.parse(readFileSync("ui/zh-CN.json", "utf8")));

// An executor that works until its project directory has a file "release".
const worker = {
  command: process.execPath,
  args: [
    "-e",
    `const fs = require("node:fs"), dir = process.cwd();
process.stdin.resume();
(function poll() {
  if (!fs.existsSync(dir)) process.exit(2);
  if (fs.existsSync(dir + "/release")) {
    console.log("done");
    process.exit(0);
  }
  setTimeout(poll, 50);
})();`,
  ],
};

// The fixture model answers the console. Without a title from it, every
// project keeps the one it was given.
const fast = await router();
const models = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  if (!raw.includes("exchangeId=")) return res.writeHead(500).end();
  const { hostname, port } = new URL(fast.models.fast.baseUrl);
  request(
    { hostname, port, path: req.url, method: "POST", headers: req.headers },
    (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    },
  ).end(raw);
});
models.listen(0, "127.0.0.1");
await once(models, "listening");
const baseUrl = `http://127.0.0.1:${models.address().port}/v1`;

const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? "/usr/bin/chromium",
});
try {
  for (const [name, width, height, scheme, locale] of [
    ["phone", 390, 844, "light", "en"],
    ["phone-dark", 390, 844, "dark", "zh-CN"],
    ["desktop", 1360, 852, "light", "en"],
  ]) {
    language(locale);
    const listen = await freeAddress();
    const f = await setup({
      models: { fast: { model: "fast", baseUrl } },
      web: { enabled: true, listen },
      executors: { worker },
      architect: { adapter: "claude", enabled: ["claude", "codex"] },
    });
    writeFileSync(
      f.dir + "/config/delegation.yaml",
      "assignments:\n  code: {scope: Execute fixture, executor: worker}\n",
    );
    const served = await serveExport(dir, listen);
    try {
      await scenario({ f, served, name, width, height, scheme, locale });
    } finally {
      served.close();
      await f.close();
    }
    console.log("ok", name);
  }
} finally {
  await leave(browser);
  models.close();
  models.closeAllConnections();
  fast.close();
}

async function scenario(options) {
  const { f, served, name, width, height, scheme, locale } = options;
  const phone = width < 800;
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: scheme,
    deviceScaleFactor: phone ? 2 : 1,
    hasTouch: phone,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  // A window without the focus reads nothing by itself. conversation.mjs
  // covers those receipts. Here every request belongs to a press.
  await page.addInitScript(() => {
    document.hasFocus = () => false;
  });
  page.setDefaultTimeout(8000);
  const problems = [];
  // Chromium reports a policy violation as a console error, and also every
  // response that this scenario loses or refuses on purpose.
  page.on("console", (message) => {
    const text = message.text();
    if (
      ["error", "warning"].includes(message.type()) &&
      !/^Failed to load resource|^WebSocket connection to/.test(text)
    )
      problems.push(text);
  });
  page.on("pageerror", (error) => problems.push(String(error)));

  // Requests pass through unless a step replaces the next answer.
  const posts = [];
  let answer, snapshot;
  await page.route("**/v1/**", (route) => {
    const { pathname } = new URL(route.request().url());
    const path = pathname.slice("/v1/".length);
    // The fixture must not ask a provider for its quota.
    if (path === "quota") return route.fulfill({ json: {} });
    if (route.request().method() !== "POST")
      return path === "snapshot" && snapshot
        ? snapshot(route)
        : route.continue();
    posts.push({ path, ...route.request().postDataJSON() });
    const special = answer;
    answer = undefined;
    return special ? special(route) : route.continue();
  });
  const sent = () => posts.splice(0);
  // The daemon gets the command and the app never hears about it.
  const lost = async (route) => {
    const response = await route.fetch({ maxRetries: 2 });
    assert.equal(response.status(), 202);
    await route.abort();
  };
  const undelivered = (route) => route.abort();
  const refused = (error) => (route) =>
    route.fulfill({ status: 409, json: { error } });
  function late() {
    const gate = Promise.withResolvers();
    answer = async (route) => {
      await gate.promise;
      await route.continue();
    };
    return gate.resolve;
  }
  // Keep the app on its present snapshot while the daemon moves on.
  function hold() {
    const gate = Promise.withResolvers();
    snapshot = async (route) => {
      await gate.promise;
      await route.continue();
    };
    return () => {
      snapshot = undefined;
      gate.resolve();
    };
  }
  // Edit full snapshots only. Deltas address rows by position.
  const rewrite = (change) => async (route) => {
    const response = await route.fetch({
      url: `http://${served.listen}/v1/snapshot`,
      maxRetries: 2,
    });
    const body = await response.json();
    change(body.state);
    await route.fulfill({ response, json: body });
  };

  const item = (id) => page.getByTestId(id);
  const gone = (id) => item(id).waitFor({ state: "detached" });
  const shows = (key, inside = page) =>
    inside.getByText(tr(key), { exact: true }).last().waitFor();
  const back = () => page.keyboard.press("Escape");
  const focused = () =>
    page.evaluate(() => document.activeElement.dataset.testid);
  const box = (id) => item(id).boundingBox();
  /** The project is open in full, also if it floated first. */
  const heading = async (title) => {
    await enter(page, title);
    await page.waitForFunction(
      (title) =>
        document.querySelector('[data-testid="title"]').textContent === title,
      title,
    );
  };
  const drawer = async () => {
    if (phone) await openDrawer(page);
    await item("project-list").waitFor();
  };
  const row = (id) => item("subject-" + id);
  async function visit(id) {
    await drawer();
    await page
      .getByTestId(new RegExp(`^(subject|notice)-.*`))
      .first()
      .waitFor();
    await row(id).click();
    await enter(page);
    await item("conversation").waitFor();
  }
  async function capture(part) {
    const faults = await page.evaluate((phone) => {
      const faults = [];
      if (document.documentElement.scrollWidth > innerWidth)
        faults.push("the page is too wide");
      const targets =
        "[role=button],[role=radio],[role=checkbox],[role=switch]";
      for (const node of document.querySelectorAll(targets)) {
        const { width, height } = node.getBoundingClientRect();
        // A page does not show how far the target of a folded row reaches
        // beyond it.
        const row = node.closest("[data-testid=entries]");
        // The lines of a menu or a panel on a wide window are for a mouse.
        const line =
          !phone &&
          (node.closest("[data-testid=panel-left]") ||
            node.dataset.testid?.startsWith("action-"));
        if (!row && width && (width < 44 || height < (line ? 36 : 44)))
          faults.push(`${node.dataset.testid} is ${width} by ${height}`);
        if (!node.ariaLabel && !node.textContent)
          faults.push(`${node.dataset.testid} has no name`);
      }
      return faults;
    }, phone);
    assert.deepEqual(faults, [], part);
    await page.screenshot({
      path: `${screenshots}/projects-${name}-${part}.png`,
    });
  }

  // What another client does.
  async function create(title, text) {
    const cwd = f.dir + "/" + title.toLowerCase().replaceAll(" ", "-");
    mkdirSync(cwd, { recursive: true });
    const receipt = await f.api("projects/create", { cwd, title, text });
    return receipt.subjectId;
  }
  const settled = (id) =>
    f.until((s) =>
      s.runs.some((r) => r.subject === id && r.status === "completed"),
    );
  /** The question or the notice of a conversation, once there is one. */
  async function notice(id, kind) {
    const wanted = (i) => i.subject === id && (!kind || i.kind === kind);
    const state = await f.until((s) => s.inbox.some(wanted));
    return state.inbox.find(wanted);
  }

  await page.goto("http://" + served.listen);
  await page.evaluate((locale) => {
    localStorage.setItem("aeolus.language", locale);
  }, locale);
  await page.reload();
  const token = readFileSync(f.dir + "/state/web.token", "utf8").trim();
  await item("host").fill("127.0.0.1");
  await item("port").fill(served.listen.split(":")[1]);
  await item("token").fill(token);
  await item("connect").click();
  await item("status").waitFor();

  // An empty daemon says so in every group and in the search.
  await item("console-intro").waitFor();
  await capture("first-console");
  await item("intro-new").click();
  await item("project-cwd").waitFor();
  await back();
  await gone("project-cwd");
  await item("intro-search").click();
  await shows("No projects yet");
  await back();
  await gone("search");
  await drawer();
  for (const kind of ["needs", "unread"]) {
    const group = item("summary-" + kind);
    assert.match(await group.innerText(), /0$/);
    await group.click();
    await shows("All caught up", item("project-list"));
    await group.click();
  }
  await shows("No idle sessions", item("project-list"));
  await item("search-projects").click();
  await shows("No projects yet");
  await back();
  await gone("search");

  // A new project. What is missing is marked, and the first of it has the
  // focus. Nothing that was typed is lost before its receipt.
  await drawer();
  await item("new-project").click();
  assert.equal(await page.getByTestId(/^directory-/).count(), 0);
  await item("create").click();
  // Room for four lines before the first one is typed.
  assert((await box("project-text")).height > 100);
  const alerts = page.getByRole("alert");
  await shows("Enter a directory", alerts);
  await shows("Enter a message", alerts);
  assert.equal(await focused(), "project-cwd");
  assert.deepEqual(sent(), []);
  await item("project-cwd").fill(f.dir + "/missing");
  assert.deepEqual(await alerts.allInnerTexts(), [tr("Enter a message")]);
  await item("create").click();
  assert.equal(await focused(), "project-text");
  await item("project-title").fill("Reader");
  await item("project-text").fill("select");
  await item("level-high").click();
  await item("architect-claude").click();
  assert.equal(await item("level-high").getAttribute("aria-checked"), "true");
  await item("architect-codex").click();
  await item("architect-claude").click();
  assert.equal(await item("level-high").getAttribute("aria-checked"), "false");
  await item("level-high").click();
  const answered = late();
  await item("create").click();
  // The form keeps what is on its way, whatever is typed meanwhile.
  await item("create").and(page.locator("[aria-busy=true]")).waitFor();
  await item("project-title").focus();
  await page.keyboard.type("Other");
  assert.equal(await item("project-title").inputValue(), "Reader");
  answered();
  // The daemon's answer is at the field, in words and without a toast.
  await shows("This directory does not exist", alerts);
  assert.equal(await alerts.count(), 1);
  assert.equal(await page.getByText("ENOENT").count(), 0);
  await page.waitForFunction(
    () => document.activeElement?.dataset.testid === "project-cwd",
  );
  assert.equal(sent().length, 1);
  assert.equal((await f.api()).subjects.length, 0);
  await capture("project-refused");
  await back();
  await gone("create");
  await reload(page);
  await item("status").waitFor();
  await item("more").click();
  await item("action-new").click();
  for (const [field, value] of [
    ["cwd", f.dir + "/missing"],
    ["title", "Reader"],
    ["text", "select"],
  ])
    assert.equal(await item("project-" + field).inputValue(), value);
  assert.equal(await item("level-high").getAttribute("aria-checked"), "true");
  mkdirSync(f.dir + "/reader");
  await item("project-cwd").fill(" " + f.dir + "/reader ");
  answer = lost;
  await item("create").click();
  await shows("Response not confirmed");
  assert.equal(await item("project-text").inputValue(), "select");
  await item("create").click();
  await gone("create");
  await heading("Reader");
  const created = sent();
  assert.equal(created.length, 2);
  assert.deepEqual(created[0], created[1]);
  assert.partialDeepStrictEqual(created[0], {
    path: "projects/create",
    cwd: f.dir + "/reader",
    title: "Reader",
    text: "select",
    profile: "claude",
    level: "high",
  });
  const [{ id: reader }] = (await f.api()).subjects;
  assert.equal((await f.api()).subjects.length, 1);
  await item("more").click();
  await item("action-new").click();
  assert.equal(await item("project-cwd").inputValue(), "");
  // One press repeats a directory. Another one than those is no mistake.
  const known = item(`directory-${f.dir}/reader`);
  assert.equal(await known.innerText(), "reader");
  await item("project-cwd").fill("~/elsewhere");
  await known.waitFor({ state: "detached" });
  await shows("No project in this directory yet");
  await item("project-cwd").fill("READ");
  await known.click();
  assert.equal(await item("project-cwd").inputValue(), f.dir + "/reader");
  assert.equal(await known.getAttribute("aria-pressed"), "true");
  for (const adapter of ["codex", "claude"]) {
    const option = item("architect-" + adapter);
    assert.equal(
      (await option.innerText()).trim(),
      adapter === "claude" ? "Claude" : "Codex",
    );
    await option.click();
    assert.equal(await option.getAttribute("aria-checked"), "true");
    assert.equal(
      await item("architect-model").innerText(),
      tr("Default model"),
    );
  }
  // A late receipt opens the project although the form was closed.
  await item("project-title").fill("Second");
  await item("project-text").fill("check");
  const receive = late();
  await item("create").click();
  await back();
  await gone("create");
  receive();
  await heading("Second");
  sent();

  // A question with several answers opens from the drawer.
  const several = await notice(reader, "question");
  await drawer();
  await item("notice-" + several.id).waitFor();
  assert.match(
    await item("notice-" + several.id).getAttribute("aria-label"),
    new RegExp(`^${tr("Needs you")} · Reader · .*${f.dir}/reader$`),
  );
  await capture("drawer");
  await item("notice-" + several.id).click();
  await item("answer-send").click();
  await shows("Choose an option or enter an answer");
  const invalidAnswer = page.getByText(
    tr("Choose an option or enter an answer"),
    {
      exact: true,
    },
  );
  for (const choice of [2, 1, 0, 2]) await item("choice-" + choice).click();
  await invalidAnswer.waitFor({ state: "detached" });
  await capture("several");
  const deliver = late();
  // Both presses arrive before the first one is drawn.
  await item("answer-send").evaluate((node) => {
    node.click();
    node.click();
  });
  await item("answer-send").and(page.locator("[aria-disabled=true]")).waitFor();
  deliver();
  await gone("answer-send");
  const [several1, ...repeated] = sent();
  assert.deepEqual(repeated, []);
  assert.partialDeepStrictEqual(several1, {
    path: `inbox/${several.id}/answer`,
    questionId: several.questionId,
    choices: [0, 1],
  });
  await settled(reader);

  // An own answer replaces the option. Its text stays until it is confirmed.
  const cache = await create("Offline cache", "Review with choices");
  const single = await notice(cache, "question");
  await drawer();
  await item("group-inbox").click();
  await item("inbox").waitFor();
  await item("item-" + single.id).click();
  await item("answer").fill("Neither of them");
  await back();
  await gone("answer");
  await reload(page);
  await drawer();
  await item("notice-" + single.id).click();
  assert.equal(await item("answer").inputValue(), "Neither of them");
  await item("choice-1").click();
  await item("answer-send").click();
  await shows("Choose an option or enter an answer");
  assert.deepEqual(sent(), []);
  await item("choice-1").click();
  assert.equal(await item("choice-1").getAttribute("aria-checked"), "false");
  await invalidAnswer.waitFor({ state: "detached" });
  answer = undelivered;
  await item("answer-send").click();
  await shows("Response not confirmed");
  await capture("unconfirmed");
  assert.equal(await item("answer").inputValue(), "Neither of them");
  await item("answer-send").click();
  await gone("answer");
  const own = sent();
  assert.equal(own.length, 2);
  assert.deepEqual(own[0], own[1]);
  assert.equal(own[0].text, "Neither of them");

  // Somebody else answers the open question. Nothing is sent for it.
  const free = await create("Free question", "ask");
  const first = await notice(free, "question");
  await drawer();
  await item("group-inbox").click();
  await item("item-" + first.id).click();
  await item("answer").fill("Too late");
  await f.api(`inbox/${first.id}/answer`, {
    questionId: first.questionId,
    text: "Earlier",
  });
  await gone("item-" + first.id);
  await item("answer-send").click();
  await shows("Question changed. Open Inbox again.");
  assert.deepEqual(sent(), []);
  assert.equal(await item("answer").inputValue(), "Too late");
  await capture("changed");
  // A keyboard leaves little of the screen. The question stays in sight.
  await item("answer").focus();
  await page.setViewportSize({ width, height: 420 });
  await page.waitForFunction((text) => {
    const sheet = [...document.querySelectorAll("[role=dialog]")].at(-1);
    return [...sheet.querySelectorAll("*")].some((node) => {
      if (node.childElementCount || !text.startsWith(node.textContent))
        return false;
      const { x, y, height } = node.getBoundingClientRect();
      const at = document.elementFromPoint(x + 2, y + height / 2);
      return height > 0 && node.contains(at);
    });
  }, first.text);
  // The browser may scroll the page to a field while the window shrinks. The
  // moment is rare, so ask for it: there must be nowhere to go.
  const scrolled = await page.evaluate(() => {
    const pages = [document.documentElement, document.body];
    pages.push(document.querySelector("#root"));
    document.querySelector("[data-testid=answer]").scrollIntoView();
    const own = pages.map((node) => node.scrollTop);
    for (const node of pages) node.scrollTop = 1000;
    return [...own, ...pages.map((node) => node.scrollTop)];
  });
  assert.deepEqual(scrolled, [0, 0, 0, 0, 0, 0], "the page scrolls");
  const field = await item("answer").boundingBox();
  assert(field.y + field.height < 420, "the answer is in sight");
  await capture("keyboard");
  await page.setViewportSize({ width, height });
  await back();

  // Ask back, and leave the question for its conversation.
  const asked = await notice(await create("Ask back", "ask"), "question");
  await drawer();
  await item("notice-" + asked.id).click();
  await item("open-conversation").click();
  await heading("Ask back");
  await gone("answer");
  await drawer();
  await item("notice-" + asked.id).click();
  await item("answer").fill("What for?");
  await item("answer-clarify").click();
  await gone("answer");
  assert.partialDeepStrictEqual(sent()[0], {
    text: "What for?",
    mode: "clarify",
  });

  // A confirmation of the console, and the conversation it is about.
  const doomed = await create("Compiler review", "check");
  await settled(doomed);
  const confirmation = async () => {
    await f.api("mainstage/send", { text: "Delete Compiler review" });
    return notice("main", "confirmation");
  };
  const declined = await confirmation();
  await drawer();
  await item("notice-" + declined.id).click();
  await page.getByText("This cannot be undone.").last().waitFor();
  assert.equal(await item("answer").count(), 0);
  await capture("confirmation");
  // To refuse is apart from the answer that goes on.
  const [refuse, approve] = await Promise.all(
    ["decline", "approve"].map((key) => item("answer-" + key).boundingBox()),
  );
  assert(approve.x - refuse.x - refuse.width > 80);
  await item("answer-decline").click();
  await gone("answer-decline");
  assert.equal(sent()[0].decision, "decline");
  assert((await f.api()).subjects.some((s) => s.id === doomed));
  // Without its full text there is nothing to approve.
  const approved = await confirmation();
  snapshot = rewrite((state) => {
    state.entries = state.entries.filter((e) => e.id !== approved.id);
    state.mainstage = false;
  });
  await reload(page);
  await drawer();
  await item("notice-" + approved.id).click();
  await shows("Full confirmation unavailable.");
  assert.equal(await item("answer-approve").count(), 0);
  await back();
  await drawer();
  await item("new-project").click();
  await shows("Console disabled · Run aeolus setup console");
  assert.equal(await item("create").count(), 0);
  snapshot = undefined;
  await page.reload();

  // The settings close with their conversation.
  await item("status").waitFor();
  await drawer();
  await item("notice-" + (await notice(doomed)).id).click();
  await heading("Compiler review");
  await item("conversation").click();
  await item("delegation").waitFor();
  await f.api(`inbox/${approved.id}/answer`, {
    questionId: approved.questionId,
    decision: "approve",
  });
  await gone("delegation");
  await heading(tr("Console"));

  // The inbox page. What needs the user is above what is only new.
  const choose = await create("Second question", "Review with choices");
  const { id: waiting } = await notice(choose, "question");
  await drawer();
  await item("group-inbox").click();
  const sections = item("inbox").getByTestId(/^inbox-/);
  await item("item-" + waiting).waitFor();
  assert.deepEqual(
    await sections.evaluateAll((all) => all.map((n) => n.dataset.testid)),
    ["inbox-needs", "inbox-unread"],
  );
  assert.equal(
    await item("total-needs").innerText(),
    String(
      await item("inbox-needs")
        .getByTestId(/^item-/)
        .count(),
    ),
  );
  assert.equal(
    await item("total-unread").innerText(),
    String(
      await item("inbox-unread")
        .getByTestId(/^item-/)
        .count(),
    ),
  );
  await capture("inbox");
  // A question names its answer. The row itself opens it as well.
  await item("answer-" + waiting).click();
  await item("choice-0").waitFor();
  await back();
  await gone("answer-send");
  const rows = item("inbox-unread").getByTestId(/^item-/);
  const listed = () =>
    rows.evaluateAll((all) =>
      all.map((n) => n.dataset.testid.slice("item-".length)),
    );
  const [one, two, ...others] = await listed();
  assert(others.length >= 1, "enough unread replies");
  // With the keyboard, one after the other.
  await item("read-" + one).focus();
  await page.keyboard.press("Enter");
  await gone("item-" + one);
  assert.equal(
    await page.evaluate(() => document.activeElement.dataset.testid),
    "item-" + two,
  );
  // Read elsewhere, before this page knows it. The daemon refuses.
  const unhold = hold();
  await f.api(`inbox/${two}/read`, {});
  const refusal = page.waitForResponse((r) => r.url().endsWith("/read"));
  await item("read-" + two).click();
  const { error } = await (await refusal).json();
  assert.match(error, /inbox/);
  unhold();
  await gone("item-" + two);
  assert.equal(await page.getByText(error).count(), 0);
  assert.deepEqual(
    sent().map((p) => p.path),
    [one, two].map((id) => `inbox/${id}/read`),
  );

  // All of them, until one fails.
  for (const title of ["Third", "Fourth"])
    await settled(await create(title, "check"));
  await rows.nth(others.length + 1).waitFor();
  const all = await listed();
  answer = (route) => {
    answer = refused("Synthetic refusal");
    return route.continue();
  };
  await item("all-unread").click();
  await page.getByText("Synthetic refusal").waitFor();
  await gone("item-" + all[0]);
  assert.deepEqual(await listed(), all.slice(1));
  await item("all-unread").and(page.locator(":not([aria-busy=true])")).click();
  await gone("inbox-unread");
  assert.deepEqual(
    sent().map((p) => p.path),
    [all[0], ...all.slice(1, 2), ...all.slice(1)].map(
      (id) => `inbox/${id}/read`,
    ),
  );

  // Ignore and restore.
  const muted = await notice(await create("Ignored", "ask"), "question");
  await item("ignore-" + muted.id).click();
  await item("inbox-ignored")
    .getByTestId("item-" + muted.id)
    .waitFor();
  await item("restore-" + muted.id).click();
  await gone("inbox-ignored");
  assert.deepEqual(
    sent().map((p) => [p.path, p.questionId]),
    ["ignore", "restore"].map((action) => [
      `inbox/${muted.id}/${action}`,
      muted.questionId,
    ]),
  );
  await f.api(`subjects/${cache}/send`, { text: "check" });
  const result = await notice(cache, "unread");
  await item("item-" + result.id).click();
  await heading("Offline cache");

  // The settings of a conversation.
  await visit(reader);
  await item("conversation").click();
  const toggle = item("delegation");
  const note = (key) => page.getByRole("alert").getByText(tr(key)).waitFor();
  const delegates = (on, label) =>
    toggle
      .and(page.locator(`[aria-checked=${on}]`))
      .getByText(tr(label), { exact: true })
      .waitFor();
  await delegates(true, "On");
  await shows("Reasoning");
  await page.getByText("high", { exact: true }).waitFor();
  await capture("settings");
  await toggle.click();
  await delegates(false, "Off");
  await back();
  await drawer();
  await row(reader).getByTestId("off-mark").waitFor();
  await row(reader).click();
  await enter(page);
  await item("conversation").click();
  let release = hold();
  answer = lost;
  await toggle.click();
  await note("Not confirmed. Switch again to retry the same change.");
  await delegates(false, "Off");
  await toggle.click();
  await delegates(false, "Saving…");
  assert.equal(await toggle.getAttribute("aria-disabled"), "true");
  release();
  await delegates(true, "On");
  const changes = sent();
  assert.deepEqual(
    changes.map((p) => p.delegation),
    ["off", "inherit", "inherit"],
  );
  assert.equal(changes[1].requestId, changes[2].requestId);
  // Another client wins, then the daemon refuses in its own words.
  release = hold();
  await toggle.click();
  await delegates(true, "Saving…");
  // The switch says so before its request has arrived.
  await f.until(
    (s) => s.subjects.find((s) => s.id === reader).delegation === "off",
  );
  await f.api(`subjects/${reader}/configure`, { delegation: "inherit" });
  release();
  await note("Delegation changed again. Showing the latest value.");
  answer = refused("Delegation cannot change now");
  await toggle.click();
  await note("Delegation cannot change now");
  await delegates(true, "On");
  await capture("settings-refused");
  await back();
  await gone("delegation");
  sent();

  // A manual appearance is scoped to this conversation, across devices.
  await item("conversation").click();
  await item("appearance").click();
  await item("icon-auto").press("ArrowRight");
  assert.equal(
    await item("icon-mountain").getAttribute("aria-checked"),
    "true",
  );
  await page.keyboard.press("Tab");
  assert(
    await item("color-auto").evaluate(
      (node) => document.activeElement === node,
    ),
  );
  await page.keyboard.press("ArrowLeft");
  assert.equal(await item("color-amber").getAttribute("aria-checked"), "true");
  await back();
  await gone("appearance-save");
  await delegates(true, "On");
  assert.deepEqual(sent(), []);
  await item("appearance").click();
  assert.equal(await item("icon-auto").getAttribute("aria-checked"), "true");
  await item("icon-radio").click();
  await item("color-grape").click();
  // The drawing must paint above the tile, including in a browser.
  assert.equal(await item("icon-radio").locator("svg:has(rect)").count(), 1);
  assert(await item("icon-radio").locator("svg > rect + g path").count());
  await capture("appearance");
  await page.setViewportSize({ width, height: 420 });
  await item("color-grape").scrollIntoViewIfNeeded();
  await item("icon-auto").scrollIntoViewIfNeeded();
  const save = await item("appearance-save").boundingBox();
  assert(save.y > 0 && save.y + save.height <= 420, "save stays in reach");
  await page.setViewportSize({ width, height });
  answer = refused("Appearance refused");
  await item("appearance-save").click();
  await page.getByText("Appearance refused").waitFor();
  assert.equal(await item("icon-radio").getAttribute("aria-checked"), "true");
  assert.equal(await item("color-grape").getAttribute("aria-checked"), "true");
  assert.deepEqual(
    sent().map((p) => p.appearance),
    [{ icon: "radio", color: "grape" }],
  );
  await item("appearance-save").click();
  await gone("appearance-save");
  assert.deepEqual(
    sent().map((p) => p.appearance),
    [{ icon: "radio", color: "grape" }],
  );
  await back();
  await item("conversation").click();
  await item("appearance").click();
  assert.equal(await item("icon-radio").getAttribute("aria-checked"), "true");
  assert.equal(await item("color-grape").getAttribute("aria-checked"), "true");
  await item("icon-auto").click();
  await item("appearance-save").click();
  await gone("appearance-save");
  assert.deepEqual(
    sent().map((p) => p.appearance),
    [{ icon: null }],
  );
  await back();
  await gone("delegation");

  // Jobs that are still running finish first.
  const busy = await create("Queue backoff", "develop");
  await f.until((s) =>
    s.runs.some(
      (r) => r.subject === busy && r.parent && r.status === "running",
    ),
  );
  await f.api(`subjects/${busy}/configure`, { delegation: "off" });
  await drawer();
  await row(busy).getByTestId("finishing-mark").waitFor();
  const label = await row(busy).getAttribute("aria-label");
  for (const part of ["Delegation off", "Finishing executor jobs"])
    assert(label.includes(tr(part)), label);
  await row(reader).click();
  await heading("Reader");
  await drawer();
  assert.equal(await row(reader).getAttribute("aria-current"), "page");
  assert.equal(await row(busy).getAttribute("aria-current"), null);
  await capture("drawer-groups");

  // The search starts with the projects used last. It finds projects by
  // directory and messages by their text, and shows where.
  await item("search-projects").click();
  await shows("Recent projects");
  const found = page.getByTestId(/^result-/);
  assert.equal(
    await found.first().getAttribute("data-testid"),
    "result-subject-" + busy,
  );
  assert((await found.count()) <= 8);
  const dialog = page.getByRole("dialog").last();
  const place = await dialog.boundingBox();
  await capture("search-recent");
  const matches = (text) =>
    page.waitForFunction((text) => {
      const found = [...document.querySelectorAll("[data-testid^=result-]")];
      const marked = (node) =>
        [...node.querySelectorAll("span")].some(
          (n) => n.innerText.toLowerCase() === text,
        );
      return found.length && found.every(marked);
    }, text);
  await item("search").fill("queue-back");
  await matches("queue-back");
  assert.deepEqual(await dialog.boundingBox(), place);
  await item("result-subject-" + busy).waitFor();
  if (phone) {
    // An on-screen keyboard can take space from the layout while leaving
    // window.innerHeight alone. Keep a result reachable below the filters.
    assert(place.y >= 200, "search leaves part of the conversation in view");
    await page.evaluate(() => {
      document.getElementById("root").style.height = "420px";
    });
    await page.waitForFunction(() => {
      const row = document.querySelector("[data-testid^=result-]");
      const box = row?.getBoundingClientRect();
      return (
        box &&
        box.y > 0 &&
        box.bottom < 420 &&
        row.contains(document.elementFromPoint(box.x + 15, box.y + 15))
      );
    });
    await page.evaluate(() => {
      document.getElementById("root").style.removeProperty("height");
    });
    await page.waitForFunction((y) => {
      const dialog = [...document.querySelectorAll('[role="dialog"]')].at(-1);
      return dialog?.getBoundingClientRect().y === y;
    }, place.y);
  }
  await item("scope-messages").click();
  await gone("result-subject-" + busy);
  await item("scope-projects").click();
  await item("result-subject-" + busy).waitFor();
  await item("clear-search").click();
  await shows("Recent projects");
  assert.equal(await focused(), "search");
  await item("search").fill("no such text");
  await page.getByText("“no such text”").waitFor();
  await shows("Try part of a title, a directory or a message.");
  assert.equal(await found.count(), 0);
  assert.deepEqual(await dialog.boundingBox(), place);
  await capture("search-none");
  await item("search").fill("");
  await shows("Recent projects");
  await item("search").pressSequentially("neither OF");
  await matches("neither of");
  assert.deepEqual(await dialog.boundingBox(), place);
  await capture("search");
  // The arrow keys go through the results, letters go back into the field.
  const target = await found.last().getAttribute("data-testid");
  await page.keyboard.press("ArrowDown");
  assert.match(await focused(), /^result-/);
  await page.keyboard.press("ArrowUp");
  assert.equal(await focused(), "search");
  await page.keyboard.press("ArrowUp");
  assert.equal(await focused(), target);
  await page.keyboard.press("Backspace");
  await page.keyboard.type("f them");
  assert.equal(await item("search").inputValue(), "neither Of them");
  await matches("neither of them");
  await page.keyboard.press("Enter");
  await gone("search");
  await heading("Offline cache");

  // The menu is a sheet for the thumb, or opens below its button.
  await visit(reader);
  await item("more").click();
  const hint = f.dir + "/reader · Claude";
  await page.getByLabel(hint).getByText("reader · Claude").waitFor();
  assert.equal(await page.getByTitle(hint).count(), 1);
  const choices = page.getByTestId(/^action-/).filter({ visible: true });
  assert.deepEqual(
    await choices.evaluateAll((all) => all.map((n) => n.dataset.testid)),
    [
      "configure",
      "rotate",
      "history",
      "new",
      "search",
      "inbox",
      "settings",
      "archive",
      "delete",
    ].map((key) => "action-" + key),
  );
  await capture("actions");
  const menu = page.getByRole("dialog", { name: tr("Actions") });
  assert.equal(await item("close").count(), phone ? 1 : 0);
  if (phone) {
    const { x, y, width: across, height: down } = await menu.boundingBox();
    assert.deepEqual([x, across, y + down], [0, width, height]);
  } else {
    /** The width of the menu and how far it is from its button. */
    const spot = () =>
      page.evaluate(() => {
        const [button, menu] = [
          "[data-testid=more]",
          "[aria-modal=true][role=dialog]:not([data-testid])",
        ].map((s) => document.querySelector(s).getBoundingClientRect());
        return [
          menu.width,
          menu.right - button.right,
          menu.top - button.bottom,
        ].map(Math.round);
      });
    const below = [300, 0, 6];
    assert.deepEqual(await spot(), below);
    // It follows its button and stays in a low window.
    await page.setViewportSize({ width: 1000, height: 260 });
    // The panel makes room for its button, which moves the other one.
    await item("activity").waitFor();
    for (let i = 0; i < 20 && String(await spot()) !== String(below); i++)
      await page.waitForTimeout(50);
    assert.deepEqual(await spot(), below);
    const { y, height: down } = await menu.boundingBox();
    assert(y + down <= 260);
    await page.setViewportSize({ width, height });
  }
  // The keyboard moves inside. Closing gives the button its focus back.
  await item("action-settings").focus();
  await page.keyboard.press("ArrowUp");
  assert.equal(await focused(), "action-inbox");
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowDown");
  assert.equal(await focused(), phone ? "close" : "action-configure");
  await page.keyboard.press("Tab");
  assert.match(await focused(), /^action-/);
  await page.mouse.click(phone ? 200 : 500, 90);
  await gone("action-new");
  assert.equal(await focused(), "more");
  // The browser's way back closes it too, and what it opened after that.
  const address = await page.evaluate(() => location.hash);
  for (const opens of [undefined, "configure"]) {
    await item("more").click();
    await item("action-new").waitFor();
    if (opens) {
      await item("action-" + opens).click();
      await item("delegation").waitFor();
    }
    await page.goBack();
    await gone("action-new");
    await gone("delegation");
    assert.equal(await page.evaluate(() => location.hash), address);
  }

  // Every entry of the menu, and one that asks first.
  for (const [action, opens] of [
    ["configure", "delegation"],
    ["search", "search"],
    ["new", "create"],
  ]) {
    await item("more").click();
    await item("action-" + action).click();
    await item(opens).waitFor();
    await back();
    await gone("close");
  }
  await item("more").click();
  await item("action-history").click();
  await gone("action-history");
  await item("close").click();
  await gone("close");
  const rotated = page.waitForResponse((r) => r.url().endsWith("/rotate"));
  for (const confirmed of [false, true]) {
    await item("more").click();
    await item("action-rotate").click();
    await shows("Rotate this session at the next idle point?");
    const [no, yes] = [await box("dismiss"), await box("confirm")];
    assert(no.x + no.width < yes.x);
    // A thumb reaches both.
    if (phone) assert(Math.abs(no.width - yes.width) < 1 && no.width > 140);
    await item(confirmed ? "confirm" : "dismiss").click();
    await gone("dismiss");
    if (!confirmed) assert.deepEqual(sent(), []);
  }
  assert.equal((await rotated).status(), 202);
  assert.deepEqual(
    sent().map((p) => p.path),
    [`subjects/${reader}/rotate`],
  );
  for (const action of ["inbox", "settings"]) {
    await item("more").click();
    await item("action-" + action).click();
    await heading(tr(action === "inbox" ? "Inbox" : "Settings"));
    // No way to the page that is open.
    await gone("action-" + action);
    await item("more").click();
    await item("action-new").waitFor();
    assert.equal(await item("action-" + action).count(), 0);
    assert.equal(await item("action-history").count(), 1);
    await back();
    await gone("action-new");
  }
  await drawer();
  await item("main-link").click();
  await heading(tr("Console"));
  await drawer();
  await item("theme").click();
  await capture("other-theme");
  assert.equal(
    await page.evaluate(() => localStorage.getItem("aeolus.theme")),
    scheme === "dark" ? "light" : "dark",
  );
  await item("theme").click();
  // The usage opens above the place that is open.
  await item("usage-link").click();
  await item("usage").waitFor();
  await heading(tr("Console"));
  await back();
  await gone("usage");

  // Without a connection the switch waits, and a failed answer stays.
  if (name === "phone") {
    await visit(reader);
    await item("conversation").click();
    await delegates(true, "On");
    const restarted = f.restart();
    await note("Offline. Try again after reconnecting.");
    assert.equal(await toggle.getAttribute("aria-disabled"), "true");
    await capture("offline");
    await restarted;
    await toggle.and(page.locator(":not([aria-disabled=true])")).waitFor();
    assert.deepEqual(sent(), []);
    await back();
    await gone("delegation");
  }
  if (phone) await moving();
  assert.deepEqual(problems, []);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await context.close();

  /** A sheet that changes glides, and what replaces it is no flash. */
  async function moving() {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    // High enough that the form does not fill it.
    await page.setViewportSize({ width, height: 1100 });
    const record = (press, title) =>
      page.evaluate(
        async ([press, title]) => {
          const at = (id) => document.querySelector(`[data-testid="${id}"]`);
          const frames = [];
          const until = performance.now() + 700;
          at(press).click();
          do {
            await new Promise(requestAnimationFrame);
            const sheet = [
              ...document.querySelectorAll("[role=dialog][aria-modal=true]"),
            ].find((n) => n.ariaLabel === title);
            const foot = at("create") ?? at("confirm");
            // Two veils above each other let less light through.
            let light = 1;
            for (const { parentElement } of document.querySelectorAll(
              "[role=dialog][aria-modal=true]:not([data-testid])",
            )) {
              const veil = parentElement.previousElementSibling;
              if (veil) light *= 1 - 0.37 * getComputedStyle(veil).opacity;
            }
            frames.push({
              time: performance.now(),
              top: sheet
                ?.querySelector("[role=heading], h1, h2, h3")
                .getBoundingClientRect().top,
              foot: foot?.getBoundingClientRect().top,
              light,
            });
          } while (performance.now() < until);
          return frames;
        },
        [press, title],
      );
    await visit(reader);
    await item("more").click();
    await item("action-new").waitFor();
    await page.waitForTimeout(500);
    const replaced = await record("action-new", tr("New project"));
    const dark = Math.min(...replaced.map((f) => f.light));
    assert(dark > 0.6, "both veils at once let through " + dark);
    const marked = await record("create", tr("New project"));
    const tops = marked.map((f) => f.top);
    const whole = tops[0] - tops.at(-1);
    assert(whole > 15, "the sheet grew by " + whole);
    for (let i = 1; i < tops.length; i++) {
      const step = tops[i - 1] - tops[i];
      // Whatever a busy machine paints after a while is further on its way.
      // A frame can show what was set in the one before.
      const near = marked.slice(Math.max(0, i - 2), i + 1);
      const quick = near.every((f, j) => !j || f.time - near[j - 1].time < 35);
      const most = quick ? whole * 0.75 : whole + 1;
      assert(step >= -1 && step < most, `a step of ${step}`);
    }
    // The button that was pressed stays under the finger.
    assert(marked.every((f) => Math.abs(f.foot - marked[0].foot) < 1));
    await back();
    await gone("create");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height });
  }
}
