import assert from "node:assert/strict";
import { connect } from "./browser-client.mjs";

// Sign in at the listener itself: its page, its policy, its cookie and its
// stream. app/tests/access.mjs covers slow, lost and refused answers, tabs
// that restore a session and everything that the form says.
const token = (page) => page.getByTestId("token");

/** One tab, signed in with the keyboard until it closes. */
export async function accessScenarios(browser, listen, secret) {
  const origin = "http://" + listen;
  const context = await browser.newContext({
    viewport: { width: 1360, height: 844 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const complaints = [],
    requests = [],
    sockets = [];
  page.on("pageerror", (e) => complaints.push(e.message));
  // Also what the policy of the listener forbids.
  page.on("console", (m) => complaints.push(m.text()));
  page.on("request", (r) => requests.push(r));
  page.on("websocket", (ws) => sockets.push(ws));
  try {
    const answer = await page.goto(origin);
    const policy = answer.headers()["content-security-policy"];
    assert.match(policy, /default-src 'self'/);
    assert(!/unsafe|\*/.test(policy), policy);
    await token(page).waitFor();
    await page.keyboard.press("Tab");
    assert.equal(
      await page.evaluate(() => document.activeElement.dataset.testid),
      "token",
    );
    await page.keyboard.type(secret);
    const streaming = page
      .waitForEvent("websocket")
      .then((ws) => ws.waitForEvent("framereceived"));
    await page.keyboard.press("Enter");
    // A second press while the first one is on its way asks nothing.
    await page.keyboard.press("Enter");
    await page.getByTestId("draft").waitFor();
    await streaming;
    await page.waitForTimeout(600);
    const reads = requests.filter((r) => /\/v1\/snapshot/.test(r.url()));
    assert.equal(
      reads.length,
      1,
      "the first matching heartbeat does not read the snapshot again",
    );
    assert.equal(sockets.length, 1);
    assert.equal(page.url(), origin + "/");
    for (const r of requests) {
      assert(r.url().startsWith(origin + "/"), r.url());
      assert(!r.url().includes(secret), r.url());
    }
    const stored = (area) =>
      page.evaluate((area) => ({ ...window[area] }), area);
    assert.deepEqual(await stored("sessionStorage"), {
      "aeolus.token": secret,
    });
    assert.deepEqual(await stored("localStorage"), {});
    assert.deepEqual(await context.cookies(), []);
    assert.deepEqual(complaints, []);
  } finally {
    await context.close();
  }
}

/** A remembered browser: its cookie, its tabs and both ways to end it. */
export async function rememberedScenarios(browser, listen, secret) {
  const origin = "http://" + listen;
  const contexts = [];
  const profile = async (options) => {
    const context = await browser.newContext(options);
    contexts.push(context);
    return context;
  };
  const open = async (context) => {
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(origin);
    return page;
  };
  const remember = async (page) => {
    await token(page).fill(secret);
    await page.getByTestId("remember-device").click();
    await page.getByTestId("connect").click();
    await page.getByTestId("draft").waitFor();
  };
  const settings = async (page) => {
    await page.getByTestId("settings-link").click();
    await page.getByTestId("connection-state").waitFor();
  };
  try {
    const first = await profile();
    await remember(await open(first));
    // The proof is split. Neither the page nor another path sees the cookie.
    const saved = await first.storageState();
    assert.equal(JSON.stringify(saved).includes(secret), false);
    const cookie = saved.cookies.find((c) => c.name.startsWith("aeolus_"));
    assert(
      cookie?.httpOnly && cookie.sameSite === "Strict" && cookie.path === "/v1",
    );
    const [page] = first.pages();
    assert.equal(await page.evaluate(() => document.cookie), "");
    const document = page.waitForRequest(origin + "/");
    await page.reload();
    assert.equal((await (await document).allHeaders()).cookie, undefined);
    await page.getByTestId("draft").waitFor();
    await first.close();

    // The browser starts again. Both of its tabs need no token.
    const second = await profile({ storageState: saved });
    const [next, peer] = [await open(second), await open(second)];
    for (const tab of [next, peer]) await tab.getByTestId("draft").waitFor();
    await settings(next);
    await next.getByTestId("manage-devices").click();
    await next.getByText(/^This browser · /).waitFor();
    await next.getByTestId("close").click();
    await next.getByTestId("close").waitFor({ state: "detached" });
    await next.getByTestId("sign-out").click();
    await next.getByTestId("confirm").click();
    for (const tab of [next, peer]) await token(tab).waitFor();
    // A copy of what the browser had is worth nothing now.
    const copy = await open(await profile({ storageState: saved }));
    await token(copy).waitFor();
    await copy.getByText(/^Device access expired or was revoked/).waitFor();

    // Another browser with the token itself ends the access of this one.
    await remember(next);
    await peer.reload();
    await peer.getByTestId("draft").waitFor();
    const master = await (await profile()).newPage();
    master.setDefaultTimeout(6000);
    await connect(master, listen, secret);
    await settings(master);
    const id = await next.evaluate(
      () => localStorage.getItem("aeolus.device").split(".")[1],
    );
    await master.getByTestId("manage-devices").click();
    const revoke = master.getByTestId("revoke-" + id);
    await revoke.click();
    await master.getByTestId("confirm").click();
    await revoke.waitFor({ state: "detached" });
    for (const tab of [next, peer]) await token(tab).waitFor();
    assert.equal(
      await master.getByTestId("connection-state").innerText(),
      "Connected",
    );
    await next.reload();
    await token(next).waitFor();
    assert.equal(
      await next.evaluate(() => localStorage.getItem("aeolus.device")),
      null,
    );
  } finally {
    for (const context of contexts) await context.close();
  }
}
