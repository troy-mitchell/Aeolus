// A device of its own in front of a fixture daemon, for the scenarios that
// need two of them. It can lose the daemon, change an answer and tells what
// it sent. A warning or an error of the page fails the scenario on close.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { enter, opened, openDrawer } from "../../tests/browser-client.mjs";

/** A device with its own storage, connected to the daemon. */
export async function device(
  browser,
  { f, served, width, height, scheme, locale },
) {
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
    /**
     * The upper edges of several items, read in one call. A sheet that opens
     * is below its place for a moment, so two calls can see it at both.
     */
    tops: (...ids) =>
      page.evaluate(
        (ids) =>
          ids.map(
            (id) =>
              document
                .querySelector(`[data-testid="${id}"]`)
                .getBoundingClientRect().y,
          ),
        ids,
      ),
    gone: (id) => page.getByTestId(id).waitFor({ state: "detached" }),
    shows: (text) => page.getByText(text, { exact: true }).last().waitFor(),
    /** The conversation is open in full, also if it floated first. */
    async heading(title) {
      await enter(page, title);
      await page.waitForFunction(
        (title) =>
          document.querySelector("[data-testid=title]")?.textContent === title,
        title,
      );
    },
    async drawer() {
      const open = await d.item("hide-projects").isVisible();
      if (phone && !open) await openDrawer(page);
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

/** What is too small for a finger or too wide for its dialog. */
export async function faults(page) {
  if (await page.getByRole("dialog").count()) await opened(page);
  return page.evaluate(() => {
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
}
/** Whether the words of a control are red. */
export const red = (locator) =>
  locator.evaluate((node) => {
    const [r, g, b] = getComputedStyle(node.querySelector("[dir]"))
      .color.match(/\d+/g)
      .map(Number);
    return r > g + 60 && r > b + 60;
  });

/**
 * What the screens of a page call, for a moment that no press can meet.
 * @param {import("playwright-core").Page} page
 */
export const actions = (page) =>
  page.evaluateHandle(() => {
    const node = document.getElementById("root").firstElementChild;
    const key = Object.keys(node).find((k) => k.startsWith("__reactFiber"));
    for (let fiber = node[key]; fiber; fiber = fiber.return) {
      const { actions } = fiber.memoizedProps?.value ?? {};
      if (actions) return actions;
    }
  });
