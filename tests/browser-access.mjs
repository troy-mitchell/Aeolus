import assert from "node:assert/strict";

// Delay a real renderer dependency and the first snapshot independently.
// No token may enter a URL or the persistent browser storage.
export async function accessScenarios(browser, listen, token) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(6000);
  const dictionary = Promise.withResolvers(),
    body = Promise.withResolvers();
  let reads = 0,
    fail = false;
  const errors = [],
    sockets = [];
  page.on("pageerror", (e) => errors.push(e.name));
  // A failed request is reported on its own. Anything else is a complaint
  // about how the shared connection uses the browser.
  page.on("console", (m) => {
    if (!m.text().startsWith("Failed to load resource")) errors.push(m.text());
  });
  page.on("websocket", (ws) => sockets.push(ws));
  await page.route("**/zh-CN.json", async (route) => {
    await dictionary.promise;
    await route.continue();
  });
  await page.route("**/v1/snapshot*", async (route) => {
    reads++;
    await body.promise;
    if (fail === "stall") return;
    if (fail) return route.fulfill(fail);
    await route.continue();
  });
  await page.addInitScript(() => {
    window.showedLogin = false;
    new MutationObserver(() => {
      if (
        document.querySelector("#login:not([hidden])")?.getClientRects().length
      )
        window.showedLogin = true;
    }).observe(document, { attributes: true, subtree: true, childList: true });
  });
  const login = page.locator("#login");
  const button = login.locator("button");
  const chat = page.locator("#workspace .thread");
  const enter = async (value) => {
    await page.fill("#token", value);
    await button.click();
  };
  try {
    const ready = page.goto("http://" + listen, { waitUntil: "commit" });
    await ready;
    await enter(token);
    assert.equal(await button.isDisabled(), true);
    assert.equal(await button.innerText(), "Connecting…");
    await login.evaluate((form) => form.requestSubmit());
    body.resolve();
    await page.getByText("Loading conversations…", { exact: true }).waitFor();
    assert.equal(reads, 1);
    dictionary.resolve();
    await chat.waitFor();
    await page.waitForTimeout(600);
    assert.equal(
      reads,
      1,
      "the first matching heartbeat does not reread the snapshot",
    );
    assert.equal(
      await page.evaluate(() => !!sessionStorage.getItem("aeolus.token")),
      true,
    );
    assert.equal(
      await page.evaluate(
        (value) => JSON.stringify(localStorage).includes(value),
        token,
      ),
      false,
    );
    assert.equal(page.url(), "http://" + listen + "/");
    const show = (visible) =>
      page.evaluate((hidden) => {
        Object.defineProperty(document, "hidden", {
          value: hidden,
          configurable: true,
        });
        document.dispatchEvent(new Event("visibilitychange"));
      }, !visible);
    await show(false);
    await page.waitForTimeout(300);
    assert.equal(reads, 1);
    await show(true);
    await page.waitForTimeout(300);
    assert.equal(reads, 2, "returning to a tab reads the snapshot once");
    assert.deepEqual(
      sockets.map((ws) => ws.isClosed()),
      [false],
      "a hidden tab keeps its stream",
    );
    fail = { status: 503 };
    await page.reload();
    await page.getByRole("button", { name: "Retry", exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.showedLogin), false);
    assert.equal(
      await page.evaluate(() => !!sessionStorage.getItem("aeolus.token")),
      true,
    );
    for (const reply of [
      { status: 302, headers: { location: "/v1/snapshot" } },
      { body: "<!doctype html>" },
      { json: { ok: true } },
    ]) {
      fail = reply;
      reads = 0;
      await page.getByRole("button", { name: "Retry", exact: true }).click();
      await page
        .getByText("Connection failed. Check the daemon and your network.")
        .waitFor();
      assert.equal(reads, 1, JSON.stringify(reply));
    }
    fail = false;
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await chat.waitFor();
    await page.reload();
    await chat.waitFor();
    assert.equal(await page.evaluate(() => window.showedLogin), false);
    await page.evaluate(() =>
      sessionStorage.setItem("aeolus.token", "invalid"),
    );
    await page.reload();
    await login.waitFor();
    await page.getByText("Invalid access token", { exact: true }).waitFor();
    assert.equal(
      await page.evaluate(() => sessionStorage.getItem("aeolus.token")),
      null,
    );
    await enter("bad token");
    await page.locator("#login button:enabled").waitFor();
    assert.equal(await page.inputValue("#token"), "");
    assert.ok(await page.locator("#access [role=alert]").isVisible());
    await enter(token);
    await chat.waitFor();
    fail = "stall";
    await page.clock.install();
    await page.reload();
    await page.getByText("Connecting…", { exact: true }).waitFor();
    // The clock also runs by itself. Leave a slow machine two seconds.
    await page.clock.fastForward(14000);
    assert.equal(await page.locator("#access-retry").isHidden(), true);
    await page.clock.fastForward(2000);
    await page.getByText("Connection timed out. Try again.").waitFor();
    assert.deepEqual(errors, []);
  } finally {
    dictionary.resolve();
    body.resolve();
    await page.close();
  }
}

export async function rememberedScenarios(browser, listen, token) {
  const origin = "http://" + listen;
  let context = await browser.newContext();
  const master = await browser.newPage({
    viewport: { width: 1360, height: 844 },
  });
  const open = async (ctx) => {
    const p = await ctx.newPage();
    p.setDefaultTimeout(6000);
    await p.goto(origin);
    return p;
  };
  const connect = async (p, remember) => {
    await p.fill("#token", token);
    assert.equal(await p.isChecked("#remember"), false);
    if (remember) await p.check("#remember");
    const frame = p
      .waitForEvent("websocket")
      .then((ws) => ws.waitForEvent("framereceived", { timeout: 5000 }));
    await p.getByRole("button", { name: "Connect", exact: true }).click();
    await frame;
    await p.locator(".thread").waitFor();
  };
  const settings = (p) =>
    p.getByRole("button", { name: "Settings", exact: true }).click();
  try {
    const first = await open(context);
    await connect(first, true);
    assert.equal(
      await first.evaluate(() => sessionStorage.getItem("aeolus.token")),
      null,
    );
    assert.equal(
      await first.evaluate(() => document.cookie.includes("aeolus_")),
      false,
    );
    const saved = await context.storageState();
    assert.equal(JSON.stringify(saved).includes(token), false);
    const cookie = saved.cookies.find((c) => c.name.startsWith("aeolus_"));
    assert(
      cookie?.httpOnly && cookie.sameSite === "Strict" && cookie.path === "/v1",
    );
    assert(
      saved.origins[0].localStorage.some((e) => e.name === "aeolus.device"),
    );
    await context.close();
    context = await browser.newContext({ storageState: saved });
    const next = await open(context),
      peer = await open(context);
    await next.locator(".thread").waitFor();
    await peer.locator(".thread").waitFor();
    await settings(next);
    await next
      .locator(".devices")
      .getByText("This browser", { exact: false })
      .waitFor();
    assert.equal(await next.locator(".devices button").count(), 0);
    await next.getByRole("button", { name: "Sign out", exact: true }).click();
    for (const tab of [next, peer]) {
      await tab.locator("#login").waitFor();
      assert.equal(
        await tab.evaluate(() => localStorage.getItem("aeolus.device")),
        null,
      );
    }
    await connect(next, true);
    await peer.reload();
    await peer.locator(".thread").waitFor();
    await master.goto(origin);
    master.setDefaultTimeout(6000);
    await connect(master, false);
    await settings(master);
    const revoke = master.getByRole("button", { name: "Revoke", exact: true });
    await revoke.waitFor();
    master.once("dialog", (dialog) => dialog.dismiss());
    await revoke.click();
    await revoke.waitFor();
    // A lost answer leaves the device listed until a retry confirms it.
    await master.route(
      "**/v1/web/devices",
      async (route) => {
        await route.fetch();
        await route.abort();
      },
      { times: 1 },
    );
    master.on("dialog", (dialog) => dialog.accept());
    await revoke.click();
    const retry = master.getByRole("button", { name: "Retry", exact: true });
    await retry.waitFor();
    await master.getByText("may still have access", { exact: false }).waitFor();
    assert.equal(
      await retry.evaluate((node) => node === document.activeElement),
      true,
    );
    await retry.click();
    // While it is sent the button stays disabled.
    await master.locator(".devices button").waitFor({ state: "detached" });
    assert.equal(await master.locator(".devices").innerText(), "");
    await next.locator("#login").waitFor();
    await peer.locator("#login").waitFor();
    assert.equal(await master.locator("#workspace").isVisible(), true);
    await next.reload();
    await next.locator("#login").waitFor();
    await next.route("**/v1/web/devices", (route) =>
      route.fulfill({ status: 503 }),
    );
    await next.fill("#token", token);
    await next.check("#remember");
    await next.locator("#login button").click();
    await next
      .getByText("Could not remember this device.", { exact: false })
      .waitFor();
    assert.equal(
      await next.evaluate(() => localStorage.getItem("aeolus.device")),
      null,
    );
  } finally {
    await context.close();
    await master.close();
  }
}
