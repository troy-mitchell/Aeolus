// Delete conversations from the app's web export against a fixture daemon:
// the Actions menu, the conversation settings, the confirmation in every
// state and what two clients keep afterwards. Only lost responses, a cut
// connection and lists that need other native clients are injected.
// Usage from the checkout root, with the daemon's dependencies installed:
//   CHROME_BIN=/usr/bin/chromium node app/tests/deletion.mjs EXPORT SCREENSHOTS [VIEW...]
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { chromium } from "playwright-core";
import { language, tr, translations } from "../../client/text.js";
import { freeAddress } from "../../tests/client-fixture.ts";
import { setup } from "../../tests/fixture.ts";
import { opened, openDrawer } from "../../tests/browser-client.mjs";
import { serveExport } from "./serve.mjs";

const [dir, screenshots, ...wanted] = process.argv.slice(2);
assert(dir && screenshots, "usage: deletion.mjs EXPORT SCREENSHOTS [VIEW...]");
translations(JSON.parse(readFileSync("ui/zh-CN.json", "utf8")));
mkdirSync(screenshots, { recursive: true });

const views = [
  ["phone", 390, 844, "light", "en"],
  ["phone-dark", 390, 844, "dark", "zh-CN"],
  ["desktop", 1440, 900, "light", "zh-CN"],
  ["desktop-dark", 1440, 900, "dark", "en"],
].filter(([name]) => !wanted.length || wanted.includes(name));
assert(views.length, "no such view");

// Nobody is asked for a title, so every conversation keeps its own.
const models = createServer((req, res) => {
  req.resume();
  res.writeHead(500).end();
});
models.listen(0, "127.0.0.1");
await once(models, "listening");
const baseUrl = `http://127.0.0.1:${models.address().port}/v1`;
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? "/usr/bin/chromium",
});
try {
  for (const [name, width, height, scheme, locale] of views) {
    language(locale);
    const listen = await freeAddress();
    const f = await setup({
      models: { fast: { model: "fast", baseUrl } },
      web: { enabled: true, listen },
      architect: { adapter: "claude", enabled: ["claude", "codex"] },
    });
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
  await browser.close();
  models.close();
  models.closeAllConnections();
}

/** A device with its own storage, connected to the daemon. */
async function device({ f, served, width, height, scheme, locale }) {
  const phone = width < 800;
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: scheme,
    deviceScaleFactor: phone ? 2 : 1,
    hasTouch: phone,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  // Without the focus nothing is marked as read behind the scenario's back.
  await page.addInitScript(() => {
    document.hasFocus = () => false;
  });
  page.setDefaultTimeout(8000);
  const problems = [];
  page.on("console", (message) => {
    const text = message.text();
    if (
      ["error", "warning"].includes(message.type()) &&
      !/^Failed to load resource|^WebSocket connection to/.test(text)
    )
      problems.push(text);
  });
  page.on("pageerror", (error) => problems.push(String(error)));

  const posts = [];
  const sockets = new Set();
  let down = false;
  const d = {
    page,
    posts,
    /** Replaces the next answer to a POST. */
    answer: undefined,
    /** Changes every list of what would be deleted. */
    preview: undefined,
    /** Changes every snapshot. */
    snapshot: undefined,
    sent: () => posts.splice(0),
    /** Lose the daemon until the returned function is called. */
    cut() {
      down = true;
      for (const ws of sockets) ws.close();
      sockets.clear();
      return () => {
        down = false;
      };
    },
    item: (id) => page.getByTestId(id),
    gone: (id) => page.getByTestId(id).waitFor({ state: "detached" }),
    shows: (text) => page.getByText(text, { exact: true }).last().waitFor(),
    alerts: (key) =>
      page.getByTestId("delete-alert").getByText(tr(key), { exact: true }),
    heading: (title) =>
      page.waitForFunction(
        (title) =>
          document.querySelector("[data-testid=title]")?.textContent === title,
        title,
      ),
    async drawer() {
      if (phone) await openDrawer(page);
      await d.item("project-list").waitFor();
    },
    /** Unlike the drawer, the search has one row for each conversation. */
    async visit(id, title) {
      await d.drawer();
      await d.item("search-projects").click();
      await d.item("search").fill(title);
      await d.item("result-subject-" + id).click();
      await d.heading(title);
      await d.item("leaving").waitFor({ state: "detached" });
    },
    /** The confirmation, once its button answers or is known not to. */
    async confirmation(id, title) {
      if ((await d.item("title").textContent()) !== title)
        await d.visit(id, title);
      await d.item("more").click();
      await d.item("action-delete").click();
      await d.item("delete-gone").waitFor();
    },
    ready: () =>
      d.item("confirm").and(page.locator(":not([aria-disabled=true])")),
    /** What the page stored for this daemon. */
    stored: () => page.evaluate(() => Object.entries(sessionStorage)),
  };
  await page.routeWebSocket("**/events", (ws) => {
    if (down) return ws.close();
    ws.connectToServer();
    sockets.add(ws);
  });
  await page.route("**/v1/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const path = pathname.slice("/v1/".length);
    if (down) return route.abort();
    // The fixture must not ask a provider for its quota.
    if (path === "quota") return route.fulfill({ json: {} });
    if (route.request().method() === "POST") {
      posts.push({ path, ...route.request().postDataJSON() });
      const special = d.answer;
      d.answer = undefined;
      return special ? special(route) : route.continue();
    }
    const change = path.endsWith("/deletion")
      ? d.preview
      : path === "snapshot" && d.snapshot;
    if (!change) return route.continue();
    // Change full snapshots only. Others address their rows by position.
    const response = await route.fetch({
      url: `http://${served.listen}/v1/${path}`,
      maxRetries: 2,
    });
    const json = await response.json();
    change(json.state ?? json);
    await route.fulfill({ response, json });
  });
  await page.goto("http://" + served.listen);
  await page.evaluate((locale) => {
    localStorage.setItem("aeolus.language", locale);
  }, locale);
  await page.reload();
  await d.item("host").fill("127.0.0.1");
  await d.item("port").fill(served.listen.split(":")[1]);
  await d
    .item("token")
    .fill(readFileSync(f.dir + "/state/web.token", "utf8").trim());
  await d.item("connect").click();
  await d.item("status").waitFor();
  d.close = async () => {
    assert.deepEqual(problems, []);
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await context.close();
  };
  return d;
}

async function scenario(options) {
  const { f, name, width } = options;
  const phone = width < 800;
  async function create(title, text) {
    const cwd = f.dir + "/" + title.toLowerCase().replaceAll(" ", "-");
    mkdirSync(cwd, { recursive: true });
    return (await f.api("projects/create", { cwd, title, text })).subjectId;
  }
  const settled = (id) =>
    f.until((s) => {
      const runs = s.runs.filter((r) => r.subject === id);
      return runs.length && runs.every((r) => r.status === "completed");
    });
  const lost = (route) => route.abort();

  const reader = await create("Reader", "ask");
  const cache = await create("Offline cache", "check");
  const busy = await create("Import", "fixture-native-7");
  const { inbox } = await f.until((s) =>
    s.inbox.some((i) => i.subject === reader && i.questionId),
  );
  const question = inbox.find((i) => i.subject === reader);
  await settled(cache);

  // A second device has text for each of the three.
  const other = await device(options);
  await other.drawer();
  await other.item("notice-" + question.id).click();
  await other.item("answer").fill("Private answer");
  await other.page.keyboard.press("Escape");
  await other.gone("answer");
  for (const [id, title, text] of [
    [cache, "Offline cache", "Private draft"],
    [busy, "Import", "Kept draft"],
    [reader, "Reader", "Private note"],
  ]) {
    await other.visit(id, title);
    await other.item("draft").fill(text);
  }
  await other.visit(cache, "Offline cache");
  other.answer = lost;
  await other.item("send").click();
  await other.shows(tr("Response not confirmed"));
  await other.visit(reader, "Reader");
  /** The texts on the second device, whatever names them. */
  const texts = async () => {
    const all = JSON.stringify(await other.stored());
    return ["Private answer", "Private draft", "Private note", "Kept draft"]
      .filter((text) => all.includes(text))
      .join();
  };
  assert.equal(
    await texts(),
    "Private answer,Private draft,Private note,Kept draft",
  );

  const d = await device(options);
  const { page, item } = d;
  const box = (id) => item(id).boundingBox();
  const red = (id) =>
    item(id).evaluate((node) => {
      const [r, g, b] = getComputedStyle(node.querySelector("[dir]"))
        .color.match(/\d+/g)
        .map(Number);
      return r > g + 60 && r > b + 60;
    });
  async function capture(part) {
    if (await page.getByRole("dialog").count()) await opened(page);
    const faults = await page.evaluate(() => {
      const faults = [];
      for (const node of document.querySelectorAll(
        "[role=dialog] [role=button],[role=checkbox]",
      )) {
        const { width, height } = node.getBoundingClientRect();
        const line = node.dataset.testid?.startsWith("action-") ? 36 : 44;
        if (width && (width < 44 || height < line))
          faults.push(`${node.dataset.testid} is ${width} by ${height}`);
      }
      for (const node of document.querySelectorAll("[role=dialog]"))
        if (node.scrollWidth > node.clientWidth) faults.push("too wide");
      return faults;
    });
    assert.deepEqual(faults, [], part);
    await page.screenshot({
      path: `${screenshots}/delete-${name}-${part}.png`,
    });
  }

  // The console has no such entry. A conversation has it at the very end.
  await item("more").click();
  await item("action-new").waitFor();
  assert.equal(await item("action-delete").count(), 0);
  await page.keyboard.press("Escape");
  await d.gone("action-new");
  await d.visit(reader, "Reader");
  await item("more").click();
  await item("action-delete").waitFor();
  assert.equal(
    await page
      .getByTestId(/^action-/)
      .last()
      .getAttribute("data-testid"),
    "action-delete",
  );
  assert.deepEqual(
    [await red("action-delete"), await red("action-rotate")],
    [true, false],
  );
  await capture("menu");
  await page.keyboard.press("Escape");
  await d.gone("action-delete");

  // The settings have it below everything else. The way back returns there.
  await item("conversation").click();
  await item("delete").waitFor();
  assert((await box("delete")).y > (await box("delegation")).y);
  await capture("settings");
  await item("delete").click();
  await item("delete-gone").waitFor();
  // Neither Enter nor a second press can confirm a list nobody has read.
  assert.equal(
    await page.evaluate(() => document.activeElement.dataset.testid),
    "close",
  );
  const [no, yes] = [await box("dismiss"), await box("confirm")];
  assert(no.x + no.width < yes.x && (!phone || no.width > 140));
  await item("dismiss").click();
  await d.gone("confirm");
  await item("delegation").waitFor();
  await page.keyboard.press("Escape");
  await d.gone("delegation");
  assert.deepEqual(d.sent(), []);

  // What the fixture daemon cannot have, but another one can.
  d.preview = (list) => {
    const [claude] = list.sessions.clients;
    claude.adopted = list.sessions.adopted = 1;
    list.sessions.clients.push({
      client: "agy",
      created: 0,
      adopted: 0,
      unsupported: 2,
    });
    list.worktrees = [
      {
        path: "/home/dev/.local/state/aeolus/worktrees/reader-3f2a91",
        branch: "aeolus/reader-3f2a91",
      },
    ];
  };
  await d.confirmation(reader, "Reader");
  const lists = (id) =>
    item(id)
      .innerText()
      .then((text) => text.split("\n").filter(Boolean));
  const external = tr("Sessions opened outside Aeolus") + " · Claude 1";
  const gone = [
    tr("Will be deleted"),
    tr("Messages, runs and results"),
    tr("Waiting messages and questions") + " · 1",
    tr("Native sessions") + " · Claude 1",
  ];
  const kept = [
    tr("Will stay"),
    tr("Project directory and Git history"),
    tr("Sessions that their client cannot delete") + " · AGY 2",
    tr("Worktrees with local work"),
    "/home/dev/.local/state/aeolus/worktrees/reader-3f2a91 · aeolus/reader-3f2a91",
  ];
  assert.deepEqual(await lists("delete-gone"), gone);
  assert.deepEqual(await lists("delete-kept"), kept.toSpliced(2, 0, external));
  await d.shows(f.dir + "/reader");
  await d.ready().waitFor();
  await capture("list");
  const checked = (on) =>
    item("delete-adopted")
      .and(page.locator(`[aria-checked=${on}]`))
      .waitFor();
  await checked(false);
  await item("delete-adopted").click();
  await checked(true);
  assert.deepEqual(await lists("delete-gone"), [...gone, external]);
  assert.deepEqual(await lists("delete-kept"), kept);
  await capture("adopted");

  // Something happens in between. Nothing is deleted, and neither a double
  // click nor a held key confirms the new list.
  await f.api(`inbox/${question.id}/answer`, {
    questionId: question.questionId,
    text: "Terminal",
  });
  await settled(reader);
  await item("confirm").dblclick();
  await d
    .alerts("The conversation changed. Nothing was deleted. Review it again.")
    .waitFor();
  await item("delete-gone").waitFor();
  await item("confirm").focus();
  await page.keyboard.press("Enter");
  await checked(false);
  await capture("stale");
  let posts = d.sent();
  assert.equal(posts.length, 1);
  assert.deepEqual(
    [posts[0].path, posts[0].adopted],
    [`subjects/${reader}/delete`, true],
  );
  d.preview = undefined;

  // Offline there is nothing to press.
  const back = d.cut();
  await d.alerts("Offline. Nothing was deleted.").waitFor();
  assert.equal(await item("confirm").getAttribute("aria-disabled"), "true");
  await capture("offline");
  back();
  await d.ready().waitFor();
  assert.deepEqual(d.sent(), []);

  // A request that never arrived keeps its ID, also in a new process.
  d.answer = lost;
  await item("confirm").click();
  await d
    .alerts("Not confirmed. Delete again to repeat the same request.")
    .waitFor();
  await capture("unconfirmed");
  await item("dismiss").click();
  await d.gone("confirm");
  await page.waitForFunction(() => !history.state?.cover);
  await page.reload();
  await d.heading("Reader");
  await d.confirmation(reader, "Reader");
  await d.ready().waitFor();
  await item("confirm").click();
  await d.shows(tr("Deleted") + " · Reader");
  await d.gone("confirm");
  posts = d.sent();
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[0], posts[1]);
  assert.equal((await f.api()).deleted.at(-1).id, reader);

  // The open conversation is gone everywhere, with what was typed for it.
  for (const [client, title] of [
    [d, tr("Console")],
    [other, tr("Console")],
  ]) {
    await client.heading(title);
    assert.equal(await client.page.evaluate(() => location.hash), "");
    await client.drawer();
    await client.item("subject-" + busy).waitFor();
    const list = await client.item("project-list").innerText();
    assert(list.includes("Offline cache") && !list.includes("Reader"), list);
    assert(!JSON.stringify(await client.stored()).includes(reader));
  }
  await capture("deleted");
  assert.equal(await texts(), "Private draft,Kept draft");
  assert(!JSON.stringify(await other.stored()).includes(question.id));
  if (phone) await page.keyboard.press("Escape");
  await page.goBack().catch(() => {});
  await page.waitForTimeout(100);
  if (page.url().startsWith("http")) await d.heading(tr("Console"));

  // The second device is offline while the next one goes.
  const reconnect = other.cut();
  const { stamp } = await f.api(`subjects/${cache}/deletion`);
  await f.api(`subjects/${cache}/delete`, { stamp });
  assert.equal(await texts(), "Private draft,Kept draft");
  reconnect();
  // Whether it stands there as a conversation or as a notice.
  await other
    .item("project-list")
    .getByText("Offline cache")
    .waitFor({ state: "detached" });
  assert.equal(await texts(), "Kept draft");
  assert(!JSON.stringify(await other.stored()).includes(cache));
  await other.close();

  // Work in progress says how to go on. Another check finds it finished.
  await d.confirmation(busy, "Import");
  const active =
    "Work is in progress. Stop it before you delete this conversation.";
  await d.alerts(active).waitFor();
  await item("confirm").getByText(tr("Check again"), { exact: true }).waitFor();
  assert.equal(await item("delete-adopted").count(), 0);
  await capture("blocked");
  await item("confirm").click();
  await d.alerts(active).waitFor();
  writeFileSync(f.dir + "/fixture-native-7", "");
  await settled(busy);
  await item("confirm").click();
  await d.gone("delete-alert");
  await d.ready().getByText(tr("Delete conversation")).waitFor();
  assert.deepEqual(d.sent(), []);
  // The snapshot tells before the answer is lost.
  d.answer = async (route) => {
    const response = await route.fetch({ maxRetries: 2 });
    assert.equal(response.status(), 202);
    await d.heading(tr("Console"));
    await route.abort();
  };
  await item("confirm").click();
  await d.shows(tr("Deleted") + " · Import");
  await d.gone("confirm");
  await d.heading(tr("Console"));
  assert.equal(d.sent().length, 1);

  // An older daemon offers nothing.
  const old = await create("Notes", "check");
  await settled(old);
  d.snapshot = (state) => {
    state.features.subjects = ["configure"];
  };
  await page.waitForFunction(() => !history.state?.cover);
  await page.reload();
  await d.visit(old, "Notes");
  await item("more").click();
  await item("action-new").waitFor();
  assert.equal(await item("action-delete").count(), 0);
  await item("action-configure").click();
  await item("delegation").waitFor();
  assert.equal(await item("delete").count(), 0);
  await d.close();
}
