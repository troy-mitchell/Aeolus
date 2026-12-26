// Go through the app's web export and back: the header, the drawer, the
// browser's own history, an address and the place in a text. With motion it
// measures every painted frame, because a phone that draws a conversation has
// no time for a drawer that closes meanwhile.
// Usage from the checkout root, with the daemon's dependencies installed:
//   CHROME_BIN=/usr/bin/chromium node app/tests/navigation.mjs EXPORT SCREENSHOTS
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import {
  enter,
  leave,
  openDrawer,
  settled as shown,
  wheel,
} from "../../tests/browser-client.mjs";
import { freeAddress } from "../../tests/client-fixture.ts";
import { setup } from "../../tests/fixture.ts";
import { database, liveReply, long, turn } from "./conversation-data.mjs";
import { serveExport } from "./serve.mjs";

const [dir, screenshots, only] = process.argv.slice(2);
assert(dir && screenshots, "usage: navigation.mjs EXPORT SCREENSHOTS");
const listen = await freeAddress();
const f = await setup({
  web: { enabled: true, listen },
  architect: { adapter: "claude", enabled: ["claude"] },
});
const data = database(f);
long(data, "notes", 60);
long(data, "other", 40);
data.subject("other", "Release checks");
data.subject("brief", "Field notes");
const token = readFileSync(f.dir + "/state/web.token", "utf8").trim();
const served = await serveExport(dir, listen);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? "/usr/bin/chromium",
});
const problems = [];
/** The beginnings of messages that a case provokes. */
const expected = [];
const ok = (text) => console.log("ok " + text);

/** With `beside` it is another tab of that client's browser. */
async function client(
  name,
  { width = 390, motion = false, hash = "", beside } = {},
) {
  const phone = width < 800;
  const context =
    beside?.page.context() ??
    (await browser.newContext({
      viewport: { width, height: phone ? 844 : 852 },
      deviceScaleFactor: phone ? 2 : 1,
      hasTouch: phone,
      reducedMotion: motion ? "no-preference" : "reduce",
    }));
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  /** What the page asks the daemon for. */
  const requests = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/v1/"))
      requests.push(request.method() + " " + pathname);
  });
  page.on("console", (message) => {
    const text = message.text();
    // Chrome can still ask for the icon as the user goes back to the page
    // before the app. It refuses that to the blank page and says so twice.
    const icon = /\/mark(-waiting)?\.svg\b/;
    if (/origin 'null'/.test(text) && icon.test(text)) return;
    if (/ERR_FAILED/.test(text) && icon.test(message.location().url)) return;
    if (
      ["error", "warning"].includes(message.type()) &&
      !expected.some((start) => text.startsWith(start))
    )
      problems.push(`${name}: ${text}`);
  });
  page.on("pageerror", (error) => problems.push(`${name}: ${error.stack}`));
  await page.addInitScript(() => {
    if (location.protocol !== "about:")
      localStorage.setItem("aeolus.language", "en");
  });
  // A page of its own below, so that leaving the app shows.
  await page.goto("about:blank");
  await page.goto("http://" + served.listen + "/" + hash);
  const item = (id) => page.getByTestId(id);
  async function connect() {
    const [host, port] = served.listen.split(":");
    await item("host").fill(host);
    await item("port").fill(port);
    await item("token").fill(token);
    await item("connect").click();
    await item("status").waitFor();
  }
  await connect();
  const ui = {
    page,
    item,
    phone,
    connect,
    requests,
    title: (text) =>
      page.waitForFunction(
        (text) =>
          document.querySelector("[data-testid=title]")?.textContent === text,
        text,
      ),
    settled: async () => {
      await item("leaving").waitFor({ state: "detached" });
      await shown(page);
    },
    gone: (id) => item(id).waitFor({ state: "detached" }),
    hash: () => page.evaluate(() => location.hash),
    async drawer() {
      if (!phone) return;
      await openDrawer(page);
      await item("hide-projects").waitFor();
    },
    /** Show a page or a project in full, from wherever this is. */
    async choose(id) {
      await ui.drawer();
      await item("panel-left").getByTestId(id).click();
      await enter(page);
      await item("leaving").waitFor({ state: "detached" });
    },
    /** The first row on the screen and where it is. */
    place: () =>
      item("entries").evaluate((list) => {
        const { top } = list.getBoundingClientRect();
        const row = [...list.querySelectorAll("[data-testid^=entry-]")].find(
          (row) => row.getBoundingClientRect().bottom > top + 1,
        );
        return {
          row: row?.dataset.testid,
          top: Math.round(row?.getBoundingClientRect().top - top),
          left:
            list.firstElementChild.lastElementChild.getBoundingClientRect()
              .bottom - list.getBoundingClientRect().bottom,
        };
      }),
    scroll: (by) => wheel(page, item("entries"), by),
    /**
     * Press the button of the browser and wait until the history has moved.
     * The button counts from a step that is under way. page.goBack() names an
     * entry that it looked up before. If the page takes back the step of a
     * sheet in the same moment, both lead to that entry, and the page cannot
     * know of the press.
     */
    async back(times = 1) {
      for (let i = 0; i < times; i++)
        await page
          .evaluate(
            () =>
              new Promise((done) => {
                addEventListener("popstate", () => setTimeout(done), {
                  once: true,
                });
                history.back();
              }),
          )
          .catch(() => page.waitForURL("about:blank"));
    },
    close: () => context.close(),
  };
  return ui;
}

const near = (a, b, text) => {
  assert.equal(a.row, b.row, text);
  assert(Math.abs(a.top - b.top) <= 1, `${text}: ${a.top} and ${b.top}`);
};

const cases = {
  /** Every way to a conversation leads to the place where it was left. */
  async returning() {
    for (const width of [390, 1360]) {
      const ui = await client("returning", { width });
      const { page, item, phone } = ui;
      await ui.choose("subject-notes");
      await ui.settled();
      assert.equal(Math.round((await ui.place()).left), 0);
      await ui.scroll(-1800);
      const before = await ui.place();
      assert(before.left > 1000);

      await ui.choose("settings-link");
      await item("settings").waitFor();
      if (phone) {
        // Secondary pages have a single, reachable back control.
        assert.equal(await item("projects").count(), 0);
        const back = await item("back").boundingBox();
        assert(back.x <= 18 && back.width >= 44 && back.height >= 44);
        assert(back.y > page.viewportSize().height / 2);
        await item("back").click();
      } else {
        assert.equal(await item("back").count(), 0);
        await item("close-page").click();
      }
      await ui.title("Field notes");
      await ui.settled();
      near(await ui.place(), before, "from the settings");
      assert.equal(await item("latest").count(), 1);

      // Another project in between, and an answer in the meantime.
      await ui.choose("subject-other");
      await ui.settled();
      data.entries({
        id: "reply-late" + width,
        subject: "notes",
        role: "Architect",
        architect: "claude",
        run: "late" + width,
        text: "A late answer",
      });
      await ui.back();
      await ui.title("Field notes");
      await ui.settled();
      near(await ui.place(), before, "from another project");
      await item("latest")
        .and(page.getByLabel(/^New messages/))
        .waitFor();

      // Choosing the project in the list or loading the page again, too.
      await ui.choose("subject-other");
      await ui.choose("subject-notes");
      await ui.settled();
      near(await ui.place(), before, "from the list");
      await page.reload();
      await ui.settled();
      near(await ui.place(), before, "after a reload");
      // The first press leads to the answer, which is the end.
      await item("latest").click();
      await item("latest").waitFor({ state: "detached" });
      assert((await ui.place()).left <= 1);
      await page.getByText("A late answer").last().waitFor();

      // A page continues where it was, too.
      await page.setViewportSize({ width, height: 420 });
      const top = () => item("settings").evaluate((n) => n.scrollTop);
      // Check both a normal scroll and Back before the page hears of it.
      for (const report of [true, false]) {
        await ui.choose("settings-link");
        assert.equal(await top(), 0);
        await item("settings").evaluate((n, report) => {
          const heard = new Promise((done) => {
            n.addEventListener(
              "scroll",
              (event) => {
                if (!report) event.stopImmediatePropagation();
                done();
              },
              { capture: true, once: true },
            );
          });
          n.scrollTop = 120;
          if (report) return heard;
        }, report);
        assert.equal(await top(), 120);
        if (phone) await ui.back();
        else await ui.choose("main-link");
        await ui.gone("settings");
        if (phone) await page.goForward();
        else await ui.back();
        await item("settings").waitFor();
        await page.waitForFunction(
          () =>
            document.querySelector("[data-testid=settings]").scrollTop === 120,
        );
        if (phone) await ui.back();
        else await ui.choose("main-link");
        await ui.gone("settings");
      }
      await ui.choose("settings-link");
      assert.equal(await top(), 0);
      await ui.close();
      ok(width + ": a conversation continues where the reader was");
    }
  },

  /** The browser's own buttons and an address work as on any page. */
  async history() {
    const ui = await client("history");
    const { page, item } = ui;
    assert.equal(await ui.hash(), "");
    await ui.choose("subject-notes");
    assert.equal(await ui.hash(), "#project/notes");
    await ui.choose("settings-link");
    assert.equal(await ui.hash(), "#settings");
    await page.reload();
    await item("settings").waitFor();
    await ui.back();
    await ui.title("Field notes");
    await page.goForward();
    await ui.title("Settings");
    await ui.back();
    await page.reload();
    await ui.title("Field notes");
    await ui.settled();
    await ui.back();
    await ui.title("Console");
    assert.equal(await ui.hash(), "");
    await ui.back();
    assert.equal(page.url(), "about:blank");
    await ui.close();
    ok("the browser goes back, forward and reloads a place");

    // An address can be older than its project.
    for (const hash of ["#project/gone", "#nothing", "#project/%E0%A4%A"]) {
      const old = await client("address", { hash });
      await old.title("Console");
      await old.close();
    }
    const direct = await client("address", { hash: "#project/other" });
    await direct.title("Release checks");
    await direct.settled();
    // The arrow of a page works without a way that led there.
    await direct.choose("group-inbox");
    await direct.page.reload();
    await direct.title("Inbox");
    await direct.item("back").click();
    await direct.title("Release checks");
    await direct.close();
    const page2 = await client("address", { hash: "#inbox" });
    await page2.title("Inbox");
    await page2.item("back").click();
    await page2.title("Console");
    assert.equal(await page2.hash(), "");
    await page2.close();
    ok("an address opens its place or the console");

    // Usage was a page with an address. That one now opens the console with
    // the usage above it, and is not an address that anything returns to.
    for (const width of [390, 1360]) {
      const usage = await client("address", { width, hash: "#usage" });
      await usage.item("usage").waitFor();
      await usage.title("Console");
      assert.equal(await usage.hash(), "");
      await usage.back();
      await usage.gone("usage");
      await usage.title("Console");
      assert.equal(await usage.hash(), "");
      await usage.back();
      assert.equal(usage.page.url(), "about:blank");
      await usage.page.goForward();
      await usage.title("Console");
      assert.equal(await usage.item("usage").count(), 0);
      // The same address in an app that is already open.
      await usage.choose("subject-notes");
      await usage.page.evaluate(() => (location.hash = "#usage"));
      await usage.item("usage").waitFor();
      await usage.title("Console");
      assert.equal(await usage.hash(), "");
      await usage.item("close").click();
      await usage.gone("usage");
      await usage.back();
      await usage.title("Field notes");
      await usage.close();
    }
    ok("the former address of the usage opens it above the console");
  },

  /**
   * The page takes back the step of a sheet that a button closed. The user can
   * press back before that, while it is under way or twice at once. No press
   * is lost, and none leads too far.
   */
  async presses() {
    const ui = await client("presses");
    const { page, item } = ui;
    // The first step has no state. A drawer that opens there again before the
    // page has taken back the step of the last one stays open.
    const panel = item("panel-left");
    await page.waitForFunction(() => !history.state);
    await ui.drawer();
    await page.waitForFunction(() => history.state?.cover);
    await page.evaluate(() => {
      const { back } = history;
      history.back = () => {
        history.back = back;
        window.takeBack = () => {
          addEventListener("popstate", () => (window.returned = true));
          back.call(history);
        };
      };
    });
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
    await ui.drawer();
    await page.evaluate(() => window.takeBack());
    await page.waitForFunction(() => window.returned && history.state?.cover);
    await page.waitForTimeout(300);
    assert(await panel.isVisible(), "the drawer stays");
    await ui.back();
    await panel.waitFor({ state: "hidden" });
    await ui.title("Console");
    const close = '[data-testid="close"]';
    /** Close the sheet and press back within one task of the page. */
    const together = (how) =>
      page.evaluate(
        ([how, close]) => {
          const { back } = history;
          const { setTimeout: soon } = window;
          const press = back.bind(history);
          if (how === "before")
            // The page waits a moment before it takes the step back.
            window.setTimeout = (run, time, ...rest) =>
              soon(run, time || 200, ...rest);
          else
            history.back = () => {
              history.back = back;
              if (how === "joined") return history.go(-2);
              press();
              press();
            };
          document.querySelector(close).click();
          if (how === "before") {
            press();
            soon(() => (window.setTimeout = soon), 100);
          }
        },
        [how, close],
      );
    for (const how of ["before", "during", "joined"]) {
      await ui.choose("subject-notes");
      await ui.choose("subject-other");
      await item("conversation").click();
      await item("delegation").waitFor();
      await page.waitForFunction(() => history.state.cover);
      await together(how);
      await ui.gone("delegation");
      await ui.title("Field notes");
      await page.waitForTimeout(300);
      assert.equal(await ui.hash(), "#project/notes", how);
      await ui.back();
      await ui.title("Console");
      assert.equal(await ui.hash(), "", how);
    }
    // The first press closes the sheet and the second leaves its place.
    await ui.choose("subject-notes");
    await item("conversation").click();
    await item("delegation").waitFor();
    await page.waitForFunction(() => history.state.cover);
    await page.evaluate(() => {
      history.back();
      history.back();
    });
    await ui.title("Console");
    await ui.gone("delegation");
    assert.equal(await ui.hash(), "");
    // Another sheet opens before the page has taken the step back.
    await ui.choose("subject-notes");
    await item("conversation").click();
    await item("delegation").waitFor();
    await page.waitForFunction(() => history.state.cover);
    await page.evaluate((close) => {
      document.querySelector(close).click();
      document.querySelector('[data-testid="conversation"]').click();
    }, close);
    await page.waitForTimeout(300);
    assert(await item("delegation").isVisible());
    await ui.back();
    await ui.gone("delegation");
    await ui.title("Field notes");
    await ui.back();
    await ui.title("Console");
    await ui.back();
    assert.equal(page.url(), "about:blank");
    await ui.close();
    ok("a press on back is not lost while a sheet closes");
  },

  /** What covers the screen closes first and leaves no step behind. */
  async covers() {
    const ui = await client("covers");
    const { page, item } = ui;
    await ui.choose("subject-notes");
    const panel = item("panel-left");
    await ui.drawer();
    await ui.back();
    await panel.waitFor({ state: "hidden" });
    await ui.title("Field notes");

    await item("conversation").click();
    await item("delegation").waitFor();
    await ui.back();
    await ui.gone("delegation");
    assert.equal(await ui.hash(), "#project/notes");
    // Closed by hand, it is no step either.
    for (let i = 0; i < 3; i++) {
      await item("conversation").click();
      await item("delegation").waitFor();
      await page.keyboard.press("Escape");
      await ui.gone("delegation");
    }
    await ui.back();
    await ui.title("Console");
    await page.goForward();
    await ui.title("Field notes");

    // Who goes back the moment something appears still means just that.
    for (let i = 0; i < 5; i++) {
      await page.evaluate(() => {
        const seen = new MutationObserver(() => {
          if (!document.querySelector("[data-testid=action-rotate]")) return;
          seen.disconnect();
          history.back();
        });
        seen.observe(document.body, { childList: true, subtree: true });
      });
      await item("more").click();
      await ui.gone("action-rotate");
      await page.waitForFunction(() => !history.state?.cover);
      assert.equal(await ui.hash(), "#project/notes");
      await ui.title("Field notes");
    }

    // The usage opens above any place and leaves it where it was.
    await ui.settled();
    await ui.scroll(-900);
    const place = await ui.place();
    await ui.drawer();
    await item("usage-link").click();
    await item("usage").waitFor();
    assert.equal(await ui.hash(), "#project/notes");
    await panel.waitFor({ state: "hidden" });
    await ui.back();
    await ui.gone("usage");
    await ui.title("Field notes");
    near(await ui.place(), place, "the text behind the usage");

    // A question above a sheet: one step for each of them.
    await item("more").click();
    await item("action-rotate").click();
    await item("confirm").waitFor();
    await ui.back();
    await ui.gone("confirm");
    await ui.title("Field notes");

    // A place that opens from a sheet takes over its step.
    await item("more").click();
    await item("action-search").click();
    await item("search").fill("release");
    await item("result-subject-other").click();
    await ui.title("Release checks");
    await ui.back();
    await ui.title("Field notes");
    await ui.gone("search");
    await ui.back();
    await ui.title("Console");
    ok("the way back closes a drawer, a sheet or a question first");

    // Escape belongs to what covers. It never leaves a place.
    await ui.choose("settings-link");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(100);
    await ui.title("Settings");

    // Whoever signs in again finds the console, not the settings.
    await item("sign-out").click();
    await item("confirm").click();
    await item("token").waitFor();
    assert.equal(await ui.hash(), "");
    await ui.connect();
    await ui.title("Console");
    await ui.close();
    ok("escape stays and signing out forgets the place");
  },

  /** Keep the dock in reach on all three views and the header in reach when writing. */
  async header() {
    const ui = await client("header");
    const { page, item } = ui;
    const spot = async (id) => {
      const { x, y, width, height } = await item(id).boundingBox();
      return [x, y, width, height].map(Math.round);
    };
    const open = await spot("projects");
    await item("projects").click();
    await item("hide-projects").waitFor();
    assert(open[1] > 720);
    assert.deepEqual(await spot("left-projects"), open);
    const close = await spot("hide-projects");
    assert(
      close[0] > 300 && close[1] < 50 && Math.min(...close.slice(2)) >= 44,
    );
    assert((await spot("settings-link"))[1] + 44 < open[1]);
    await page.screenshot({ path: screenshots + "/navigation-drawer.png" });
    await page.touchscreen.tap(open[0] + 22, open[1] + 22);
    await item("panel-left").waitFor({ state: "hidden" });

    // Inside a project the way back has its place.
    await ui.choose("subject-notes");
    assert.deepEqual(await spot("projects"), open);
    const back = await spot("back");
    assert(back[0] < 24 && back[1] < 60 && Math.min(...back.slice(2)) >= 44);
    assert.equal(await item("projects-badge").count(), 0);

    // The name opens the settings, with room for a finger.
    const name = await item("conversation").boundingBox();
    assert(name.height >= 44 && name.width >= 80);
    await page.touchscreen.tap(name.x + 20, name.y + name.height / 2);
    await item("delegation").waitFor();
    await page.keyboard.press("Escape");
    await ui.gone("delegation");
    await page.screenshot({ path: screenshots + "/navigation-header.png" });

    // The activity button tells that something runs.
    const button = item("activity");
    assert.equal(await button.getAttribute("aria-label"), "Show activity");
    await liveReply(f, "notes", async () => {
      await page.getByLabel("Show activity · Running").waitFor();
      await button.click();
      const panel = item("panel-right");
      await panel.waitFor();
      await item("hide-activity").click();
      await panel.waitFor({ state: "hidden" });
      await ui.settled();
      // It ends once its reply was read.
      await page.evaluate(() => (document.hasFocus = () => true));
    });
    await page.getByLabel("Show activity", { exact: true }).waitFor();
    await ui.close();
    ok("the dock keeps its place and each button says what it does");
  },
  /** A phone keyboard can shrink only the visual viewport, then pan it. */
  async viewport() {
    const ui = await client("viewport");
    const { page, item } = ui;
    const field = item("draft");
    await field.tap();
    await field.fill("Keep this draft");
    const editor = await field.elementHandle();
    const fit = (values, event = "resize") =>
      page.evaluate(
        async ([values, event]) => {
          const viewport = window.visualViewport;
          for (const [key, value] of Object.entries(values))
            Object.defineProperty(viewport, key, { configurable: true, value });
          viewport.dispatchEvent(new Event(event));
          await new Promise((r) =>
            requestAnimationFrame(() => requestAnimationFrame(r)),
          );
          const view = document.getElementById("root").getBoundingClientRect();
          return [view.left, view.top, view.width, view.height];
        },
        [values, event],
      );
    assert.deepEqual(await fit({ height: 420, scale: 1 }), [0, 0, 390, 420]);
    const area = [0, 65, 390, 420];
    assert.deepEqual(await fit({ offsetTop: 65 }, "scroll"), area);
    const box = await field.boundingBox();
    assert(box.y >= 65 && box.y + box.height <= 485);
    // Do not shrink the layout during pinch zoom or in a hidden tab.
    assert.deepEqual(
      await fit({ height: 210, scale: 2, offsetTop: 128 }),
      area,
    );
    assert.deepEqual(await fit({ height: 0, scale: 1 }), area);
    assert.deepEqual(
      await fit({ height: 844, offsetTop: 0 }),
      [0, 0, 390, 844],
    );
    assert(await editor.evaluate((el) => el === document.activeElement));
    assert.equal(await field.inputValue(), "Keep this draft");
    await ui.close();
    ok("the visual viewport keeps the editor in reach without fighting zoom");
  },

  async typing() {
    for (const width of [320, 390, 595]) {
      const ui = await client("typing", { width });
      const { page, item } = ui;
      const bounds = async (id) => {
        const box = await item(id).boundingBox();
        assert(box, id);
        assert(
          box.width >= 44 &&
            box.height >= 44 &&
            box.x >= 0 &&
            box.x + box.width <= width &&
            box.y + box.height <= 844,
          id,
        );
        return box;
      };
      const draft = item("draft");
      const pencil = await bounds("draft");
      assert.equal(pencil.height, pencil.width, "Write stays round");
      const tab = await bounds("activity");
      assert(pencil.x > tab.x + tab.width && pencil.y <= tab.y);
      await bounds("projects");
      await bounds("to-console");
      const editor = await draft.elementHandle();
      const metrics = (el) => [el.placeholder, getComputedStyle(el).lineHeight];
      const beforeFocus = await editor.evaluate(metrics);
      await draft.tap();
      await item("composer-actions").waitFor();
      assert(await editor.evaluate((el) => document.activeElement === el));
      assert.deepEqual(await editor.evaluate(metrics), beforeFocus);
      assert((await bounds("projects")).y < 60);
      // A long project name can wrap inside the hint. Some engines let
      // that text grow past the editor's limit even when it is invisible.
      const capped = await editor.evaluate((el) => {
        const hint = el.placeholder;
        el.placeholder = "A long project name ".repeat(40);
        const fits =
          el.clientHeight <= parseFloat(getComputedStyle(el).maxHeight);
        el.placeholder = hint;
        return fits;
      });
      assert(capped, "the hint cannot take the room for the conversation");
      await draft.fill("draft in Console");
      await item("composer-actions").tap();
      await item("dock-chat").waitFor();
      assert.equal(await draft.inputValue(), "");
      assert.equal(await draft.getAttribute("aria-label"), "Continue draft");
      await ui.choose("subject-notes");
      await ui.title("Field notes");
      await draft.tap();
      assert.equal(await draft.inputValue(), "");
      await draft.fill("private notes");
      await item("composer-actions").tap();
      await item("back").tap();
      await ui.title("Console");
      await draft.tap();
      await page.waitForFunction(
        () =>
          document.querySelector("[data-testid=draft]")?.value ===
          "draft in Console",
      );
      await ui.choose("subject-notes");
      await ui.title("Field notes");
      await draft.tap();
      await page.waitForFunction(
        () =>
          document.querySelector("[data-testid=draft]")?.value ===
          "private notes",
      );
      await ui.close();
    }
    ok(
      "narrow docks fit, one tap focuses the field and minimizing never moves drafts",
    );
  },

  /** The drawer closes before the next conversation keeps the phone busy. */
  async motion() {
    const ui = await client("motion", { motion: true });
    const { page, item } = ui;
    const settledDock = (tab) =>
      page.waitForFunction((tab) => {
        const dock = document.querySelector('[data-testid="dock-' + tab + '"]');
        const layer = dock?.firstElementChild?.firstElementChild;
        return (
          layer && getComputedStyle(layer).backdropFilter.includes("blur(")
        );
      }, tab);
    /** What is painted while `change` runs, from the press on. */
    const frames = async (change) => {
      await page.evaluate(() => {
        const at = (id) => document.querySelector(`[data-testid="${id}"]`);
        const visible = (node) => {
          let opacity = node ? 1 : 0;
          for (let n = node; n; n = n.parentElement)
            opacity *= Number(getComputedStyle(n).opacity);
          return opacity;
        };
        window.painted = [];
        window.sampling = true;
        requestAnimationFrame(function sample() {
          const panel = at("panel-left");
          const list = at("entries") ?? at("settings");
          const glass = at("dock-left")?.firstElementChild?.firstElementChild;
          const paint = glass && getComputedStyle(glass);
          window.painted.push({
            blur: paint?.backdropFilter,
            shadow: paint?.boxShadow,
            time: performance.now(),
            title: at("title").textContent,
            row: list?.querySelector("[data-testid^=entry-]")?.dataset.testid,
            settings: !!at("settings"),
            older: !!at("entry-ask-notes50"),
            last: !!at("entry-reply-notes59"),
            shown: visible(list),
            x: list?.getBoundingClientRect().x,
            drawer: panel?.checkVisibility()
              ? panel.getBoundingClientRect().right
              : 0,
          });
          if (window.sampling) requestAnimationFrame(sample);
        });
      });
      await change();
      await page.waitForTimeout(700);
      // On a busy machine the end of the movement comes later.
      await page.waitForFunction(() => {
        const last = window.painted
          .slice(-12)
          .map(({ time, ...frame }) => JSON.stringify(frame));
        return last.length === 12 && new Set(last).size === 1;
      });
      return page.evaluate(() => {
        window.sampling = false;
        return window.painted;
      });
    };
    /**
     * How many places a movement shows within a tenth of a second, up to
     * `most`. A busy machine paints fewer frames of it.
     */
    const pace = (frames) => {
      const gaps = frames.slice(1).map((p, i) => p.time - frames[i].time);
      return gaps.sort((a, b) => a - b)[gaps.length >> 1] ?? Infinity;
    };
    const places = (frames, most) =>
      Math.min(most, Math.max(1, Math.floor(100 / pace(frames))));
    // From one project to another. From the console one would float.
    await ui.choose("subject-other");
    await ui.drawer();
    await settledDock("left");
    const chosen = await frames(() => item("subject-notes").click());
    const named = chosen.findIndex((p) => p.title === "Field notes");
    const drawn = chosen.findIndex((p) => p.row?.includes("notes"));
    assert(named >= 0 && named < drawn, "the header answers first");
    assert(chosen[named].drawer > 100, "while the drawer is still open");
    const steps = new Set(
      chosen.slice(named, drawn).map((p) => Math.round(p.drawer)),
    );
    assert(steps.size >= places(chosen, 4), "the drawer moves: " + [...steps]);
    // Keep the rim and tint. Sampling the backdrop or blurring shadows
    // for each new position can cost the whole slide on a phone.
    const open = chosen[named].drawer;
    const sliding = chosen.filter((p) => p.drawer > 2 && p.drawer < open - 2);
    assert(sliding.length > 0);
    for (const p of sliding) {
      assert.equal(p.blur, "none", "a moving dock samples no background");
      assert.equal(p.shadow, "none", "a moving dock casts no shadow");
    }
    // Its way is seen from the beginning, also with few frames a second.
    const start = chosen.findIndex((p) => p.drawer < open - 1);
    const early = chosen.filter(
      (p, i) => i >= start && p.time < chosen[start].time + 30,
    );
    // Between two frames that are far apart nothing can be seen.
    const about = chosen.slice(Math.max(0, start - 2), start + early.length);
    const gaps = about.slice(1).map((p, i) => p.time - about[i].time);
    if (Math.max(...gaps) < 30)
      assert(early.at(-1).drawer > open * 0.6, "not at once");
    const pale = Math.min(...chosen.slice(0, drawn).map((p) => p.shown));
    assert(pale > 0.3 && pale < 0.9, "the last place turns pale: " + pale);
    assert(chosen[drawn].drawer < 40, "and is gone: " + chosen[drawn].drawer);
    // It fades in from the right and ends at its place.
    const rising = chosen.slice(drawn);
    // Show the newest reply first. The older request is well offscreen.
    assert(rising[0].last && !rising[0].older);
    // Keep the browser's own search and selection across this history.
    await item("entry-ask-notes50").waitFor({ state: "attached" });
    assert(Math.abs((await ui.place()).left) <= 1, "the end stays in place");
    const levels = new Set(rising.map((p) => p.shown.toFixed(1)));
    assert(levels.size >= places(rising, 3), "it fades in: " + [...levels]);
    assert.equal(rising.at(-1).shown, 1);
    assert.equal(rising.at(-1).x, 0);
    assert(Math.max(...rising.map((p) => p.x)) > 2);

    // The same for a second press on the current tab.
    await item("projects").click();
    await settledDock("left");
    const closed = await frames(() => item("left-projects").tap());
    await settledDock("chat");
    const slid = new Set(closed.map((p) => Math.round(p.drawer)));
    assert(slid.size >= places(closed, 5), "the drawer closes: " + [...slid]);
    assert.equal(closed.at(-1).drawer, 0);

    // The way back comes from the other side and waits for nothing.
    await ui.choose("settings-link");
    await page.waitForTimeout(400);
    const returned = await frames(() => item("back").click());
    const again = returned.filter((p) => p.row?.includes("notes"));
    assert(Math.min(...again.map((p) => p.x)) < -2);
    assert(!returned.some((p) => p.title === "Field notes" && p.settings));
    assert.equal(again.at(-1).shown, 1);
    await ui.close();

    // Beside a docked panel nothing slides, and nothing waits.
    const wide = await client("motion", { width: 1360, motion: true });
    await wide.choose("subject-notes");
    await wide.settled();
    assert.equal(await wide.item("leaving").count(), 0);
    await wide.close();

    // Reduced motion shows the next place at once.
    const still = await client("motion");
    await still.choose("subject-other");
    await still.drawer();
    await still.item("subject-notes").click();
    assert.equal(await still.item("leaving").count(), 0);
    await still.close();
    ok("the drawer closes, then the next place appears");
  },

  async docking() {
    const ui = await client("docking", { motion: true });
    const { page, item } = ui;
    const fit = async (width) => {
      await page.setViewportSize({ width, height: width < 800 ? 844 : 390 });
      // The browser can already report the new width while the open
      // drawer still belongs to the previous frame. The app commits
      // its root width with its columns. Only then measure their edges.
      await page.waitForFunction(
        (width) => document.getElementById("root").clientWidth === width,
        width,
      );
      for (const [side, dock] of [
        ["left", 800],
        ["right", 1110],
      ]) {
        const panel = item("panel-" + side);
        if (width < dock) {
          await panel.waitFor({ state: "hidden" });
          continue;
        }
        await panel.waitFor();
        await shown(page);
        assert.notEqual(await panel.getAttribute("role"), "dialog");
        const box = await panel.boundingBox();
        assert(box && box.width > 0 && box.height > 0);
        assert(
          Math.abs(side === "left" ? box.x : box.x + box.width - width) < 1,
          side + " stays on screen",
        );
        const control = side === "left" ? "new-project" : "hide-activity";
        await panel.getByTestId(control).click({ trial: true });
      }
    };
    // First let the closed drawer take its place. Repeat with it open,
    // then check both edges of the layout with two permanent panels.
    await ui.drawer();
    await page.keyboard.press("Escape");
    await item("panel-left").waitFor({ state: "hidden" });
    await fit(800);
    await fit(799);
    await ui.drawer();
    await fit(844);
    await fit(1109);
    await item("activity").click();
    await item("panel-right").waitFor();
    await fit(1110);
    await fit(390);
    await fit(1360);
    await ui.close();
    ok(
      "open and closed drawers dock at the edges and leave when the window narrows",
    );
  },

  /** What waits for the user shows in every tab, whatever is open there. */
  async waiting() {
    const phone = await client("waiting");
    const tab = await client("waiting", {
      beside: phone,
      hash: "#project/other",
    });
    const wide = await client("waiting", { width: 1360 });
    await phone.choose("subject-notes");
    // The open panel has the numbers itself.
    assert.equal(await wide.item("projects").count(), 0);
    await wide.item("hide-projects").click();
    await wide.item("projects").waitFor();
    const names = new Map([
      [phone, "Field notes · Aeolus"],
      [tab, "Release checks · Aeolus"],
      [wide, "Aeolus"],
    ]);
    const look = ({ page }) =>
      page.evaluate(() => {
        const at = (id) => document.querySelector(`[data-testid="${id}"]`);
        const box = (node) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return [x, y, width, height];
        };
        const [button, badge] = ["", "-badge"].map(
          (part) => at("back" + part) ?? at("projects" + part),
        );
        return {
          label: button.ariaLabel,
          badge: badge?.textContent,
          color: badge ? getComputedStyle(badge).backgroundColor : undefined,
          title: document.title,
          icon: document.querySelector("link[rel=icon]").getAttribute("href"),
          places: [box(button), box(at("title"))],
        };
      });
    const before = new Map();
    for (const ui of names.keys()) before.set(ui, await look(ui));
    const amber = "rgb(136, 77, 6)";
    const gray = "rgb(91, 93, 102)";
    /** Every tab says this and nothing in its header has moved. */
    async function all(text, badge, color) {
      for (const [ui, name] of names) {
        // Inside a project the way back counts what waits elsewhere.
        const label =
          name === "Aeolus" ? text : text.replace("Projects", "Back");
        const title = badge ? `(${badge}) ${name}` : name;
        await ui.page.waitForFunction((t) => document.title === t, title);
        await ui.page.waitForFunction(
          (label) =>
            document.querySelector("[data-testid=projects], [data-testid=back]")
              .ariaLabel === label,
          label,
        );
        assert.deepEqual(await look(ui), {
          label,
          badge,
          color,
          title,
          icon: badge ? "/mark-waiting.svg" : "/mark.svg",
          places: before.get(ui).places,
        });
      }
    }
    await all("Projects");
    const { page, item } = phone;
    // The policy accepts both icons as files of the listener.
    for (const file of ["/mark.svg", "/mark-waiting.svg"])
      assert.equal(
        await page.evaluate(async (file) => {
          const image = new Image();
          image.src = file;
          await image.decode();
          return (await fetch(file)).headers.get("Content-Type");
        }, file),
        "image/svg+xml",
      );

    // A question arrives while each tab shows something else.
    for (const ui of names.keys()) ui.requests.length = 0;
    const cwd = f.dir + "/reader";
    mkdirSync(cwd);
    const { subjectId: reader } = await f.api("projects/create", {
      cwd,
      title: "Reader",
      text: "ask",
    });
    const notice = async (wanted) => {
      const state = await f.until((s) => s.inbox.some(wanted));
      return state.inbox.find(wanted);
    };
    const question = await notice((i) => i.subject === reader);
    await all("Projects, 1 needs you", "1", amber);
    // Nobody asked for the number. It came with the state.
    for (const ui of names.keys())
      assert.deepEqual([...new Set(ui.requests)], ["GET /v1/snapshot"]);
    data.entries(...turn("brief", "seen", "Check the notes", "Checked"));
    data.notice("reply-seen", "brief", "seen");
    await all("Projects, 1 needs you, 1 unread", "2", amber);
    await page.screenshot({ path: screenshots + "/navigation-waiting.png" });

    // The badge is a part of the button and answers like it.
    const { x, y, width, height } = await item("back-badge").boundingBox();
    const [bx, by, bw, bh] = before.get(phone).places[0];
    assert(x >= bx && y >= by && x + width <= bx + bw && y + height <= by + bh);
    await page.touchscreen.tap(x + width / 2, y + height / 2);
    const stands = async (ui, name) => {
      names.set(ui, name);
      before.set(ui, await look(ui));
    };
    await phone.title("Console");
    await stands(phone, "Aeolus");
    await phone.drawer();
    assert.equal(
      await item("group-inbox").getAttribute("aria-label"),
      "Inbox 2",
    );

    // Its answer ends the question. The reply that follows is unread.
    await item("notice-" + question.id).click();
    await item("answer").fill("Both of them");
    await item("answer-send").click();
    await phone.gone("answer");
    const answered = await notice((i) => i.subject === reader && !i.needs);
    await all("Projects, 2 unread", "2", gray);

    // The last known number stays without a connection.
    await page.route("**/v1/snapshot*", (route) => route.abort());
    expected.push("Failed to load resource");
    data.text("reply-seen", "Checked again");
    await item("status").getByText("Offline").waitFor();
    await all("Projects, 2 unread", "2", gray);
    await page.unrouteAll({ behavior: "wait" });
    await item("status").getByText("Offline").waitFor({ state: "detached" });

    // Reading one leaves the other, and reading both leaves nothing.
    await phone.choose("notice-reply-seen");
    await stands(phone, "Field notes · Aeolus");
    await all("Projects, 1 unread", "1", gray);
    await phone.choose("notice-" + answered.id);
    await stands(phone, "Reader · Aeolus");
    await all("Projects");

    // A long list has a short number, and the panel the whole one.
    for (let i = 0; i < 120; i++) data.notice("many" + i, "brief", "many" + i);
    await all("Projects, 120 unread", "99+", gray);
    await wide.item("projects").click();
    await wide.item("projects").waitFor({ state: "detached" });
    assert.equal(await wide.page.title(), "(99+) Aeolus");
    assert.equal(
      await wide.item("group-inbox").getAttribute("aria-label"),
      "Inbox 120",
    );
    await wide.close();

    // Without a state there is no number, before the first one and after the
    // last.
    const plain = async ({ page }) =>
      assert.deepEqual(
        await page.evaluate(() => [
          document.title,
          document.querySelector("link[rel=icon]").getAttribute("href"),
        ]),
        ["Aeolus", "/mark.svg"],
      );
    const gate = Promise.withResolvers();
    await tab.page.route("**/v1/snapshot*", async (route) => {
      await gate.promise;
      await route.continue();
    });
    const asked = tab.page.waitForRequest("**/v1/snapshot*");
    await tab.page.reload();
    await asked;
    await plain(tab);
    gate.resolve();
    await tab.page.waitForFunction(
      () => document.title === "(99+) Release checks · Aeolus",
    );
    await phone.choose("settings-link");
    await item("sign-out").click();
    await item("confirm").click();
    await item("token").waitFor();
    await plain(phone);
    await phone.close();
    ok("a question and unread replies show in every tab until they are done");
  },
};

try {
  const wanted = only?.split(",") ?? Object.keys(cases);
  // The first one measures time and the second fills the inbox of all.
  const alone = ["motion", "waiting"];
  await Promise.all(
    wanted.filter((name) => !alone.includes(name)).map((name) => cases[name]()),
  );
  for (const name of alone) if (wanted.includes(name)) await cases[name]();
  assert.deepEqual(problems, []);
  ok("no violation, warning or error");
} finally {
  await leave(browser);
  served.close();
  await f.close();
}
