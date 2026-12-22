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
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  await page.route("**/zh-CN.json", async (route) => {
    await dictionary.promise;
    await route.continue();
  });
  await page.route("**/v1/snapshot*", async (route) => {
    reads++;
    await body.promise;
    if (fail) return route.fulfill({ status: 503 });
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
    fail = true;
    await page.reload();
    await page.getByRole("button", { name: "Retry", exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.showedLogin), false);
    assert.equal(
      await page.evaluate(() => !!sessionStorage.getItem("aeolus.token")),
      true,
    );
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
    assert.deepEqual(errors, []);
  } finally {
    dictionary.resolve();
    body.resolve();
    await page.close();
  }
}
