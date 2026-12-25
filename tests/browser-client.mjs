// The browser client as the scenarios see it: its form and its first page.

/** Open the listener's page and sign in for this tab only. */
export async function connect(page, listen, token) {
  await page.goto("http://" + listen);
  await page.getByTestId("token").fill(token);
  await page.getByTestId("connect").click();
  await page.getByTestId("status").waitFor();
}

/**
 * Open the project drawer of a narrow page. The header of the inbox or the
 * settings has the way back in its place.
 */
export async function openDrawer(page) {
  const [drawer, back] = ["projects", "back"].map((id) => page.getByTestId(id));
  await page.getByTestId("title").waitFor();
  for (let i = 0; i < 9 && (await back.isVisible()); i++) {
    await back.click();
    await page.waitForTimeout(50);
  }
  if (await drawer.isVisible()) await drawer.click();
}

/**
 * Press an entry of the left panel by its test ID, such as "main-link",
 * "subject-ID" or "notice-ID". The panel is a drawer on a narrow page.
 */
export async function navigate(page, id) {
  await openDrawer(page);
  await page.getByTestId("panel-left").getByTestId(id).click();
  // The last place stays until the drawer is out of the way.
  await page.getByTestId("leaving").waitFor({ state: "detached" });
}

/**
 * A conversation stays transparent until it is in place. Letters that arrive
 * later change the layout. The list answers before the browser paints it, but
 * a script that asks in between would see a place that nobody sees.
 */
export const settled = (page) =>
  page.waitForFunction(() => {
    let node = document.querySelector('[data-testid="entries"]');
    if (!node || document.fonts.status !== "loaded") return false;
    for (; node; node = node.parentElement)
      if (getComputedStyle(node).opacity !== "1") return false;
    return true;
  });

/** A sheet stays transparent until its height is known, then it appears. */
export const opened = (page) =>
  page.waitForFunction(() => {
    const sheet = [...document.querySelectorAll("[role=dialog]")].at(-1);
    return sheet && getComputedStyle(sheet).opacity === "1";
  });

/** The parts of a page whose content is wider than they are. */
export const overflowing = (page) =>
  page.evaluate(() => {
    const at = (id) => document.querySelector(`[data-testid="${id}"]`);
    const parts = {
      page: document.documentElement,
      header: at("more")?.parentElement.parentElement,
      panel: at("panel-left"),
      activity: at("panel-right"),
      entries: at("entries"),
      composer: at("send")?.parentElement.parentElement,
    };
    for (const sheet of document.querySelectorAll("[role=dialog]"))
      parts[sheet.getAttribute("aria-label")] = sheet;
    return Object.entries(parts)
      .filter(([, n]) => n && n.scrollWidth > n.clientWidth + 1)
      .map(([name]) => name);
  });

/**
 * Play the daemon for a page. `state` is the snapshot and `publish` announces
 * that it changed. `answer(path, request)` returns the JSON of every other
 * request. A request without an answer is lost. Call this before connect().
 */
export async function simulate(page, state, answer) {
  let stream;
  await page.routeWebSocket("**/events", (ws) => {
    stream = ws;
  });
  await page.route("**/v1/**", async (route) => {
    const request = route.request();
    const path = request.url().split("/v1/")[1];
    const json = /^snapshot\b/.test(path)
      ? { state, revision: String(state.throughSeq) }
      : await answer(path, request);
    // The page may be gone by then.
    await (json ? route.fulfill({ json }) : route.abort()).catch(() => {});
  });
  return () => stream.send(String(++state.throughSeq));
}

/** The sheet in front, found by its close button. */
export const sheet = (page) =>
  page.getByTestId("close").last().locator("xpath=../..");
