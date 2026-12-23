// The browser client as the scenarios see it: its form and its first page.

/** Open the listener's page and sign in for this tab only. */
export async function connect(page, listen, token) {
  await page.goto("http://" + listen);
  await page.getByTestId("token").fill(token);
  await page.getByTestId("connect").click();
  await page.getByTestId("status").waitFor();
}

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
