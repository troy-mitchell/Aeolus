// Exercise the gallery's web export in Chromium under the listener's
// Content-Security-Policy. The shared components must work there too.
// Usage from the checkout root, with the daemon's dependencies installed:
//   CHROME_BIN=/usr/bin/chromium node app/tests/web.mjs EXPORT SCREENSHOTS
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { serveExport } from "./serve.mjs";

const [dir, screenshots] = process.argv.slice(2);
assert(dir && screenshots, "usage: web.mjs EXPORT SCREENSHOTS");
const served = await serveExport(dir);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? "/usr/bin/chromium",
});
const problems = [];
try {
  for (const [name, width, height, scheme, language] of [
    ["phone", 390, 844, "light", "en"],
    ["phone-dark", 390, 844, "dark", "zh-CN"],
    ["desktop", 1360, 852, "light", "en"],
    ["desktop-dark", 1360, 852, "dark", "zh-CN"],
  ]) {
    const phone = width < 800;
    const page = await browser.newPage({
      viewport: { width, height },
      colorScheme: scheme,
      deviceScaleFactor: phone ? 2 : 1,
      hasTouch: phone,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(5000);
    // Chromium reports a policy violation as a console error.
    page.on("console", (message) => {
      if (["error", "warning"].includes(message.type()))
        problems.push(`${name}: ${message.text()}`);
    });
    page.on("pageerror", (error) => problems.push(`${name}: ${error}`));
    const item = (id) => page.getByTestId(id);
    const capture = (part) =>
      page.screenshot({ path: `${screenshots}/${name}-${part}.png` });
    const gone = (id) => item(id).waitFor({ state: "detached" });

    await page.goto("http://" + served.listen);
    await item(`language-${language}`).click();
    await capture("components");
    const touch = await page.context().newCDPSession(page);
    async function swipe(x, y, toX, toY) {
      const send = (type, ...touchPoints) =>
        touch.send("Input.dispatchTouchEvent", { type, touchPoints });
      await send("touchStart", { x, y });
      for (let i = 1; i <= 8; i++)
        await send("touchMove", {
          x: x + ((toX - x) * i) / 8,
          y: y + ((toY - y) * i) / 8,
        });
      await send("touchEnd");
    }
    for (const side of phone ? ["left", "right"] : []) {
      const drawer = item("panel-" + side);
      const [edge, inside] = side === "left" ? [30, 280] : [360, 110];
      await drawer.waitFor({ state: "hidden" });
      await item(side).click();
      await drawer.waitFor();
      await capture(side);
      await page.keyboard.press("Escape");
      await drawer.waitFor({ state: "hidden" });
      await swipe(edge, 400, inside, 400);
      await drawer.waitFor();
      await swipe(inside, 400, edge, 400);
      await drawer.waitFor({ state: "hidden" });
      // Only the edge belongs to a drawer.
      await swipe(195, 400, side === "left" ? 380 : 10, 400);
      await page.waitForTimeout(300);
      assert.equal(
        await page
          .getByTestId(/^panel-/)
          .filter({ visible: true })
          .count(),
        0,
      );
    }
    await item("sheet").click();
    await capture("sheet");
    if (phone) await swipe(195, 700, 195, 840);
    else await item("close").click();
    await gone("close");
    await item("long-sheet").click();
    await capture("long-sheet");
    await item("done").click();
    await gone("close");
    // Escape in a field closes the sheet and leaves what is below it.
    await item("form").click();
    await item("sheet-first").fill("text");
    await capture("form");
    await page.keyboard.press("Escape");
    await gone("sheet-first");
    await item("ask").click();
    await capture("question");
    await page.keyboard.press("Escape");
    await page.getByText("false", { exact: true }).waitFor();
    await item("ask").click();
    await item("confirm").click();
    await page.getByText("true", { exact: true }).waitFor();
    await capture("toast");
    await page
      .getByText("Build report")
      .first()
      .evaluate((node) => node.scrollIntoView());
    await capture("markdown");
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      width,
    );
    await page.close();
    console.log("ok", name);
  }
  assert.deepEqual(problems, []);
  const { raw, gzip } = served.size;
  console.log(`ok no violation, warning or error, ${raw} bytes, ${gzip} gzip`);
} finally {
  await browser.close();
  served.close();
}
