// Offline browser exercise with an installed Chromium executable.
import { chromium } from "playwright-core";
import { setup } from "./fixture.ts";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { once } from "node:events";
const probe = createServer();
probe.listen(0, "127.0.0.1");
await once(probe, "listening");
const listen = "127.0.0.1:" + probe.address().port;
probe.close();
await once(probe, "close");
const f = await setup({
  web: { enabled: true, listen },
  architect: { adapter: "claude", enabled: ["claude"] },
});
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
  const errors = [];
  for (const width of [1360, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 852 } });
    page.setDefaultTimeout(6000);
    page.on("pageerror", (e) => {
      console.error(e);
      errors.push(e);
    });
    page.on("console", (m) => {
      if (m.type() === "error") console.error(m.text());
    });
    const click = (name) =>
      page.getByRole("button", { name, exact: true }).first().click();
    const check = async (name) => {
      assert.ok(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            !document.querySelector("main").hidden,
        ),
      );
      if (process.env.AEOLUS_SCREENSHOTS)
        await page.screenshot({
          path: process.env.AEOLUS_SCREENSHOTS + "/" + width + name + ".png",
        });
    };
    await page.goto("http://" + listen);
    await page.fill(
      "#token",
      readFileSync(f.dir + "/state/web.token", "utf8").trim(),
    );
    await click("Connect");
    await page.waitForSelector("#workspace:not([hidden])");
    if (width < 760) await click("Projects");
    if (width < 760)
      await page
        .locator("dialog")
        .getByRole("button", { name: "New project" })
        .click();
    else await click("New project");
    await page.getByLabel("Directory").fill(f.cwd);
    await page.getByLabel("Title (optional)").fill("Reader " + width);
    await page.getByLabel("First message").fill("select");
    await click("Create and send");
    await page.waitForSelector(".message .primary");
    // Keep a draft bound to the question another client may resolve.
    await page.fill(".composer textarea", "answer draft");
    await click("Answer");
    await page.getByText("Library", { exact: true }).last().click();
    await page.getByText("Terminal", { exact: true }).last().click();
    await page.locator("dialog .primary").click();
    await page.waitForSelector("dialog", { state: "detached" });
    await f.until((s) => s.runs.at(-1)?.status === "completed");
    await page.waitForSelector(".message .primary", { state: "detached" });
    await page.locator(".composer .primary").click();
    await page
      .getByText("Pending question changed. Clear the draft and try again.", {
        exact: true,
      })
      .waitFor();
    assert.equal(await page.inputValue(".composer textarea"), "answer draft");
    await page.fill(".composer textarea", "");

    await page.fill(
      ".composer textarea",
      '**Review**\n\n<img src="x" onerror="throw 1">\n\n|A|B|\n|---|---|\n|1|2|',
    );
    await page.locator(".composer .primary").click();
    await page.waitForSelector(".message table").catch(async (e) => {
      console.log((await page.locator("body").innerText()).slice(-900));
      throw e;
    });
    assert.equal(await page.locator("img").count(), 0);
    await check("chat");
    await page.fill(".composer textarea", "local draft");
    await f.restart();
    await page.waitForFunction(() => !document.querySelector("header .error"));
    assert.equal(await page.inputValue(".composer textarea"), "local draft");
    const other = await f.api("projects/create", {
      cwd: f.cwd,
      title: "Peer " + width,
      text: "check",
    });
    await page.waitForFunction(
      (name) =>
        document.querySelector("aside .projects").textContent.includes(name),
      "Peer " + width,
    );
    assert.equal(await page.inputValue(".composer textarea"), "local draft");
    await f.until((s) =>
      s.runs.some(
        (r) => r.subject === other.subjectId && r.status === "completed",
      ),
    );
    await click("Inbox");
    await check("inbox");
    await click("Usage");
    await page.waitForSelector(".quota");
    await check("usage");
    await click("Settings");
    await page.waitForSelector("article a");
    await check("settings");
    await click("Open source license");
    assert.equal(
      await page.textContent(".license"),
      readFileSync("LICENSE", "utf8"),
    );
    await click("Close");
    await page.getByLabel("Appearance").selectOption("dark");
    await page.getByLabel("Language").selectOption("zh-CN");
    await page.waitForSelector("html[lang=zh-CN][data-theme=dark]");
    await check("dark");
    await page.reload();
    await page.waitForSelector("html[lang=zh-CN][data-theme=dark]");
    await click("设置");
    await click("退出登录");
    await page.waitForSelector("#login:not([hidden])");
    await page.close();
    console.log(width, "passed");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await f.close();
}
