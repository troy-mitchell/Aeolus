// The browser client as the scenarios see it: its form and its first page.

/** Open the listener's page and sign in for this tab only. */
export async function connect(page, listen, token) {
  await page.goto("http://" + listen);
  await page.getByTestId("token").fill(token);
  await page.getByTestId("connect").click();
  await page.getByTestId("status").waitFor();
}

/**
 * Press an entry of the left panel by its test ID, such as "main-link",
 * "subject-ID" or "notice-ID". The panel is a drawer on a narrow page.
 */
export async function navigate(page, id) {
  const drawer = page.getByTestId("projects");
  if (await drawer.isVisible()) await drawer.click();
  await page.getByTestId("panel-left").getByTestId(id).click();
}

/** A conversation stays transparent until it is in place. */
export const settled = (page) =>
  page.waitForFunction(() => {
    const list = document.querySelector('[data-testid="entries"]');
    return list && getComputedStyle(list).opacity === "1";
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
      header: at("more")?.parentElement,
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
