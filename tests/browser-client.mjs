// The browser client as the scenarios see it: its form and its first page.

/** Open the listener's page and sign in for this tab only. */
export async function connect(page, listen, token) {
  await page.goto("http://" + listen);
  await page.getByTestId("token").fill(token);
  await page.getByTestId("connect").click();
  await page.getByTestId("status").waitFor();
}

/**
 * Ask until the answer is yes. The limit is that of a step in Playwright. It
 * only decides how long a failure takes, so a slow machine gets all of it.
 */
export async function until(check, label) {
  const end = Date.now() + 30000;
  while (!(await check())) {
    if (Date.now() > end) throw Error("Timeout: " + label);
    await new Promise((done) => setTimeout(done, 50));
  }
}

/**
 * Close the browser, also after a failure. A rewritten request that is still
 * under way would otherwise end the process and hide why the scenario failed.
 */
export async function leave(browser) {
  for (const page of browser.contexts().flatMap((c) => c.pages()))
    await page.unrouteAll({ behavior: "ignoreErrors" });
  await browser.close();
}

/**
 * Load the page again once nothing covers it. What was closed last, such as a
 * sheet or the form to sign in, takes its step out of the browser's history
 * first. A reload that meets this way back is aborted.
 */
export async function reload(page) {
  await page.waitForFunction(() => !history.state?.cover);
  await page.reload();
}

/**
 * The phone dock opens Projects from the console and inside a project.
 * Only go back to find the button when neither it nor a swipe is available.
 */
export async function openDrawer(page) {
  const [panel, button, back] = ["panel-left", "projects", "back"].map((id) =>
    page.getByTestId(id),
  );
  await page.getByTestId("title").waitFor();
  const touch = await page.evaluate(() => navigator.maxTouchPoints > 0);
  for (
    let i = 0;
    !touch && i < 9 && !(await button.isVisible()) && (await back.isVisible());
    i++
  ) {
    await back.click();
    await page.waitForTimeout(50);
  }
  if (await button.isVisible()) await button.click();
  else if (await back.isVisible()) {
    // Something that goes away or scrolls under the finger ends the gesture.
    await page.getByTestId("leaving").waitFor({ state: "detached" });
    await panel.waitFor({ state: "hidden" });
    if (await page.getByTestId("entries").count()) await settled(page);
    await swipe(page, [10, 320], [250, 0]);
  }
  await panel.waitFor();
}

/**
 * Draw a finger across the page, for example from its left edge, which opens
 * the drawer anywhere.
 */
export async function swipe(page, [x, y], [dx, dy]) {
  const client = await page.context().newCDPSession(page);
  const touch = (type, part) =>
    client.send("Input.dispatchTouchEvent", {
      type,
      touchPoints:
        part === undefined ? [] : [{ x: x + dx * part, y: y + dy * part }],
    });
  await touch("touchStart", 0);
  for (let i = 1; i <= 12; i++) await touch("touchMove", i / 12);
  await touch("touchEnd");
  await client.detach();
}

/**
 * Go from a project that floats above the console into the full one. With a
 * `title` it waits until that project floats or has the page already.
 */
export async function enter(page, title) {
  const names = (title) =>
    ["float-title", "title"].some(
      (id) =>
        document.querySelector(`[data-testid="${id}"]`)?.textContent === title,
    );
  if (title !== undefined) await page.waitForFunction(names, title);
  const name = page.getByTestId("float-title");
  if (!(await name.count())) return;
  if (title !== undefined && (await name.textContent()) !== title) return;
  await page.getByTestId("expand").click();
  await page.getByTestId("float").waitFor({ state: "detached" });
}

/**
 * Press an entry of the left panel by its test ID, such as "main-link",
 * "subject-ID" or "notice-ID", and go into what it opens. The panel is a
 * drawer on a narrow page.
 */
export async function navigate(page, id) {
  await openDrawer(page);
  await page.getByTestId("panel-left").getByTestId(id).click();
  await enter(page);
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

/**
 * Turn the wheel over a list and wait until the list has moved and stands
 * still. The page learns of both with its frames, which a slow machine paints
 * far apart. At the end of its way a list does not move.
 */
export async function wheel(page, list, by) {
  const { x, y, width, height } = await list.boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  const from = await list.evaluate((n) => n.scrollTop);
  await page.mouse.wheel(0, by);
  const stands = await list.evaluate(
    async (n, [from, by]) => {
      const end = performance.now() + 15000;
      let last = n.scrollTop;
      let since = performance.now();
      for (let same = 0; performance.now() < end;) {
        await new Promise(requestAnimationFrame);
        if (n.scrollTop !== last) {
          last = n.scrollTop;
          since = performance.now();
          same = 0;
          continue;
        }
        const left = n.scrollHeight - n.clientHeight - last;
        const arrived = last !== from || (by < 0 ? last < 1 : left < 2);
        if (++same > 4 && arrived && performance.now() - since > 120)
          return true;
      }
      return false;
    },
    [from, by],
  );
  if (!stands) throw Error("Timeout: the wheel moves the list");
}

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
