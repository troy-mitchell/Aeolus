// Exercise the gallery's web export in Chromium under the listener's
// Content-Security-Policy. The shared components must work there too, also
// with a mouse and a keyboard.
// Usage from the checkout root, with the daemon's dependencies installed:
//   CHROME_BIN=/usr/bin/chromium node app/tests/web.mjs EXPORT SCREENSHOTS
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { leave } from "../../tests/browser-client.mjs";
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

// Wrapping a track replaces its segments. Resolve and measure the whole
// set in one browser call. A handle from before the wrap can read all zeros.
const boxes = (page, ...selectors) =>
  page.evaluate(
    (selectors) =>
      selectors.map((selector) => {
        const nodes = document.querySelectorAll(selector);
        if (nodes.length !== 1)
          throw Error(`${selector} matched ${nodes.length} elements`);
        return nodes[0].getBoundingClientRect().toJSON();
      }),
    selectors,
  );
const choice = (id) => `[data-testid="${id}"]`;
const near = (a, b) => Math.abs(a - b) < 0.6;
/** The segment that the thumb of a group lies in. Nothing may stick out. */
async function behind(page, group, value) {
  const [thumb, segment] = await boxes(
    page,
    choice(group + "-thumb"),
    choice(group + "-" + value),
  );
  for (const side of ["x", "y", "width", "height"]) {
    const inset = side === "x" || side === "y" ? 3 : -6;
    const expected = segment[side] + inset;
    assert(
      near(thumb[side], expected),
      `${group} ${value} ${side} expected ${expected}, got ${thumb[side]}`,
    );
  }
}

/** A track notices its new width or font after the window did. */
async function soon(check) {
  for (const end = Date.now() + 2000; ;)
    try {
      return await check();
    } catch (error) {
      if (!(error instanceof assert.AssertionError) || Date.now() > end)
        throw error;
    }
}

/** A live preference change keeps the same button, with a solid surface. */
async function transparency(control, driver, scheme) {
  const layer = await control.evaluateHandle((node) =>
    [...node.querySelectorAll("*")].find((el) =>
      getComputedStyle(el).backdropFilter.includes("blur("),
    ),
  );
  const surface = () =>
    layer.evaluate((el) => {
      if (!el?.isConnected) return;
      const style = getComputedStyle(el);
      return [style.backdropFilter, style.backgroundColor];
    });
  const before = await surface();
  assert(before, "navigation must draw its frosted layer");
  for (const value of ["reduce", "no-preference"]) {
    await driver.send("Emulation.setEmulatedMedia", {
      features: [
        { name: "prefers-color-scheme", value: scheme },
        { name: "prefers-reduced-motion", value: "reduce" },
        { name: "prefers-reduced-transparency", value },
      ],
    });
    await soon(async () => {
      const now = await surface();
      if (value === "no-preference") assert.deepEqual(now, before);
      else {
        assert.equal(now?.[0], "none");
        assert.match(now[1], /^rgb\(/);
      }
    });
  }
  await layer.dispose();
}

/** Groups of choices look like one control in every width and font size. */
async function choices(page, item, phone, capture) {
  const levels = ["Default · high", "low", "medium", "high", "xhigh", "max"];
  /** How many segments are in each line of their track. */
  const lines = async () => {
    const [track, ...found] = await boxes(
      page,
      '[role=radiogroup][aria-label="Reasoning"]',
      ...levels.map((level) => choice("level-" + level)),
    );
    const rows = Map.groupBy(found, (place) => Math.round(place.y));
    for (const row of rows.values()) {
      assert(near(row[0].x, track.x + 1), "a line starts at the track");
      const end = row.at(-1).x + row.at(-1).width;
      assert(near(end, track.x + track.width - 1), "a line fills the track");
    }
    return [...rows.values()].map((row) => row.length);
  };
  for (const [group, value] of [
    ["size", "large"],
    ["level", "max"],
    ["tab", "about"],
    ["tab", "checks"],
  ]) {
    await item(group + "-" + value).click();
    await behind(page, group, value);
  }
  const original = phone ? [3, 3] : [6];
  assert.deepEqual(await lines(), original);
  // The group stays mounted even when its individual choices move to new rows.
  const reasoning = page.getByRole("radiogroup", { name: "Reasoning" });
  await reasoning.scrollIntoViewIfNeeded();
  await capture("choices");

  const size = page.viewportSize();
  // The window can already be wide again while the control still has two
  // rows. Check both directions before changing another layout input.
  for (const [width, rows] of [
    [phone ? 1360 : 390, phone ? [6] : [3, 3]],
    [size.width, original],
  ]) {
    await page.setViewportSize({ ...size, width });
    await page.waitForFunction(
      (width) => document.documentElement.clientWidth === width,
      width,
    );
    await soon(async () => assert.deepEqual(await lines(), rows));
    for (const [group, value] of [
      ["size", "large"],
      ["level", "max"],
      ["tab", "checks"],
    ])
      await behind(page, group, value);
  }

  // The system font at twice its size, also for segments on a new line.
  const font = (scale) =>
    page.evaluate((scale) => {
      const sheet = new CSSStyleSheet();
      const style = `font-size: ${14.5 * scale}px !important;
        line-height: ${21 * scale}px !important`;
      if (scale)
        sheet.replaceSync(
          `:is([role=radiogroup], [role=tablist]) [dir=auto] { ${style} }`,
        );
      document.adoptedStyleSheets = scale ? [sheet] : [];
    }, scale);
  await font(2);
  await soon(async () => {
    const rows = await lines();
    if (phone) assert.deepEqual(rows, [2, 2, 2]);
    assert.deepEqual(
      await page.evaluate(() =>
        [...document.querySelectorAll("[role=radio]")].flatMap((node) => {
          const outer = node.getBoundingClientRect();
          const inner = node
            .querySelector("[dir=auto]")
            .getBoundingClientRect();
          const fits = inner.left >= outer.left && inner.right <= outer.right;
          return fits && inner.height <= outer.height ? [] : [node.innerText];
        }),
      ),
      [],
    );
  });
  await behind(page, "level", "max");
  await reasoning.scrollIntoViewIfNeeded();
  await capture("choices-large");
  await font(0);
  // The last choice stays selected when the larger rows merge again.
  await soon(async () => assert.deepEqual(await lines(), original));
  await behind(page, "level", "max");
}

/** A screen above the one it was opened from, and every way to close it. */
async function floating(page, item, phone, capture, swipe) {
  const { width, height } = page.viewportSize();
  const float = item("float");
  const gone = () => float.waitFor({ state: "detached" });
  async function open() {
    await item("open-float").click();
    await float.waitFor();
    const [place] = await boxes(page, choice("float"));
    assert(near(place.right, width) && near(place.bottom, height));
    if (!phone) assert.equal(place.width, 640);
    // The header of the screen stays, or a strip of it.
    assert(phone ? place.y > 30 && place.y < 70 : near(place.y, 56), place.y);
    return place;
  }
  const { x, y } = await open();
  assert.equal(x, phone ? 0 : width - 640);
  await page.getByRole("dialog", { name: "Floating screen" }).waitFor();
  // What it shows scrolls inside and its field stays at the end.
  const [field] = await boxes(page, choice("float-field"));
  assert(field.bottom <= height && field.bottom > height - 40);
  await capture("float");
  await item("float-toast").click();
  const message = page.getByText("Below the heading");
  await message.waitFor();
  const [toast, close] = [
    await message.boundingBox(),
    await item("close").boundingBox(),
  ];
  assert(toast.y > close.y + close.height, "The message covers the heading");
  assert(toast.y + toast.height < field.y, "The message covers the field");
  assert(toast.x >= x, "The message is not above the floating screen");
  await message.click();
  // Only a script can open a question while the float covers its button.
  await item("float-field").focus();
  await item("ask").dispatchEvent("click");
  await item("confirm").waitFor();
  assert.equal(
    await float.evaluate((node) => !!node.closest("[inert]")),
    true,
    "The question leaves the floating screen alone",
  );
  await page.keyboard.press("Escape");
  await item("confirm").waitFor({ state: "detached" });
  assert.equal(await focused(page, "id"), "float-field");
  await page.keyboard.press("Escape");
  await gone();
  assert.equal(await focused(page, "id"), "open-float");
  await page.getByText("false", { exact: true }).click();
  await open();
  await item("close").click();
  await gone();
  await open();
  if (phone) await page.touchscreen.tap(width / 2, y / 2);
  else await page.mouse.click(x / 2, height / 2);
  await gone();
  if (!phone) return;
  // The content keeps its own gesture. The heading drags.
  await open();
  await swipe(195, 600, 195, 780);
  await page.waitForTimeout(300);
  await float.waitFor();
  await swipe(150, y + 24, 150, y + 260);
  await gone();
}

/** What a change shows on its way, with a clock that only this test moves. */
async function motion(address) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => problems.push(`motion: ${error}`));
  const item = (id) => page.getByTestId(id);
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.goto(address);
  await item("components").waitFor();
  const wait = (time) => page.clock.runFor(time);
  /** The place of a mark and how much of it shows, moved or not. */
  const look = (node) =>
    node.evaluate((node) => {
      const { x, y, width } = node.getBoundingClientRect();
      return [x, y, width, Number(getComputedStyle(node).opacity)];
    });
  /**
   * Press a control and compare what a mark looks like in between with what
   * it looked like before and looks like afterwards.
   */
  async function moves(id, mark, value, moving = true) {
    const before = (await look(mark))[value];
    await item(id).click();
    const first = (await look(mark))[value];
    if (moving) assert(near(first, before), `${id} starts at ${first}`);
    await wait(50);
    const between = (await look(mark))[value];
    await wait(400);
    const after = (await look(mark))[value];
    assert.notEqual(before, after, id);
    assert.equal(
      between > Math.min(before, after) && between < Math.max(before, after),
      moving,
      `${id}: ${before}, ${between}, ${after}`,
    );
    if (!moving) assert.equal(between, after, id);
  }
  const [x, y, width, opacity] = [0, 1, 2, 3];
  const knob = item("switch").locator("> :last-child > :last-child");
  const inside = (id) => item(id).locator("> :first-child > div");
  const bar = item("meter").locator("> div > :nth-child(2) > div");
  // Time stands since before the page was drawn, so a mark that moves then
  // would still be at its start.
  await behind(page, "size", "medium");
  await behind(page, "tab", "general");
  const marks = [knob, inside("one-0"), bar, item("page")];
  marks.push(item("opened-content").locator(".."));
  const drawn = await Promise.all(marks.map(look));
  await wait(400);
  assert.deepEqual(await Promise.all(marks.map(look)), drawn);
  assert(drawn.every((mark) => mark[opacity] === 1));

  for (const [allowed, reducedMotion] of [
    [true, "no-preference"],
    [false, "reduce"],
  ]) {
    await page.emulateMedia({ reducedMotion });
    const from = allowed ? ["large", "small"] : ["small", "large"];
    await item("size-" + from[1]).click();
    await wait(400);
    await moves("size-" + from[0], item("size-thumb"), x, allowed);
    await behind(page, "size", from[0]);
    // From one line of the track to the other, and to a wider segment
    await item("level-low").click();
    await wait(400);
    await moves("level-max", item("level-thumb"), y, allowed);
    await moves("level-Default · high", item("level-thumb"), width, allowed);
    await behind(page, "level", "Default · high");
    await moves("tab-about", item("tab-thumb"), x, allowed);
    await moves("tab-general", item("tab-thumb"), x, allowed);
    await moves("switch", knob, x, allowed);
    await moves("many-0", inside("many-0"), opacity, allowed);
    await moves("one-1", inside("one-1"), opacity, allowed);
    await moves("spend", bar, width, allowed);
    // What unfolds and the page of another tab fade in.
    for (const [id, part] of [
      ["closed", item("closed-content").locator("..")],
      ["tab-checks", item("page")],
    ]) {
      await item(id).click();
      await wait(30);
      const [, , , early] = await look(part);
      assert.equal(early < 1, allowed, `${id}: ${early}`);
      await wait(400);
      assert.equal((await look(part))[opacity], 1);
    }
    // A floating screen shows itself at once and comes the last part of the way.
    const float = item("float");
    await item("open-float").click();
    const first = await look(float);
    await wait(50);
    const between = await look(float);
    await wait(400);
    const rest = await look(float);
    assert.equal(first[opacity], 1);
    assert(near(first[y] - rest[y], allowed ? 96 : 0), `from ${first[y]}`);
    assert.equal(between[y] > rest[y] && between[y] < first[y], allowed);
    await page.keyboard.press("Escape");
    await wait(400);
    await float.waitFor({ state: "detached" });
    await item("closed").click();
    await item("closed-content").waitFor({ state: "detached" });
    await item("tab-general").click();
    await item("many-0").click();
    await item("one-0").click();
    await wait(400);
  }
  await page.close();
  console.log(
    "ok choices, folds, tabs, meters and sheets move only if allowed",
  );
}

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
        n.ariaPressed !== "true" &&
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

  // The tab key stops at the chosen one of a group. The arrow keys choose.
  await item("size-small").click();
  await page.getByRole("switch", { name: "Delegation" }).focus();
  await press("Tab");
  assert.equal(await focused(page, "id"), "size-small");
  for (const [key, id] of [
    ["ArrowRight", "size-medium"],
    ["ArrowDown", "size-large"],
    ["ArrowRight", "size-small"],
    ["ArrowLeft", "size-large"],
  ]) {
    await press(key);
    assert.equal(await focused(page, "id"), id);
    assert.equal(await item(id).getAttribute("aria-checked"), "true");
    await behind(page, "size", id.slice(5));
  }
  await press("Tab");
  assert.match(await focused(page, "id"), /^level-/);
  await item("tab-general").click();
  await press("ArrowRight");
  assert.equal(await focused(page, "id"), "tab-checks");
  assert.equal(await item("tab-checks").getAttribute("aria-selected"), "true");
  await page
    .getByRole("tab", { name: "Environment · Setup required" })
    .waitFor();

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
    assert.equal(await item("sky").locator("radialGradient").count(), 3);
    await page.evaluate(() => document.fonts.ready);
    assert(
      await page.evaluate(() =>
        document.fonts.check('600 22px "Instrument Sans"'),
      ),
    );
    const touch = await page.context().newCDPSession(page);
    await transparency(item("left"), touch, scheme);
    // Also a name of one letter leaves room for a finger, in every font. The
    // lines of a card are lower, because all of a line answers a press.
    const small = await page
      .locator("button, [role=radio], [role=checkbox], [role=switch]")
      .evaluateAll((all) =>
        all.flatMap((node) => {
          const { width, height } = node.getBoundingClientRect();
          const name = node.ariaLabel ?? node.innerText;
          const line = node.closest("[data-testid^='run-']") && width > 300;
          const least = line ? 28 : 44;
          // The box of a task list has no name and takes no press.
          return name && width && (width < 44 || height < least)
            ? [`${name} is ${width} by ${height}`]
            : [];
        }),
      );
    if (phone) assert.deepEqual(small, []);
    await capture("components");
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
      assert.equal(
        await drawer
          .getByTestId("sky-" + side)
          .locator("radialGradient")
          .count(),
        3,
      );
      const ids = await page
        .locator("radialGradient")
        .evaluateAll((nodes) => nodes.map((node) => node.id));
      assert.equal(
        new Set(ids).size,
        ids.length,
        "each gradient belongs to one surface",
      );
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
    await floating(page, item, phone, capture, swipe);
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
    // The strip of the header in every state and form.
    await page
      .getByText("Before the first answer")
      .evaluate((node) => node.scrollIntoView());
    await capture("usage");
    await choices(page, item, phone, capture);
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
  await motion("http://" + served.listen + "/");
  assert.deepEqual(problems, []);
  const { raw, gzip } = served.size;
  console.log(`ok no violation, warning or error, ${raw} bytes, ${gzip} gzip`);
} finally {
  await leave(browser);
  served.close();
}
