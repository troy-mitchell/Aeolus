// Exercise the gallery's web export in Chromium under the listener's
// Content-Security-Policy. The shared components must work there too, also
// with a mouse and a keyboard.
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
const focused = (page, read) =>
  page.evaluate(
    (read) =>
      read === "id"
        ? document.activeElement.dataset.testid
        : getComputedStyle(document.activeElement).outlineStyle,
    read,
  );

/** What a mouse finds on every control and every text. */
async function mouse(page, item) {
  const controls = page.locator(
    ":is(button, [role=switch], [role=radio], [role=checkbox]):visible",
  );
  // The control or, for a round button, what it draws inside.
  const look = (control) =>
    control.evaluate((node) =>
      JSON.stringify(
        [node, node.firstElementChild].map((n) => {
          const { backgroundColor, opacity } = getComputedStyle(n ?? node);
          return [backgroundColor, opacity];
        }),
      ),
    );
  const count = await controls.count();
  assert(count > 40, `only ${count} controls`);
  for (const control of await controls.all()) {
    const name = await control.evaluate((n) => n.ariaLabel ?? n.innerText);
    // A chosen one already has the color that the others get.
    const answers = await control.evaluate(
      (n) =>
        n.ariaDisabled !== "true" &&
        n.ariaSelected !== "true" &&
        n.ariaCurrent !== "page" &&
        (n.ariaChecked !== "true" || n.role === "switch"),
    );
    await page.mouse.move(0, 0);
    await control.scrollIntoViewIfNeeded();
    const rest = await look(control);
    const { x, y, width, height } = await control.boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
    assert.equal((await look(control)) !== rest, answers, `hover on ${name}`);
    await page.mouse.move(0, 0);
    assert.equal(await look(control), rest, `after ${name}`);
  }

  const title = async (text) => {
    await page.mouse.move(0, 0);
    await text.hover();
    return text.evaluate((node) => node.closest("[title]")?.title);
  };
  for (const label of ["Mark", "Send"])
    assert.equal(await title(page.getByLabel(label, { exact: true })), label);
  const path = "Reading src/control/dispatcher.ts and its tests";
  const { width, height } = page.viewportSize();
  assert.equal(await title(page.getByText(path)), undefined);
  await page.setViewportSize({ width: 330, height });
  assert.equal(await title(page.getByText(path)), path);
  await page.setViewportSize({ width, height });
  assert.equal(await title(page.getByText(path)), undefined);

  const heading = page.getByText("Build report").first();
  await heading.scrollIntoViewIfNeeded();
  const from = await heading.boundingBox();
  await page.mouse.move(from.x + 1, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 300, from.y + from.height + 40, { steps: 8 });
  await page.mouse.up();
  const selected = await page.evaluate(() => getSelection().toString());
  assert.match(selected, /^Build report\s+\S/);
  await page.mouse.click(from.x + from.width - 2, from.y - 6);

  await item("switch").click();
  await item("switch").click();
  assert.equal(await focused(page), "none", "A mouse needs no focus ring");
}

/** Every control without a mouse, and the way back with Escape. */
async function keyboard(page, item, language) {
  const press = (...keys) =>
    keys.reduce(
      (last, key) => last.then(() => page.keyboard.press(key)),
      Promise.resolve(),
    );
  await item("language-" + language).focus();
  await press("Tab");
  assert.notEqual(await focused(page), "none", "A keyboard needs a focus ring");
  for (const control of [
    item("switch"),
    page.getByRole("radio", { name: "small" }),
    page.getByRole("checkbox", { name: "Core" }),
  ]) {
    await control.focus();
    const top = () => control.evaluate((n) => n.getBoundingClientRect().top);
    const [state, before] = [
      await control.getAttribute("aria-checked"),
      await top(),
    ];
    await press("Space");
    assert.notEqual(await control.getAttribute("aria-checked"), state);
    // Without an answer the space bar scrolls the page.
    assert.equal(await top(), before);
  }

  // Sheet and question take the focus, keep it and give it back.
  await item("form").focus();
  await press("Enter");
  await item("sheet-first").waitFor();
  const reached = new Set();
  for (let i = 0; i < 12; i++) {
    await press("Tab");
    reached.add(await focused(page, "id"));
    assert(
      await page.evaluate(() => {
        const { activeElement: active, body } = document;
        return active === body || !active.closest("[inert]");
      }),
    );
  }
  assert(
    reached.has("sheet-last") && reached.has("close"),
    [...reached].join(),
  );
  for (const id of ["form", "sheet", "ask"]) assert(!reached.has(id), id);
  await item("sheet-first").focus();
  // An input method uses Escape to leave its own suggestions.
  await page.evaluate(() =>
    document.activeElement.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        isComposing: true,
        bubbles: true,
      }),
    ),
  );
  // Only a script can open a question while the sheet covers its button.
  await item("ask").dispatchEvent("click");
  await item("confirm").waitFor();
  assert.equal(await focused(page, "id"), "dismiss");
  await press("Escape");
  await item("confirm").waitFor({ state: "detached" });
  await item("sheet-first").waitFor();
  assert.equal(await focused(page, "id"), "sheet-first");
  await press("Escape");
  await item("sheet-first").waitFor({ state: "detached" });
  assert.equal(await focused(page, "id"), "form");
}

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

    const address = "http://" + served.listen + "/";
    await page.goto(address);
    await item(`language-${language}`).click();
    // Also a name of one letter leaves room for a finger, in every font.
    const small = await page
      .locator("button, [role=radio], [role=checkbox], [role=switch]")
      .evaluateAll((all) =>
        all.flatMap((node) => {
          const { width, height } = node.getBoundingClientRect();
          const name = node.ariaLabel ?? node.innerText;
          // The box of a task list has no name and takes no press.
          return name && width && (width < 44 || height < 44)
            ? [`${name} is ${width} by ${height}`]
            : [];
        }),
      );
    if (phone) assert.deepEqual(small, []);
    await capture("components");
    const touch = await page.context().newCDPSession(page);
    // Some builds of Chrome deliver the last move of a swipe during the next.
    const late = (clientX, clientY) =>
      page.evaluate(
        ([clientX, clientY]) => {
          const target = document.elementFromPoint(195, 400);
          const finger = { identifier: 0, target, clientX, clientY };
          const touches = [
            new Touch({ ...finger, pageX: clientX, pageY: clientY }),
          ];
          const move = new TouchEvent("touchmove", {
            bubbles: true,
            touches,
            targetTouches: touches,
            changedTouches: touches,
          });
          Object.defineProperty(move, "timeStamp", { value: 1 });
          target.dispatchEvent(move);
        },
        [clientX, clientY],
      );
    async function swipe(x, y, toX, toY, stale) {
      const send = (type, ...touchPoints) =>
        touch.send("Input.dispatchTouchEvent", { type, touchPoints });
      await send("touchStart", { x, y });
      for (let i = 1; i <= 8; i++) {
        await send("touchMove", {
          x: x + ((toX - x) * i) / 8,
          y: y + ((toY - y) * i) / 8,
        });
        if (i === 1 && stale) await late(...stale);
      }
      await send("touchEnd");
    }
    // Only some builds of Chromium have the gesture that goes back.
    assert.equal(
      await page.evaluate(
        () => getComputedStyle(document.documentElement).overscrollBehaviorX,
      ),
      phone ? "none" : "auto",
    );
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
      await swipe(195, 400, side === "left" ? 380 : 10, 400, [edge, 400]);
      await page.waitForTimeout(300);
      assert.equal(page.url(), address, "A swipe left the page");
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
    if (!phone) {
      await mouse(page, item);
      await keyboard(page, item, language);
    }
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
