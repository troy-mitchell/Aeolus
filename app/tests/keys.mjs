// The keys of the browser client, in the web export of the app against a real
// fixture daemon: moving through messages, folding and opening them, writing,
// the pages, what covers the screen, fields and input methods, and the switch.
// Usage from the checkout root, with the daemon's dependencies installed:
//   CHROME_BIN=/usr/bin/chromium \
//     node app/tests/keys.mjs EXPORT SCREENSHOTS [case,…]
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { shortcuts } from "../../client/keys.js";
import { dark, light } from "../../client/theme.js";
import {
  leave,
  reload,
  settled as shown,
  until,
  wheel,
} from "../../tests/browser-client.mjs";
import { freeAddress } from "../../tests/client-fixture.ts";
import { setup } from "../../tests/fixture.ts";
import { router } from "../../tests/router-fixture.ts";
import { database, long, reply, turn } from "./conversation-data.mjs";
import { serveExport } from "./serve.mjs";

const [dir, screenshots, only] = process.argv.slice(2);
assert(dir && screenshots, "usage: keys.mjs EXPORT SCREENSHOTS");
const listen = await freeAddress();
const fast = await router();
const f = await setup({
  models: fast.models,
  web: { enabled: true, listen },
  architect: { adapter: "claude", enabled: ["claude"] },
});
const data = database(f);
long(data, "notes", 60, [57, 58, 59]);
long(data, "other", 90);
data.subject("other", "Release checks");
// A message for the console alone, which leads nowhere.
data.exchange("order", "Which checks are left?", "Only the export.");
const token = readFileSync(f.dir + "/state/web.token", "utf8").trim();
const served = await serveExport(dir, listen);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? "/usr/bin/chromium",
});
const problems = [];
const ok = (text) => console.log("ok " + text);
let count = 0;
const fresh = (name) => name + "-" + ++count;
/** Every action whose key was pressed here and did something. */
const used = new Set();

/** A signed-in client at the console. */
async function client(name, options = {}) {
  const { width = 1440, theme = "light", touch = false } = options;
  const phone = width < 800;
  const context = await browser.newContext({
    viewport: { width, height: phone ? 844 : 852 },
    colorScheme: theme,
    deviceScaleFactor: phone ? 2 : 1,
    hasTouch: touch,
    isMobile: touch,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type()))
      problems.push(`${name}: ${message.text()}`);
  });
  page.on("pageerror", (error) => problems.push(`${name}: ${error.stack}`));
  const posts = [];
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    const path = new URL(request.url()).pathname.slice("/v1/".length);
    posts.push({ path, body: request.postDataJSON() });
  });
  await page.addInitScript(() => {
    if (location.protocol !== "about:")
      localStorage.setItem("aeolus.language", "en");
  });
  const item = (id) => page.getByTestId(id);
  const float = item("float");
  /** The conversation in front. */
  const front = async () => ((await float.count()) ? float : page);
  const ui = {
    page,
    context,
    item,
    posts,
    float,
    of: (id) => float.getByTestId(id),
    rest: (time) => page.waitForTimeout(time),
    async connect() {
      const [host, port] = served.listen.split(":");
      await item("host").fill(host);
      await item("port").fill(port);
      await item("token").fill(token);
      await item("connect").click();
      await item("draft").waitFor();
      await shown(page);
    },
    /** Press a key and tell whether somebody has answered it. */
    async answered(key) {
      // The page listens before the press, however slow it is. A press that it
      // missed would never get an answer.
      await page.evaluate(() => {
        window.answer = new Promise((done) =>
          window.addEventListener(
            "keydown",
            (event) => setTimeout(() => done(event.defaultPrevented)),
            { once: true, capture: true },
          ),
        );
      });
      await page.keyboard.press(key);
      const answer = page.evaluate(() => window.answer);
      const late = ui
        .rest(30000)
        .then(() => Promise.reject(Error("no " + key)));
      return Promise.race([answer, late]);
    },
    /** Press a key that has something to do. */
    async press(name, key) {
      await page.keyboard.press(key ?? keys.get(name));
      used.add(name);
    },
    gone: (id) => item(id).waitFor({ state: "detached" }),
    title: (text) =>
      page.waitForFunction(
        (text) =>
          document.querySelector("[data-testid=title]")?.textContent === text,
        text,
      ),
    async floats(title) {
      await until(
        async () =>
          (await ui.of("float-title").count()) === 1 &&
          (await ui.of("float-title").textContent()) === title,
        title + " floats",
      );
      await ui.of("entries").waitFor();
      await until(
        () =>
          ui.of("entries").evaluate((list) => {
            for (let n = list; n; n = n.parentElement)
              if (getComputedStyle(n).opacity !== "1") return false;
            return true;
          }),
        "the text of " + title,
      );
    },
    async landed() {
      await ui.gone("float");
      await ui.title("Console");
    },
    /** What has the focus: a row by its key, or something with a test ID. */
    focused: () =>
      page.evaluate(() => {
        const at = document.activeElement;
        return at.dataset.row ?? at.closest("[data-testid]")?.dataset.testid;
      }),
    /** This has the focus, or gets it soon. */
    async on(id) {
      let now;
      const there = async () => (now = await ui.focused()) === id;
      await until(there, "the focus on " + id).catch((error) => {
        throw Error(`${error.message}, which is on ${now}`);
      });
    },
    /**
     * Press a key until the focus is where it is wanted. The focus can move
     * with a later frame. A press before that would lead past it, and from the
     * end of the list no other one leads back.
     */
    async reach(key, wanted) {
      const there = typeof wanted === "string" ? (id) => id === wanted : wanted;
      for (let id; !there((id = await ui.focused()));) {
        await page.keyboard.press(key);
        await until(
          async () => (await ui.focused()) !== id,
          `a step with ${key} from ${id} to ${wanted}`,
        );
      }
    },
    /** The rows of the list in front, once it stands still. */
    async rows() {
      await ui.still();
      return (await front())
        .getByTestId("entries")
        .first()
        .evaluate((list) =>
          [...list.querySelectorAll("[data-row]")].map((row) => {
            const { top, height } = row.getBoundingClientRect();
            return {
              key: row.dataset.row,
              top: Math.round(top - list.getBoundingClientRect().top),
              height,
              // Without the room below it.
              text: height - parseFloat(getComputedStyle(row).paddingBottom),
              focused: row === document.activeElement,
            };
          }),
        );
    },
    /** The list in front has not moved for some frames. */
    async still() {
      await (
        await front()
      )
        .getByTestId("entries")
        .first()
        .evaluate(async (list) => {
          const end = performance.now() + 30000;
          let last;
          for (let same = 0; same < 6;) {
            if (performance.now() > end) throw Error("It moves on: " + last);
            await new Promise(requestAnimationFrame);
            const now =
              list.scrollTop +
              " " +
              list.scrollHeight +
              " " +
              document.activeElement.dataset.row;
            same = now === last ? same + 1 : 0;
            last = now;
          }
        });
    },
    place: async () =>
      (await front())
        .getByTestId("entries")
        .first()
        .evaluate((list) => ({
          top: list.scrollTop,
          left: list.scrollHeight - list.clientHeight - list.scrollTop,
        })),
    /** The focus stands on this row, at the upper edge or as near as it gets. */
    async at(key) {
      await until(
        async () => (await ui.focused()) === key,
        `the focus on ${key}, not on ${await ui.focused()}`,
      );
      // The list moves with the next frame, which can be late.
      let where;
      await until(async () => {
        const row = (await ui.rows()).find((row) => row.key === key);
        const { left } = await ui.place();
        where = `it begins ${row?.top} below the edge, ${left} above the end`;
        return (
          row?.focused && (Math.abs(row.top) <= 1 || (left <= 1 && row.top > 0))
        );
      }, key + " at its place").catch((error) => {
        throw Error(`${error.message}, but ${where}`);
      });
      assert(await ui.framed(), key + " has a visible focus");
    },
    /** Whether the focus on a message can be seen. */
    framed: () =>
      page.evaluate(() => {
        const row = document.activeElement;
        if (!row.dataset.row || !row.matches(":focus-visible")) return false;
        const { borderLeftWidth, content } = getComputedStyle(
          row.lastElementChild,
          "::after",
        );
        return borderLeftWidth === "2px" && content !== "none";
      }),
    async wheel(by) {
      await wheel(page, (await front()).getByTestId("entries").first(), by);
      await ui.still();
    },
    /** Open a project from the console in full. */
    async full(id, title) {
      await page.keyboard.press("Control+k");
      await item("search").fill(title);
      await item("result-subject-" + id).click();
      await ui.floats(title);
      await item("expand").click();
      await ui.title(title);
      await ui.gone("float");
      await shown(page);
    },
    actions: () =>
      page.evaluateHandle(() => {
        const node = document.getElementById("root").firstElementChild;
        const key = Object.keys(node).find((k) => k.startsWith("__reactFiber"));
        for (let fiber = node[key]; fiber; fiber = fiber.return) {
          const { actions } = fiber.memoizedProps?.value ?? {};
          if (actions) return actions;
        }
      }),
    async knows(id) {
      const actions = await ui.actions();
      await until(
        () =>
          actions.evaluate((actions, id) => {
            const { subjects, entries, runs } = actions.state();
            return [...subjects, ...entries, ...runs].some((x) => x.id === id);
          }, id),
        id,
      );
    },
    shot: (part) =>
      page.screenshot({ path: `${screenshots}/keys-${name}-${part}.png` }),
    async end() {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await context.close();
    },
  };
  await page.goto("http://" + served.listen);
  await ui.connect();
  return ui;
}
const keys = new Map(
  shortcuts(true).flatMap(({ rows }) =>
    rows.map(({ name, key }) => [name, key.replace("Ctrl", "Control")]),
  ),
);

/** A new directory for a project. */
function project() {
  const cwd = f.dir + "/" + fresh("project");
  mkdirSync(cwd);
  return cwd;
}
/** A project with a turn that ends when it is stopped. */
async function busy() {
  const { subjectId: id } = await f.api("projects/create", {
    cwd: project(),
    title: "Working",
    text: "Check the parser",
  });
  await f.until((s) =>
    s.runs.some((r) => r.subject === id && r.status === "completed"),
  );
  await f.api(`subjects/${id}/send`, { text: "block" });
  const { runs } = await f.until((s) =>
    s.runs.some((r) => r.subject === id && r.status === "running"),
  );
  return runs.find((r) => r.subject === id && r.status === "running");
}
/** The architect of the fixture gives each project this name. */
const named = "Inspect project";
async function stop({ id, subject }) {
  const run = (await f.api()).runs.find((r) => r.id === id);
  await f.api(`runs/${id}/cancel`, {
    expectedAttempt: run.attempt,
    expectedStatus: "running",
  });
  await f.until((s) => s.runs.find((r) => r.id === id).status !== "running");
  return subject;
}

const cases = {
  /** One message after the other, in full and above the console. */
  async messages() {
    for (const [width, floating] of [
      [390, true],
      [1440, false],
      [1440, true],
    ]) {
      const ui = await client(`messages-${width}-${floating}`, { width });
      const { page, item } = ui;
      if (floating) {
        await item("open-reply-notes59").click();
        await ui.floats("Field notes");
      } else await ui.full("notes", "Field notes");
      const below = await item("entries").first();
      const console = await below.evaluate((list) => list.scrollTop);
      await ui.wheel(1e5);
      // From the end it goes back to the last message, then to the others.
      await ui.press("previous");
      await ui.at("reply-notes59");
      await ui.press("previous");
      await ui.at("ask-notes59");
      await ui.press("previous");
      await ui.at("reply-notes58");
      await ui.press("next");
      await ui.at("ask-notes59");
      // Presses that come faster than the frames all count.
      for (let i = 0; i < 9; i++) await page.keyboard.press("k");
      await ui.at("reply-notes54");
      for (let i = 0; i < 4; i++) await page.keyboard.press("j");
      await ui.at("reply-notes56");

      // Within a long message the focus still counts. Out of its sight the
      // upper edge does.
      const { height } = (await ui.rows()).find(({ focused }) => focused);
      await ui.wheel(height / 2);
      await ui.press("next");
      await ui.at("ask-notes57");
      await ui.wheel(-6000);
      const at = (await ui.rows()).findIndex(
        ({ top, height }) => top + height > 1,
      );
      const rows = await ui.rows();
      assert(rows[at].top < -1, "the edge is inside a message");
      await ui.press("previous");
      await ui.at(rows[at].key);
      await ui.wheel(-6000);
      const again = await ui.rows();
      const cut = again.findIndex(({ top, height }) => top + height > 1);
      await ui.press("next");
      await ui.at(again[cut + (again[cut].top < -1 ? 1 : 0)].key);

      // At the last one there is nothing to do, and nobody takes the press.
      await ui.wheel(1e5);
      await ui.press("previous");
      await ui.at("reply-notes59");
      const before = await ui.place();
      assert.equal(await ui.answered("j"), false);
      await ui.at("reply-notes59");
      assert.deepEqual(await ui.place(), before);
      if (floating)
        assert.equal(await below.evaluate((list) => list.scrollTop), console);
      await ui.end();
      ok(
        `${width}${floating ? " floating" : ""}: j and k stop at each message`,
      );
    }
  },

  /** Back through every page, where most rows are not mounted. */
  async pages() {
    const ui = await client("pages");
    const { page, item } = ui;
    await ui.full("other", "Release checks");
    await ui.wheel(1e5);
    const wanted = Array.from({ length: 90 }, (_, i) => [
      "ask-other" + i,
      "reply-other" + i,
    ])
      .flat()
      .reverse();
    await page.evaluate(() => {
      window.seen = [];
      document.addEventListener("focusin", ({ target }) => {
        if (target.dataset.row) window.seen.push(target.dataset.row);
      });
    });
    for (const key of wanted) {
      await page.keyboard.press("k");
      await until(async () => (await ui.focused()) === key, "at " + key);
    }
    assert.deepEqual(await page.evaluate(() => window.seen), wanted);
    await ui.at("ask-other0");
    assert.equal(await item("earlier").count(), 0);
    // All of it cannot be mounted at once.
    assert((await ui.rows()).length < 100);
    const before = await ui.place();
    await page.keyboard.press("k");
    await ui.rest(200);
    assert.deepEqual(await ui.place(), before);
    // Several at once go to rows that nobody has drawn yet.
    for (let i = 0; i < 60; i++) await page.keyboard.press("j");
    await ui.at("ask-other30");
    await ui.end();
    ok("k pages back to the first message and stops at every one");
  },

  /** A held key moves with the frames and ends with the finger. */
  async held() {
    for (const rate of [1, 6]) {
      const ui = await client("held-" + rate);
      const { page, context } = ui;
      await ui.full("notes", "Field notes");
      await ui.wheel(1e5);
      await ui.press("previous");
      await ui.at("reply-notes59");
      const cdp = await context.newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
      await page.evaluate(() => {
        window.seen = [];
        window.painted = [];
        let frame = 0;
        const next = () => {
          frame++;
          requestAnimationFrame(next);
        };
        next();
        document.addEventListener("focusin", ({ target }) => {
          if (!target.dataset.row) return;
          window.seen.push(target.dataset.row);
          window.painted.push(frame);
        });
        document.addEventListener("keyup", () => {
          window.released = window.seen.length;
        });
      });
      const press = (type, autoRepeat) =>
        cdp.send("Input.dispatchKeyEvent", {
          type,
          key: "k",
          code: "KeyK",
          text: type === "keyDown" ? "k" : undefined,
          windowsVirtualKeyCode: 75,
          autoRepeat,
        });
      const sent = [press("keyDown", false)];
      const steps = () => page.evaluate(() => window.seen.length);
      // A finger holds the key until something moves, however slow it is.
      for (let i = 0; i < 30 || (i < 300 && (await steps()) < 2); i++) {
        await ui.rest(20);
        sent.push(press("keyDown", true));
      }
      sent.push(press("keyUp", false));
      await Promise.all(sent);
      await ui.still();
      const { seen, released, painted } = await page.evaluate(() => ({
        seen: window.seen,
        released: window.released,
        painted: window.painted,
      }));
      assert(seen.length > 1, "it repeats");
      // Nobody would see a step that shares its frame with the next one.
      assert.equal(new Set(painted).size, seen.length, painted.join());
      assert(
        seen.length - released <= 1,
        `${seen.length - released} steps after the key was let go`,
      );
      await ui.at(seen.at(-1));
      await ui.end();
      ok(`held at 1/${rate} of the speed: ${seen.length} steps, none too many`);
    }
  },

  /** A folded turn is one stop. It folds, unfolds and opens. */
  async turns() {
    const run = await busy();
    for (const width of [390, 1440]) {
      const ui = await client("turns-" + width, { width });
      const { page, item, float } = ui;
      const list = item("entries").first();
      // Only the second line of a folded turn has something to press.
      const folded = (id, yes) =>
        until(
          async () => (await item("open-reply-" + id).count()) === +yes,
          id + (yes ? " folded" : " unfolded"),
        );
      await ui.wheel(1e5);
      const card = "progress:" + run.id;
      // The turn at work is folded, too. Its request has a key of its own.
      const rows = (await ui.rows()).map(({ key }) => key);
      assert.equal(rows.at(-1), card);
      const [idle, , task] = rows.slice(-4);

      // In a window of this height a step to the stop before the last one ends
      // shortly above the end. The next one still goes the rest of the way.
      const size = page.viewportSize();
      const above = async () =>
        -(await ui.rows()).find(({ key }) => key === idle).top;
      for (let { height } = size, i = 0; i < 5; i++) {
        height += Math.round((await above()) - 14);
        await page.setViewportSize({ width, height });
        await ui.wheel(1e5);
      }
      for (const key of [task, idle]) {
        await page.keyboard.press("k");
        await ui.at(key);
      }
      const { left } = await ui.place();
      assert(left > 1 && left < 60, left + " above the end");
      await page.keyboard.press("j");
      await ui.at(task);
      await page.setViewportSize(size);
      await page.evaluate(() => document.activeElement.blur());
      await ui.wheel(1e5);

      // The keys stop at messages and at nothing else. A folded turn has two
      // rows and is one stop.
      const stops = [];
      for (;;) {
        await page.keyboard.press("k");
        await ui.still();
        const now = await ui.focused();
        if (now === stops[0]) break;
        await ui.at(now);
        stops.unshift(now);
      }
      assert.deepEqual(stops, [
        "ask-notes57",
        "ask-notes58",
        "ask-notes59",
        "ask-order",
        "answer:order",
        idle,
        task,
      ]);

      // The frame goes around both lines of a folded turn.
      await ui.reach("j", "ask-notes58");
      await ui.at("ask-notes58");
      const lines = await page.evaluate(() => {
        const [a, b] = [
          document.activeElement,
          document.activeElement.nextElementSibling,
        ].map((row) => {
          const line = getComputedStyle(row.lastElementChild, "::after");
          return [line.borderTopWidth, line.borderBottomWidth];
        });
        return [a, b];
      });
      assert.deepEqual(lines, [
        ["2px", "0px"],
        ["0px", "2px"],
      ]);
      await ui.shot("folded");

      // It opens at its reply, as a press on that line does.
      const before = await list.evaluate((n) => n.scrollTop);
      await ui.press("open");
      await ui.floats("Field notes");
      await ui.of("highlight").waitFor();
      await ui.of("entry-reply-notes58").waitFor();
      await page.keyboard.press("Escape");
      await ui.landed();
      assert.equal(await ui.focused(), "ask-notes58");
      assert(await ui.framed());
      assert.equal(await list.evaluate((n) => n.scrollTop), before);

      // The same key unfolds and folds it, and the focus stays.
      const top = async () =>
        (await ui.rows()).find(({ key }) => key === "ask-notes58").top;
      const place = await top();
      await ui.press("fold");
      await folded("notes58", false);
      assert.equal(await ui.focused(), "ask-notes58");
      assert(Math.abs((await top()) - place) <= 1);
      await ui.press("next");
      await ui.at("reply-notes58");
      await ui.shot("unfolded");
      // A message of an unfolded turn opens there, too.
      await ui.press("open");
      await ui.floats("Field notes");
      await ui.of("highlight").waitFor();
      await page.keyboard.press("Escape");
      await ui.landed();
      assert.equal(await ui.focused(), "reply-notes58");
      // Its request has left the screen. Folding goes back there.
      const reply = (await ui.rows()).find(({ focused }) => focused);
      await ui.wheel(reply.height / 2);
      assert((await top()) < -1);
      await ui.press("fold");
      await folded("notes58", true);
      await until(
        async () => (await ui.focused()) === "ask-notes58",
        "the focus on what is left",
      );
      // The list becomes shorter a moment later.
      await until(async () => {
        const [now, { left }] = [await top(), await ui.place()];
        return Math.abs(now) <= 1 || (left <= 1 && now > 0);
      }, "the folded turn as near to the edge as it gets");

      // Without a focus it is the turn at the upper edge, and the next press
      // means the same turn.
      await ui.wheel(-1e5);
      await page.evaluate(() => document.activeElement.blur());
      const edge = (await ui.rows()).find(
        ({ top, height }) => top + height > 1,
      );
      assert.equal(edge.key, "ask-notes57");
      await ui.press("fold");
      await folded("notes57", false);
      await ui.press("fold");
      await folded("notes57", true);
      // Two at once change nothing in the end.
      await page.keyboard.press("z");
      await page.keyboard.press("z");
      await ui.rest(300);
      await folded("notes57", true);
      // The field gets the focus before the turn is unfolded, and keeps it.
      for (const key of "zji") await page.keyboard.press(key);
      await folded("notes57", false);
      await ui.still();
      await ui.rest(300);
      await ui.on("draft");
      await page.keyboard.press("Escape");
      await page.keyboard.press("z");
      await folded("notes57", true);

      // A turn at work opens its project. Unfolded it is its card that does,
      // and there the card opens its details.
      await ui.reach("j", task);
      await ui.at(task);
      await ui.press("open");
      await ui.floats(named);
      await page.keyboard.press("Escape");
      await ui.landed();
      // The next key can come before the turn is unfolded.
      await page.keyboard.press("z");
      await page.keyboard.press("j");
      await ui.at(card);
      await ui.press("open");
      await ui.floats(named);
      await ui.wheel(1e5);
      await ui.press("previous");
      await until(
        async () => (await ui.focused()) === card,
        "the card in its project",
      );
      await ui.press("open");
      await item("attempt").waitFor();
      await page.keyboard.press("Escape");
      await ui.gone("attempt");
      assert.equal(await ui.focused(), card);
      await page.keyboard.press("Escape");
      await ui.landed();
      assert.equal(await ui.focused(), card);
      await ui.press("fold");
      await until(async () => (await ui.focused()) === task, "folded again");

      // A message for the console alone leads nowhere.
      await ui.reach("k", "ask-order");
      await ui.still();
      await page.keyboard.press("Enter");
      await ui.rest(200);
      assert.equal(await float.count(), 0);
      await ui.end();
      ok(width + ": a folded turn is one stop that folds, unfolds and opens");
    }
    await stop(run);
  },

  /** The topmost layer has the keys, and nothing happens below it. */
  async layers() {
    const { subjectId: asks } = await f.api("projects/create", {
      cwd: project(),
      title: "Asking",
      text: "ask",
    });
    const { inbox } = await f.until((s) =>
      s.inbox.some((i) => i.subject === asks && i.questionId),
    );
    const { id: question } = inbox.find((i) => i.subject === asks);
    for (const width of [390, 1440]) {
      const phone = width < 800;
      const ui = await client("layers-" + width, { width });
      const { page, item, float } = ui;
      const list = item("entries").first();
      const scrolled = () => list.evaluate((n) => n.scrollTop);
      /** Every single key does nothing here, and the browser gets it. */
      const quiet = async (label, except = []) => {
        const sheets = () => page.locator("[role=dialog]").count();
        const now = async () => [
          (await list.count()) && (await scrolled()),
          await ui.focused(),
          await sheets(),
          await item("title").textContent(),
        ];
        const before = await now();
        await page.evaluate(() => {
          window.left = [];
          const seen = (event) => {
            window.left.push(event.key);
            // What closes a sheet and presses a button is not asked here.
            event.preventDefault();
          };
          window.addEventListener("keydown", seen);
          window.leave = () => window.removeEventListener("keydown", seen);
        });
        const all = [..."jkzinue?"].filter((key) => !except.includes(key));
        for (const key of all) await page.keyboard.press(key);
        await ui.rest(250);
        assert.deepEqual(await page.evaluate(() => window.left), all, label);
        await page.evaluate(() => window.leave());
        assert.deepEqual(await now(), before, label);
      };

      // From the console: each sheet takes the keys, and gives the focus back.
      await ui.wheel(1e5);
      await ui.press("previous");
      const here = await ui.focused();
      for (const [name, there] of [
        ["usage", "usage"],
        ["keys", "key-next"],
      ]) {
        await ui.press(name);
        await item(there).waitFor();
        await quiet("below " + name);
        await page.keyboard.press("Escape");
        await ui.gone(there);
        assert.equal(await ui.focused(), here);
        assert(await ui.framed());
      }
      await ui.press("search");
      await item("search").waitFor();
      await page.keyboard.type("junizek?");
      assert.equal(await item("search").inputValue(), "junizek?");
      await page.keyboard.press("Control+k");
      await page.keyboard.press("Escape");
      await ui.gone("search");
      assert.equal(await ui.focused(), here);

      // The inbox is a page. Its key does nothing there, and the keys of a
      // conversation have none to work on.
      await ui.press("inbox");
      await item("inbox").waitFor();
      await ui.title("Inbox");
      await quiet("in the inbox", [..."ue?"]);
      await page.keyboard.press("u");
      await item("usage").waitFor();
      await page.keyboard.press("Escape");
      await ui.gone("usage");

      // A question covers everything, too.
      await item("item-" + question).click();
      await item("answer-send").waitFor();
      await quiet("below a question");
      await page.keyboard.press("Escape");
      await ui.gone("answer-send");

      // The list of projects has the focus on the open page.
      await ui.press("projects");
      await until(
        async () => (await ui.focused()) === "group-inbox",
        "the inbox in the list",
      );
      if (phone) {
        // The list has some of them itself.
        await quiet("below the drawer", [..."jknue?"]);
        await page.keyboard.press("n");
        await item("panel-left").waitFor({ state: "hidden" });
        await ui.title("Inbox");
        await page.keyboard.press("e");
        await until(
          async () => (await ui.focused()) === "group-inbox",
          "the inbox in the list again",
        );
      }
      await item("main-link").click();
      await ui.title("Console");
      if (!phone) {
        // A hidden panel appears first.
        await item("hide-projects").click();
        await item("panel-left").waitFor({ state: "hidden" });
        await page.keyboard.press("e");
        await until(
          async () => (await ui.focused()) === "main-link",
          "the console in the list",
        );
        await item("panel-left").waitFor();
      }

      // Above the console a project has the keys.
      await ui.wheel(-1e5);
      const below = await scrolled();
      await item("open-reply-notes59").click();
      await ui.floats("Field notes");
      await ui.wheel(1e5);
      await ui.press("previous");
      await ui.at("reply-notes59");
      assert.equal(await float.locator(":focus").count(), 1);
      for (const [name, there] of [
        ["usage", "usage"],
        ["keys", "key-next"],
        ["search", "search"],
      ]) {
        await ui.press(name);
        await item(there).waitFor();
        if (name !== "search") await quiet(name + " above a project");
        await page.keyboard.press("Escape");
        await ui.gone(there);
        await ui.floats("Field notes");
        assert.equal(await ui.focused(), "reply-notes59");
      }
      assert.equal(await scrolled(), below);
      // The list is below it, so it goes.
      await ui.press("projects");
      await ui.gone("float");
      await until(
        async () => (await ui.focused()) === "main-link",
        "the list without the project",
      );
      if (phone) await page.keyboard.press("Escape");
      await ui.title("Console");
      await item("open-reply-notes59").click();
      await ui.floats("Field notes");
      await ui.press("inbox");
      await ui.gone("float");
      await ui.title("Inbox");
      await ui.end();
      ok(width + ": the topmost layer has the keys");
    }
    // Without anything to show the usage has no key.
    const ui = await client("no-usage");
    await ui.page.route("**/v1/snapshot*", async (route) => {
      const url = route.request().url().split("?")[0];
      const response = await route.fetch({ url });
      const json = await response.json();
      json.state.quotaEnabled = false;
      await route.fulfill({ response, json });
    });
    await ui.page.reload();
    await ui.item("draft").waitFor();
    await ui.title("Console");
    await ui.gone("usage-strip");
    await ui.page.keyboard.press("u");
    await ui.rest(200);
    assert.equal(await ui.item("usage").count(), 0);
    await ui.end();
    ok("without a usage its key does nothing");
  },

  /** The rows of the list of projects, as a drawer and beside the console. */
  async list() {
    for (const width of [390, 1440]) {
      const phone = width < 800;
      const ui = await client("list-" + width, { width });
      const { page, item } = ui;
      const list = item("entries").first();
      const at = ui.on;
      const { answered } = ui;
      // Every project, count, notice and page. On a phone the Console
      // button is in the dock but still starts the list of projects.
      const rows = () =>
        item("panel-left").evaluate((panel) =>
          [...panel.querySelectorAll("button")]
            .map((node) => node.dataset.testid)
            .filter((id) => !/^(hide|search|new|theme|left-)/.test(id)),
        );
      const tabs = () =>
        item("panel-left").evaluate((panel) =>
          [...panel.querySelectorAll("*")]
            .filter((node) => node.tabIndex >= 0)
            .map((node) => node.dataset.testid),
        );

      // One row after the other, to both ends and not beyond.
      await ui.wheel(1e5);
      const place = await list.evaluate((n) => n.scrollTop);
      await page.keyboard.press("e");
      await at("main-link");
      const all = await rows();
      const tabbed = await tabs();
      if (phone) {
        assert.equal(all.at(-1), "main-link");
        all.unshift(all.pop());
      }
      assert.deepEqual(all.slice(0, 4), [
        "main-link",
        "group-inbox",
        "summary-needs",
        "summary-unread",
      ]);
      assert.deepEqual(all.slice(-2), ["usage-link", "settings-link"]);
      assert(all.includes("subject-notes") && all.includes("subject-other"));
      for (const [down, up] of [
        ["j", "k"],
        ["ArrowDown", "ArrowUp"],
      ]) {
        for (const id of all.slice(1)) {
          assert.equal(await answered(down), true);
          await at(id);
        }
        assert.equal(await answered(down), false, "beyond the end");
        await ui.rest(100);
        await at("settings-link");
        for (const id of all.toReversed().slice(1)) {
          await page.keyboard.press(up);
          await at(id);
        }
        assert.equal(await answered(up), false, "before the beginning");
        await at("main-link");
      }
      assert.deepEqual(await tabs(), tabbed);
      assert.equal(await list.evaluate((n) => n.scrollTop), place);
      assert.equal(await page.locator("[data-stop]").count(), 0);
      /** Go down to a row of the list, which has the focus. */
      const down = async (id) => {
        await ui.reach("j", id);
        await at(id);
      };
      /** Mark the message before the one in sight. */
      const mark = async () => {
        const before = await ui.focused();
        await page.keyboard.press("k");
        await until(
          async () => (await ui.focused()) !== before && (await ui.framed()),
          "a marked message",
        );
        return ui.focused();
      };

      // Enter on the open place leads back to its message, and so does Escape.
      await page.keyboard.press("Escape");
      if (phone) await item("panel-left").waitFor({ state: "hidden" });
      const marked = await mark();
      for (const [id, key] of [
        ["main-link", "Enter"],
        ["group-inbox", "Escape"],
      ]) {
        await page.keyboard.press("e");
        await at("main-link");
        await down(id);
        await page.keyboard.press(key);
        if (phone) await item("panel-left").waitFor({ state: "hidden" });
        await at(marked);
        assert(await ui.framed());
      }

      // A project that floats has the keys, and the way back leads to its row.
      await page.keyboard.press("e");
      await at("main-link");
      await down("subject-notes");
      await ui.shot("row");
      await page.keyboard.press("Enter");
      await ui.floats("Field notes");
      await page.keyboard.press("k");
      await ui.at("reply-notes59");
      await page.keyboard.press("Escape");
      await ui.landed();
      if (phone) await page.keyboard.press("e");
      else {
        // The keys go on from there.
        await at("subject-notes");
        await page.keyboard.press("j");
        await at(all[all.indexOf("subject-notes") + 1]);
      }

      // Into the field, which shows no letter.
      await page.keyboard.press("i");
      await at("draft");
      assert.equal(await item("draft").inputValue(), "");
      if (phone) await item("panel-left").waitFor({ state: "hidden" });
      await page.keyboard.press("Escape");
      await at(marked);
      await mark();

      // The arrow keys belong to the browser elsewhere.
      assert.equal(await answered("ArrowUp"), false);
      await page.keyboard.press("i");
      assert.equal(await answered("ArrowUp"), false);
      await page.keyboard.press("Escape");

      if (!phone) {
        // The key for the list shows the focus of a mouse, and the list has the
        // keys again.
        await item("main-link").click();
        await page.keyboard.press("e");
        await at("main-link");
        await page.keyboard.press("j");
        await at("group-inbox");
        await page.keyboard.press("Escape");
        // A mouse leaves the focus on the row without showing it. The next key
        // is for the console that the press has opened.
        await item("main-link").click();
        await at("main-link");
        await page.keyboard.press("k");
        await until(ui.framed, "a message after a press");
        // A page without messages has nowhere to go back to.
        await page.keyboard.press("n");
        await ui.title("Inbox");
        await page.keyboard.press("e");
        await at("group-inbox");
        assert.equal(await answered("Escape"), false);
        assert.equal(await answered("i"), false);
        await at("group-inbox");
        // Without the single keys the arrow keys still work, and only here.
        await page.keyboard.press("k");
        await page.keyboard.press("Enter");
        await ui.title("Console");
        await page.evaluate(() => localStorage.setItem("aeolus.keys", "off"));
        await reload(page);
        await item("draft").waitFor();
        await shown(page);
        await page.evaluate(() => document.activeElement.blur());
        await item("new-project").focus();
        for (const id of ["hide-projects", "search-projects"]) {
          await page.keyboard.press("Tab");
          await ui.on(id);
        }
        await page.keyboard.press("Tab");
        await at("main-link");
        for (const key of "jk") assert.equal(await answered(key), false);
        await page.keyboard.press("ArrowDown");
        await at("group-inbox");
        assert.equal(await answered("Escape"), false);
        await at("group-inbox");
      }
      await ui.end();
      ok(width + ": j, k and the arrow keys move through the projects");
    }
  },

  /** What a row has opened gets the keys, and a screen reader hears of it. */
  async opening() {
    for (const width of [390, 1440]) {
      const phone = width < 800;
      const ui = await client("opening-" + width, { width });
      const { page, item } = ui;
      /** Open the list and go to a row, from the row of the open place. */
      const choose = async (from, id) => {
        await page.keyboard.press("e");
        await ui.on(from);
        const below =
          from === "main-link" ||
          (id !== "main-link" &&
            (await item(id).evaluate(
              (row) =>
                document.activeElement.getBoundingClientRect().top <
                row.getBoundingClientRect().top,
            )));
        for (let i = 0; i < 40 && (await ui.focused()) !== id; i++)
          await page.keyboard.press(below ? "j" : "k");
        await ui.on(id);
      };
      const nowhere = () =>
        until(
          () => page.evaluate(() => document.activeElement === document.body),
          "a focus on nothing",
        );
      /** What a screen reader hears from now on, and messages with the focus. */
      const listen = () =>
        page.evaluate(() => {
          window.said = [];
          window.passed = [];
          document.addEventListener("focusin", ({ target }) => {
            if (target.dataset.row) window.passed.push(target.dataset.row);
          });
          for (const node of document.querySelectorAll("[aria-live]"))
            new MutationObserver(() => {
              if (!node.closest("[inert]")) window.said.push(node.textContent);
            }).observe(node, {
              subtree: true,
              childList: true,
              characterData: true,
            });
        });
      const enter = async (title) => {
        await listen();
        await page.keyboard.press("Enter");
        await ui.title(title);
        if (phone) await item("panel-left").waitFor({ state: "hidden" });
        const { said, passed } = await page.evaluate(() => {
          const { said, passed } = window;
          return { said, passed };
        });
        // Nor does it hear a message of the place that it leaves.
        if (!phone) assert.deepEqual(passed, []);
        assert(
          said.includes(title),
          `${title} is not in what was said: ${said}`,
        );
      };

      // Inside a project each row takes the place of the one before.
      await ui.full("notes", "Field notes");
      await page.keyboard.press("k");
      await choose("subject-notes", "subject-other");
      await enter("Release checks");
      if (!phone) await nowhere();
      await shown(page);
      await page.keyboard.press("k");
      await ui.at("reply-other89");
      // The open project again. Its message is still in sight.
      await choose("subject-other", "subject-other");
      await page.keyboard.press("Enter");
      await ui.at("reply-other89");

      // A page has no messages, so its keys have nothing to do.
      await choose("subject-other", "group-inbox");
      await enter("Inbox");
      if (!phone) {
        await nowhere();
        for (const key of "jk") {
          await page.keyboard.press(key);
          await nowhere();
        }
        await choose("group-inbox", "group-inbox");
        await page.keyboard.press("Enter");
        await nowhere();
      }
      await choose("group-inbox", "main-link");
      await enter("Console");
      await shown(page);
      await page.keyboard.press("k");
      await until(ui.framed, "a message of the console");

      if (!phone) {
        // A project can go a moment before its row does. The press opens
        // nothing then, and the row keeps the focus.
        const actions = await ui.actions();
        const known = (yes) =>
          actions.evaluate((actions, yes) => {
            const { subjects } = actions.state();
            if (yes) return void subjects.push(window.hidden);
            const at = subjects.findIndex(({ id }) => id === "notes");
            [window.hidden] = subjects.splice(at, 1);
          }, yes);
        await choose("main-link", "subject-notes");
        await known(false);
        await page.keyboard.press("Enter");
        await ui.rest(100);
        await ui.on("subject-notes");
        assert.equal(await ui.float.count(), 0);
        await known(true);
        // The usage is no place. Its row is where the user goes on.
        await choose("main-link", "usage-link");
        await page.keyboard.press("Enter");
        await item("usage").waitFor();
        await page.keyboard.press("Escape");
        await ui.gone("usage");
        await ui.on("usage-link");

        // Without the single keys the tab key goes on from the row.
        await page.evaluate(() => localStorage.setItem("aeolus.keys", "off"));
        await reload(page);
        await item("draft").waitFor();
        await shown(page);
        await item("new-project").focus();
        for (const id of ["hide-projects", "search-projects"]) {
          await page.keyboard.press("Tab");
          await ui.on(id);
        }
        await page.keyboard.press("Tab");
        await page.keyboard.press("Tab");
        await ui.on("group-inbox");
        await enter("Inbox");
        await ui.rest(100);
        await ui.on("group-inbox");
      }
      await ui.end();
      ok(width + ": the keys belong to what a row has opened");
    }
  },

  /** A list of several screens, of which only a part is drawn. */
  async scrolling() {
    const ui = await client("scrolling");
    const { page, item } = ui;
    await page.route("**/v1/snapshot*", async (route) => {
      const url = route.request().url().split("?")[0];
      const response = await route.fetch({ url });
      const json = await response.json();
      for (let i = 0; i < 600; i++)
        json.state.subjects.unshift({
          id: "many" + i,
          title: "Project " + i,
          cwd: "/work/many",
          adapter: "claude",
        });
      await route.fulfill({ response, json });
    });
    await page.reload();
    await item("draft").waitFor();
    await shown(page);
    const panel = item("project-list");
    /** The row with the focus, from the edges of the list. */
    const row = () =>
      panel.evaluate((list) => {
        const { top, bottom } = document.activeElement.getBoundingClientRect();
        const room = list.getBoundingClientRect();
        return {
          id: document.activeElement.dataset.testid,
          above: Math.round(top - room.top),
          below: Math.round(room.bottom - bottom),
        };
      });
    const at = (id) =>
      until(async () => (await row()).id === id, "the focus on " + id);
    await page.keyboard.press("e");
    await at("main-link");
    await ui.reach("j", (id) => id.startsWith("subject-many"));
    // Presses that come faster than the list draws its rows all count.
    const first = Number((await ui.focused()).slice("subject-many".length));
    for (let i = 1; i <= 100; i++) await page.keyboard.press("j");
    await at("subject-many" + (first + 100));
    // It stands at the edge and no further inside.
    assert.equal((await row()).below, 0);
    await page.keyboard.press("k");
    await at("subject-many" + (first + 99));
    const { above, below } = await row();
    assert(above > 200 && below > 0 && below < 60, "nothing moved: " + below);

    // The next step finds its way back from anywhere.
    await panel.hover();
    await until(async () => {
      await page.mouse.wheel(0, 3000);
      return (await row()).above < -9000;
    }, "far away");
    // The wheel can still be turning.
    await panel.evaluate(async (list) => {
      for (let same = 0, last; same < 20; last = list.scrollTop) {
        await new Promise(requestAnimationFrame);
        same = list.scrollTop === last ? same + 1 : 0;
      }
    });
    await page.keyboard.press("j");
    await at("subject-many" + (first + 100));
    const back = await row();
    assert(back.above >= 0 && back.below >= 0, JSON.stringify(back));

    // Held, it takes a step for each painted frame and stops with the key.
    const cdp = await ui.context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
    await page.evaluate(() => {
      window.painted = [];
      let frame = 0;
      const next = () => {
        frame++;
        requestAnimationFrame(next);
      };
      next();
      document.addEventListener("focusin", () => window.painted.push(frame));
    });
    const sent = [];
    const steps = () => page.evaluate(() => window.painted.length);
    // A finger holds the key until the rows move, however slow that is.
    for (let i = 0; i < 40 || (i < 400 && (await steps()) < 3); i++) {
      sent.push(page.keyboard.down("ArrowDown"));
      await ui.rest(10);
    }
    await Promise.all(sent);
    await page.keyboard.up("ArrowDown");
    await ui.rest(400);
    const painted = await page.evaluate(() => window.painted);
    assert(painted.length > 2, "steps while held: " + painted.length);
    assert.equal(new Set(painted).size, painted.length, painted.join());
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });

    // The open project is far below what the list has drawn, or far above.
    const actions = await ui.actions();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 852 });
      // The drawer has a list of its own, which takes the place of this one.
      if (width < 800) await item("panel-left").waitFor({ state: "hidden" });
      for (const id of ["many3", "many590"]) {
        await actions.evaluate((actions, id) => actions.open(id), id);
        await ui.title("Project " + id.slice("many".length));
        await page.keyboard.press("e");
        await at("subject-" + id);
        await ui.rest(300);
        const { above, below, ...now } = await row();
        assert.equal(now.id, "subject-" + id);
        assert(above >= 0 && below >= 0, JSON.stringify({ id, above, below }));
        await page.keyboard.press("j");
        const next = "subject-many" + (Number(id.slice(4)) + 1);
        await at(next);
        await page.keyboard.press("Escape");
        if (width < 800) await item("panel-left").waitFor({ state: "hidden" });
      }
    }
    await ui.end();
    ok("the list draws and shows each row that a key reaches");
  },

  /** The archive folds, and its rows count only while they show. */
  async archive() {
    const [first, second, third] = ["old-1", "old-2", "old-3"];
    for (const id of [first, second, third]) data.subject(id, "Notes " + id);
    await f.api(`subjects/${first}/archive`, {});
    const ui = await client("archive");
    const { page, item } = ui;
    const go = async (id) => {
      for (let i = 0; i < 40 && (await ui.focused()) !== id; i++)
        await page.keyboard.press("j");
      await ui.on(id);
    };
    const press = async (key, id) => {
      await page.keyboard.press(key);
      await ui.on(id);
    };
    const heading = item("group-archived");
    await page.keyboard.press("e");
    await go("group-archived");
    assert.equal(await heading.getAttribute("aria-expanded"), "false");
    // Only the inbox has a key of its own.
    assert.equal(await heading.getAttribute("title"), null);
    await press("j", "usage-link");
    await press("k", "group-archived");
    await press("Enter", "group-archived");
    assert.equal(await heading.getAttribute("aria-expanded"), "true");
    await item("archived-" + first).waitFor();
    await press("j", "archived-" + first);
    await press("j", "usage-link");
    await press("k", "archived-" + first);
    // It opens no conversation, so the row gets the focus back.
    await page.keyboard.press("Enter");
    await page.locator("[role=dialog]").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("[role=dialog]").waitFor({ state: "detached" });
    await ui.on("archived-" + first);

    // Another device archives the project that has the focus.
    await press("k", "group-archived");
    await page.keyboard.press("Escape");
    await page.keyboard.press("e");
    await go("subject-" + second);
    await f.api(`subjects/${second}/archive`, {});
    await ui.on("archived-" + second);
    for (let i = 0; i < 9 && (await ui.focused()) !== "group-archived"; i++)
      await page.keyboard.press("k");
    await press("Enter", "group-archived");
    await ui.gone("archived-" + second);
    await press("j", "usage-link");
    // Folded, the archive has no row for it, so the next one is it.
    await page.keyboard.press("Escape");
    await page.keyboard.press("e");
    await go("subject-" + third);
    await f.api(`subjects/${third}/archive`, {});
    await ui.gone("subject-" + third);
    await until(
      async () => /^(subject-|group-archived)/.test(await ui.focused()),
      "the focus on the row after it",
    );
    await ui.end();
    ok("the keys follow the archive as it folds");
  },

  /** A row that leaves the list while it has the focus. */
  async leaving() {
    const run = await busy();
    data.subject("gone", "Passing thoughts");
    const ui = await client("leaving");
    const { page, item, float } = ui;
    const at = ui.on;
    const framed = () =>
      page.evaluate(() => document.activeElement.matches(":focus-visible"));
    const reach = async (id) => {
      await page.keyboard.press("e");
      await at("main-link");
      for (let i = 0; (await ui.focused()) !== id; i++) {
        assert(i < 60, "no way to " + id);
        await page.keyboard.press("j");
      }
    };
    // A task ends. Its row moves to Idle and keeps the focus. The
    // adjacent notice has a separate key and a separate action.
    const { subject } = run;
    await reach("subject-" + subject);
    await item("subject-" + subject)
      .and(page.getByLabel("Running"))
      .waitFor();
    await stop(run);
    const { inbox } = await f.until((s) =>
      s.inbox.some((i) => i.subject === subject),
    );
    const { id: ended } = inbox.find((i) => i.subject === subject);
    await item("notice-" + ended).waitFor();
    await at("subject-" + subject);
    await page.keyboard.press("j");
    await at("notice-" + ended);
    assert(await framed());

    // An answer arrives. The summary can show it in the inbox too.
    await reach("subject-notes");
    data.notice("reply-notes59", "notes", "notes59");
    await item("notice-reply-notes59").waitFor();
    await at("subject-notes");
    await page.keyboard.press("j");
    await at("notice-reply-notes59");
    assert(await framed());
    await reach("summary-unread");
    await page.keyboard.press("Enter");
    await item("peek-notice-reply-notes59").waitFor();
    await reach("peek-notice-reply-notes59");
    assert(await framed());
    await reach("notice-reply-notes59");
    await f.api("inbox/reply-notes59/read", {});
    await ui.gone("notice-reply-notes59");
    await ui.gone("peek-notice-reply-notes59");
    await at("subject-notes");

    // The project goes: the next row, from which the keys go on.
    await reach("subject-gone");
    const after = await item("subject-gone").evaluate((row) => {
      const all = [...row.closest("#panel-left").querySelectorAll("button")];
      return all[all.indexOf(row) + 1].dataset.testid;
    });
    data.detach("gone");
    await ui.gone("subject-gone");
    await at(after);
    assert(await framed());
    await page.keyboard.press("k");
    await until(
      async () =>
        /^(subject|group|notice|peek|summary)-/.test(await ui.focused()),
      "a row of the list",
    );
    assert.notEqual(await ui.focused(), after);

    // Nobody loses a focus that is elsewhere.
    data.detach("gone", false);
    await item("subject-gone").waitFor();
    await page.keyboard.press("i");
    await at("draft");
    data.detach("gone");
    await ui.gone("subject-gone");
    await ui.rest(200);
    await at("draft");
    assert.equal(await float.count(), 0);
    await ui.end();
    ok("the focus stays in the list when its row leaves");
  },

  /** Into the field and out of it, with a selection and an input method. */
  async writing() {
    const ui = await client("writing");
    const { page, item, of } = ui;
    const cdp = await ui.context.newCDPSession(page);
    /** A key held down for a while. */
    const hold = async (key) => {
      for (let i = 0; i < 5; i++) await page.keyboard.down(key);
      await page.keyboard.up(key);
    };
    await item("open-reply-notes59").click();
    await ui.floats("Field notes");
    const draft = of("draft");
    const typing = () =>
      draft.evaluate((node) => node === document.activeElement);
    const written = () => draft.inputValue();

    // The letter itself is not written, also if it is held.
    await ui.press("write");
    assert(await typing());
    assert.equal(await written(), "");
    await page.keyboard.press("Escape");
    await hold("i");
    assert(await typing());
    assert.equal(await written(), "");
    // In the field every key is text.
    await page.keyboard.type("jkzinue?");
    assert.equal(await written(), "jkzinue?");
    await ui.floats("Field notes");

    // The first Escape leaves the field and keeps the text. Held, it does not
    // close what floats. The next one does.
    await hold("Escape");
    used.add("leave");
    assert(!(await typing()));
    await ui.rest(200);
    await ui.floats("Field notes");
    assert.equal(await written(), "jkzinue?");
    await ui.wheel(1e5);
    await page.keyboard.press("k");
    await ui.at("reply-notes59");
    // From a message in sight it goes back to it.
    await page.keyboard.press("i");
    assert(await typing());
    await page.keyboard.press("Escape");
    await ui.at("reply-notes59");
    // Also in the middle of a step, which does not take the focus back.
    await page.keyboard.press("k");
    await page.keyboard.press("i");
    await ui.still();
    await ui.rest(300);
    assert(await typing(), "the step has taken the focus from the field");
    await page.keyboard.press("Escape");
    await ui.at("ask-notes59");
    await page.keyboard.press("Escape");
    await ui.landed();

    // A selection in the field: as before.
    const open = async () => {
      await item("open-reply-notes59").click();
      await ui.floats("Field notes");
      await draft.click();
    };
    await open();
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Escape");
    await ui.landed();

    // An input method keeps its keys, and Escape ends what it composes.
    await open();
    await draft.fill("");
    const compose = (text) =>
      cdp.send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
    await compose("ni");
    await page.evaluate(() => {
      window.composed = [];
      const seen = ({ key, isComposing }) =>
        window.composed.push([key, isComposing]);
      window.addEventListener("keydown", seen, true);
    });
    await page.keyboard.press("Escape");
    assert.deepEqual(await page.evaluate(() => window.composed), [
      ["Escape", true],
    ]);
    assert(await typing());
    await ui.floats("Field notes");
    await compose("");
    await draft.fill("");
    // The same as browsers report it: while composing, and just after it.
    const send = (init) =>
      page.evaluate((init) => {
        const event = new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          ...init,
        });
        document.activeElement.dispatchEvent(event);
        return event.defaultPrevented;
      }, init);
    assert.equal(await send({ key: "Escape", isComposing: true }), false);
    assert(await typing());
    await page.keyboard.press("Escape");
    assert(!(await typing()));
    const before = await ui.place();
    for (const key of "jkzinue?") {
      assert.equal(await send({ key, isComposing: true }), false);
      assert.equal(await send({ key, keyCode: 229 }), false);
      assert.equal(await send({ key: "Process", keyCode: 229 }), false);
    }
    // A layout without Latin letters has none of these keys.
    for (const key of "олящтгу") assert.equal(await send({ key }), false);
    // Neither do Shift, Alt and the keys of the browser.
    for (const key of "jkzinue") {
      for (const held of ["altKey", "ctrlKey", "metaKey"])
        if (key !== "k" || held === "altKey")
          assert.equal(await send({ key, [held]: true }), false);
      assert.equal(
        await send({ key: key.toUpperCase(), shiftKey: true }),
        false,
      );
    }
    // What another listener has answered already is not done twice.
    await page.evaluate(() => {
      document.addEventListener("keydown", (e) => e.preventDefault(), {
        once: true,
      });
    });
    await ui.rest(200);
    await ui.floats("Field notes");
    assert(!(await typing()));
    assert.deepEqual(await ui.place(), before);
    assert.equal(await page.locator("[role=dialog]").count(), 1);
    await ui.end();
    ok("the field, a selection and an input method keep their keys");
  },

  /** Names, the tab key, a mouse, a selection and what counts as read. */
  async focus() {
    const id = "reads";
    data.subject(id, "Read later");
    const names = Array.from({ length: 12 }, () => fresh("later"));
    data.entries(...turn(id, "first", "The first request", "Fine."));
    const ui = await client("focus");
    const { page, item, posts } = ui;
    await ui.full(id, "Read later");
    await ui.rest(400);
    await item("main-link").click();
    await ui.title("Console");
    data.entries(
      ...names.flatMap((name) =>
        turn(id, name, "Request " + name, reply(name, 3)),
      ),
    );
    for (const name of names) data.notice("reply-" + name, id, name);
    await ui.knows("reply-" + names.at(-1));
    await ui.full(id, "Read later");
    await item("news").waitFor();
    posts.length = 0;

    // Every message is a stop, and the line above the new ones is none.
    const tabs = () =>
      page.evaluate(() =>
        [...document.querySelectorAll("*")]
          .filter((node) => node.tabIndex >= 0 && node.checkVisibility())
          .map((node) => node.dataset.testid ?? node.tagName),
      );
    await page.evaluate(() => {
      window.seen = [];
      document.addEventListener("focusin", ({ target }) => {
        if (target.dataset.row) window.seen.push(target.dataset.row);
      });
    });
    // Whatever stays in sight for a while is read. The clock of the page stands
    // still under the keys, so that a slow machine stops nowhere on the way.
    await page.evaluate(() => {
      const now = performance.now();
      performance.now = () => now;
    });
    await page.keyboard.press("k");
    await page.keyboard.press("j");
    const to = names.slice(0, 9).flatMap((n) => ["ask-" + n, "reply-" + n]);
    const from = await ui.focused();
    for (const _ of to.slice(to.indexOf(from) + 1))
      await page.keyboard.press("j");
    await ui.at(to.at(-1));
    await page.evaluate(() => delete performance.now);
    const seen = await page.evaluate(() => window.seen);
    assert.deepEqual(
      seen.filter((key) => !/^(ask|reply)-/.test(key)),
      [],
    );
    // Only what the reader stops at is read, not what passed the screen.
    const rows = await ui.rows();
    const { height } = await item("entries").first().boundingBox();
    const whole = rows
      .filter(
        (row) =>
          /^reply/.test(row.key) &&
          row.top >= -1 &&
          row.top + row.text <= height,
      )
      .map(({ key }) => `inbox/${key}/read`);
    assert(whole.includes(`inbox/${to.at(-1)}/read`));
    await until(() => posts.length >= whole.length, "the reply is read");
    await ui.rest(500);
    const read = posts.map(({ path }) => path).filter((p) => /read$/.test(p));
    assert.deepEqual(read.toSorted(), whole.toSorted());

    // The message has a name, and its text is not in it.
    const row = page.locator("[data-stop]");
    assert.equal(await row.count(), 1);
    const name = await row.getAttribute("aria-label");
    assert.match(name, /^Claude/);
    assert(!name.includes("begins here"));
    assert.equal(
      await page
        .getByRole("group", { name, exact: true })
        .and(page.locator(":focus"))
        .count(),
      1,
    );
    // The tab key passes it, and goes on from there.
    assert.equal(await row.getAttribute("tabindex"), "-1");
    const tabbed = await tabs();
    await page.keyboard.press("Tab");
    assert(
      await page.evaluate(
        () =>
          !!(
            document
              .querySelector("[data-stop]")
              .compareDocumentPosition(document.activeElement) &
            Node.DOCUMENT_POSITION_FOLLOWING
          ),
      ),
    );

    await row.getByText("begins here").click();
    assert.equal(await row.count(), 0);
    assert.deepEqual(await tabs(), tabbed);

    // The place is that of the reader after a reload, too.
    await page.keyboard.press("k");
    await page.keyboard.press("k");
    const stopped = await ui.focused();
    await ui.at(stopped);
    await ui.rest(600);
    await page.reload();
    await ui.title("Read later");
    await shown(page);
    await ui.rest(300);
    const again = (await ui.rows()).find(({ key }) => key === stopped);
    assert(Math.abs(again.top) <= 1, "at the same message: " + again.top);
    assert.equal(await row.count(), 0);

    // Selected text stays selected while the keys go on.
    await page.keyboard.press("j");
    const next = await ui.focused();
    const line = page
      .locator(`[data-row="${next}"]`)
      .getByText(/Request|begins here/)
      .first();
    const box = await line.boundingBox();
    await page.mouse.move(box.x + 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 90, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    // A press with the mouse ends the mark.
    assert.equal(await row.count(), 0);
    const selected = () => page.evaluate(() => String(getSelection()));
    const text = await selected();
    assert(text.length > 4, text);
    await page.keyboard.press("j");
    await ui.still();
    assert.equal(await selected(), text);
    assert.equal(await row.count(), 1);
    await line.click();
    assert.equal(await row.count(), 0);
    assert.equal(
      await page.evaluate(() => document.activeElement.tagName),
      "BODY",
    );
    await ui.end();
    ok(
      "a marked message has a name, and a press or a passing key changes nothing",
    );
  },

  /** One switch for all keys without Ctrl, and none without a keyboard. */
  async switch() {
    const ui = await client("switch");
    const { page, item } = ui;
    const settings = async () => {
      await item("settings-link").click();
      await ui.title("Settings");
      await item("keys").waitFor();
    };
    /** What the tip beside a resting mouse says. */
    const tips = async (single) => {
      for (const [id, label, key] of [
        ["search-projects", "Search", "Ctrl+K"],
        ["group-inbox", "Inbox", single && "n"],
        ["usage-strip", "Usage", single && "u"],
        ["fold-ask-notes59", "Expand turn", single && "z"],
      ]) {
        const tip = await item(id).first().getAttribute("title");
        assert.equal(/ \((.+)\)$/.exec(tip)?.[1] || false, key || false, tip);
        // The inbox names itself and has a tip only for its key.
        assert(tip?.startsWith(label) ?? id === "group-inbox", tip);
      }
    };
    await tips(true);
    await settings();
    assert.equal(await item("keys").getAttribute("aria-checked"), "true");
    await item("shortcuts").click();
    const listed = () =>
      page
        .locator("[data-testid^=key-]")
        .evaluateAll((all) => all.map((row) => row.dataset.testid.slice(4)));
    await item("key-next").waitFor();
    assert.deepEqual(
      await listed(),
      shortcuts(true).flatMap(({ rows }) => rows.map(({ name }) => name)),
    );
    await page.keyboard.press("Escape");
    await ui.gone("key-next");
    await item("keys").click();
    assert.equal(await item("keys").getAttribute("aria-checked"), "false");
    await item("shortcuts").click();
    await item("key-search").waitFor();
    assert.deepEqual(await listed(), [
      "search",
      "queue",
      "interrupt",
      "answer",
    ]);
    await page.keyboard.press("Escape");
    await ui.gone("key-search");

    // Depending on the earlier reads the console may reopen on its
    // first row, where k has no previous message. Exercise the same
    // movement from the end on both sides of the switch.
    const consoleEnd = async () => {
      await item("main-link").click();
      await ui.title("Console");
      await shown(page);
      await ui.wheel(1e5);
      assert(Math.abs((await ui.place()).left) <= 1);
    };
    const off = async () => {
      await consoleEnd();
      await tips(false);
      const before = [await ui.focused(), (await ui.place()).top];
      for (const key of "jkzinue?") await page.keyboard.press(key);
      await ui.rest(250);
      assert.deepEqual([await ui.focused(), (await ui.place()).top], before);
      await ui.title("Console");
      assert.equal(await page.locator("[role=dialog]").count(), 0);
      await page.keyboard.press("Control+k");
      await item("search").waitFor();
      await page.keyboard.press("Escape");
      await ui.gone("search");
      // Escape closes what floats at once, also from the field.
      await item("open-reply-notes59").click();
      await ui.floats("Field notes");
      await ui.of("draft").click();
      await page.keyboard.press("Escape");
      await ui.landed();
    };
    await off();
    await reload(page);
    await item("draft").waitFor();
    await shown(page);
    await off();
    // It belongs to the browser, like the appearance.
    await settings();
    await item("sign-out").click();
    await item("confirm").click();
    await item("token").waitFor();
    await ui.connect();
    await off();
    await settings();
    await item("keys").click();
    assert.equal(await item("keys").getAttribute("aria-checked"), "true");
    await consoleEnd();
    await tips(true);
    await page.keyboard.press("k");
    await until(ui.framed, "a marked message with the keys on again");
    await ui.end();

    // A phone shows nothing of this until somebody connects a keyboard.
    const phone = await client("touch", { width: 390, touch: true });
    await phone.item("draft").click();
    await phone.page.keyboard.type("jk");
    await phone.item("projects").click();
    const tip = () =>
      phone.item("search-projects").last().getAttribute("title");
    assert.equal(await tip(), "Search");
    await phone.item("settings-link").click();
    await phone.title("Settings");
    assert.equal(await phone.item("keys").count(), 0);
    assert.equal(await phone.item("shortcuts").count(), 0);
    await phone.page.keyboard.press("?");
    await phone.item("key-next").waitFor();
    await phone.page.keyboard.press("Escape");
    await phone.gone("key-next");
    await phone.item("keys").waitFor();
    await phone.page.keyboard.press("e");
    await until(
      async () => (await tip()) === "Search (Ctrl+K)",
      "the key in the tip",
    );
    await phone.end();
    ok("one switch for the single keys, which no phone shows");
  },

  /** Ctrl+Enter in the field of a question. */
  async answers() {
    const { subjectId: asks } = await f.api("projects/create", {
      cwd: project(),
      title: "Asking",
      text: "ask",
    });
    const { inbox } = await f.until((s) =>
      s.inbox.some((i) => i.subject === asks && i.questionId),
    );
    const { id } = inbox.find((i) => i.subject === asks);
    const ui = await client("answers");
    const { page, item, posts } = ui;
    await item("notice-" + id).click();
    const answer = item("answer");
    await answer.click();
    // Nothing to send yet: what the button says.
    await page.keyboard.press("Control+Enter");
    await page.getByRole("alert").waitFor();
    await page.keyboard.type("Both");
    await page.keyboard.press("Enter");
    await page.keyboard.type("of them");
    assert.equal(await answer.inputValue(), "Both\nof them");
    const composing = await answer.evaluate((node) => {
      const event = new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        isComposing: true,
        bubbles: true,
        cancelable: true,
      });
      node.dispatchEvent(event);
      return event.defaultPrevented;
    });
    assert.equal(composing, false);
    await ui.rest(200);
    assert.deepEqual(posts, []);
    await page.keyboard.down("Control");
    for (let i = 0; i < 4; i++) await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await page.keyboard.up("Control");
    used.add("answer");
    await ui.gone("answer");
    const sent = posts.filter(({ path }) => /answer$/.test(path));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].path, `inbox/${id}/answer`);
    assert.match(JSON.stringify(sent[0].body), /Both\\nof them/);
    await ui.end();
    ok("Ctrl+Enter sends an answer once");
  },

  /** Its keys do what the buttons do, also while messages are on their way. */
  async sending() {
    const run = await busy();
    const path = `subjects/${run.subject}/send`;
    const open = async (ui) => {
      await ui.full(run.subject, named);
      await ui.item("mode-queue").waitFor();
    };
    const tips = async (ui) =>
      Promise.all(
        ["mode-queue", "mode-interrupt", "stop"].map((id) =>
          ui.item(id).getAttribute("title"),
        ),
      );
    /** Reach the message on its way and return its row. */
    const pending = async (ui, step = "j") => {
      await ui.page.keyboard.press("Escape");
      await ui.wheel(1e5);
      const own = async () => (await ui.focused())?.startsWith("pending:");
      for (let i = 0; i < 20 && !(await own()); i++) {
        await ui.page.keyboard.press(step);
        await ui.still();
      }
      assert(await own(), "on " + (await ui.focused()));
      return ui.focused();
    };

    const ui = await client("sending");
    const { page, item, posts } = ui;
    const sent = () => posts.filter((post) => post.path === path);
    const draft = item("draft");
    const question = page.getByText(`Stop task “${named}”?`);
    await open(ui);
    // A resting mouse shows the key. The name says nothing of it.
    assert.deepEqual(await tips(ui), [
      "Queue (Ctrl+E)",
      "Interrupt (Ctrl+X)",
      "Stop task (Ctrl+X)",
    ]);
    assert.equal(await item("stop").getAttribute("aria-label"), "Stop task");
    await draft.click();
    await ui.shot("tips");

    // The key sends the same as the button, and the field is empty at once.
    await draft.fill("Look at the export");
    await item("mode-queue").click();
    await draft.fill("Look at the import");
    await ui.press("queue");
    assert.equal(await draft.inputValue(), "");
    await until(() => sent().length === 2, "both are sent");
    const [button, key] = sent().map(({ body }) => {
      const { requestId, text, ...rest } = body;
      return [text, rest];
    });
    assert.equal(key[0], "Look at the import");
    assert.deepEqual(key[1], button[1]);
    assert.equal(key[1].mode, "queue");
    await until(
      async () => !(await page.getByText("Sending…").count()),
      "the daemon has both",
    );

    // While a message is under way there is nothing to stop.
    let passed = Promise.withResolvers();
    await page.route("**/" + path, async (route) => {
      await passed.promise;
      await route.continue();
    });
    await draft.fill("Look at the tests");
    await ui.press("queue");
    await page.getByText("Sending…").waitFor();
    assert.equal(await item("stop").count(), 0);
    await page.keyboard.press("Control+x");
    await ui.rest(150);
    assert.equal(await page.locator("[role=dialog]").count(), 0);
    // The marked message keeps its mark and the focus once the daemon has it.
    await pending(ui);
    passed.resolve();
    await until(
      async () =>
        (await ui.framed()) && !(await ui.focused()).startsWith("pending:"),
      "the focus on the entry",
    );
    const entry = await ui.focused();
    const mark = page.locator("[data-stop]");
    assert.equal(await mark.count(), 1);
    assert.match(
      await mark.innerText(),
      /^You\n\d{2}:\d{2}\nLook at the tests(?:\n|$)/,
    );
    // Also if the user writes the next one by then.
    passed = Promise.withResolvers();
    await page.keyboard.press("i");
    await draft.fill("Look at the notes");
    await page.keyboard.press("Control+e");
    await page.getByText("Sending…").waitFor();
    await pending(ui);
    await page.keyboard.press("i");
    passed.resolve();
    await until(
      async () =>
        !(await mark.getAttribute("data-row"))?.startsWith("pending:"),
      "the mark on the entry",
    );
    await ui.on("draft");
    await page.keyboard.press("Escape");
    assert.match(
      await mark.innerText(),
      /^You\n\d{2}:\d{2}\nLook at the notes(?:\n|$)/,
    );
    await until(ui.framed, "the focus on the message");
    assert.notEqual(await ui.focused(), entry);

    // The empty field stops the turn after a question, as the button does.
    await page.keyboard.press("i");
    await page.keyboard.press("Control+x");
    await question.waitFor();
    await page.keyboard.press("Escape");
    await question.waitFor({ state: "detached" });
    await ui.on("draft");
    await draft.fill("block");
    await ui.press("interrupt");
    await until(() => sent().length === 5, "interrupted");
    assert.equal(sent()[4].body.mode, "interrupt");
    assert.equal(await draft.inputValue(), "");
    await ui.end();
    ok("the keys queue, interrupt and stop as the buttons do");

    // A message waits on the device until the turn begins.
    const waits = await client("sending-waiting");
    await waits.page.route("**/v1/snapshot*", async (route) => {
      const url = route.request().url().replace(/\?.*/, "");
      const response = await route.fetch({ url, maxRetries: 2 });
      const json = await response.json();
      for (const run_ of json.state.runs) {
        if (run_.subject !== run.subject || run_.status !== "running") continue;
        for (const key of ["attempt", "started", "canInterrupt", "activity"])
          delete run_[key];
        Object.assign(run_, { status: "queued", blockedBy: ["another"] });
      }
      await route.fulfill({ response, json }).catch(() => {});
    });
    await waits.page.reload();
    await waits.item("draft").waitFor();
    await shown(waits.page);
    await waits.full(run.subject, named);
    const field = waits.item("draft");
    await field.fill("Look at it again");
    await waits.page.keyboard.press("Enter");
    const note = waits.page.getByText(/^Not sent yet\./);
    await note.waitFor();
    // It does not keep the key from the turn, which waits as well.
    const title = await waits.item("stop").getAttribute("title");
    assert.equal(title, "Stop task (Ctrl+X)");
    await waits.page.keyboard.press("Control+x");
    await waits.page.getByText(`Stop task “${named}”?`).waitFor();
    await waits.page.keyboard.press("Escape");
    await waits.gone("confirm");
    await waits.on("draft");
    // The tab key leads from the message to its button, which gives the text
    // and the focus back to the field.
    // A direct input belongs before the work card and the earlier queued
    // follow-ups, which can fill the viewport. Walk back from the end.
    await pending(waits, "k");
    for (let i = 0; i < 4 && (await waits.focused()) !== "action-edit"; i++)
      await waits.page.keyboard.press("Tab");
    await waits.on("action-edit");
    await waits.page.keyboard.press("Enter");
    await waits.on("draft");
    await note.waitFor({ state: "detached" });
    await waits.page.keyboard.type("jk");
    assert.equal(await field.inputValue(), "Look at it againjk");
    assert(!waits.posts.some((post) => post.path === path));
    await waits.end();
    ok("a waiting message leaves the keys as they are and can be edited");

    // A phone has the buttons without their keys.
    const phone = await client("sending-touch", { width: 390, touch: true });
    await phone.item("projects").click();
    await phone.item("subject-" + run.subject).click();
    await phone.floats(named);
    assert.deepEqual(await tips(phone), [null, null, "Stop task"]);
    await phone.end();
    ok("the tips name the keys where there is a keyboard");
    const { runs } = await f.api();
    const left = runs.find(
      (r) => r.subject === run.subject && r.status === "running",
    );
    if (left) await stop(left);
  },

  /** What a reader sees of it, in both appearances. */
  async look() {
    for (const width of [390, 1440])
      for (const theme of ["light", "dark"]) {
        const ui = await client(`${width}-${theme}`, { width, theme });
        const { page, item } = ui;
        await ui.wheel(1e5);
        // Below it are the turns of the cases before.
        for (let i = 0; (await ui.focused()) !== "ask-notes58"; i++) {
          assert(i < 40, "no way to the folded turn");
          await page.keyboard.press("k");
          await ui.still();
        }
        await ui.at("ask-notes58");
        const frame = await page.evaluate(
          () =>
            getComputedStyle(document.activeElement.lastElementChild, "::after")
              .borderLeftColor,
        );
        const green = (theme === "dark" ? dark : light).green;
        const rgb = green
          .slice(1)
          .match(/../g)
          .map((part) => parseInt(part, 16));
        assert.equal(frame, "rgb(" + rgb.join(", ") + ")");
        await ui.shot("console");
        await ui.full("notes", "Field notes");
        await ui.wheel(1e5);
        for (const _ of "kkk") await page.keyboard.press("k");
        await ui.at("reply-notes58");
        await ui.shot("reply");
        await page.keyboard.press("k");
        await ui.at("ask-notes58");
        await ui.shot("request");
        // Nothing stands out of the window.
        const sideways = () =>
          page.evaluate(
            () => document.documentElement.scrollWidth - window.innerWidth,
          );
        assert.equal(await sideways(), 0);
        await page.keyboard.press("?");
        await item("key-next").waitFor();
        await ui.rest(400);
        await ui.shot("sheet");
        assert.equal(await sideways(), 0);
        // A long chord stays intact and the labels have room to wrap.
        const keys = await page
          .locator("[data-testid^=key-]")
          .evaluateAll((rows) =>
            rows.map((row) => {
              const text = row.firstElementChild.getBoundingClientRect();
              const cap = row.lastElementChild;
              const box = cap.getBoundingClientRect();
              return [
                text.right,
                box.left,
                box.right,
                cap.scrollWidth <= cap.clientWidth + 1,
              ];
            }),
          );
        assert(keys.length > 0);
        for (const [end, start, right, fits] of keys) {
          assert(end < start && right <= width && fits);
          assert(Math.abs(right - keys[0][2]) <= 1, "aligned key caps");
        }
        await page.keyboard.press("Escape");
        await ui.gone("key-next");
        await page.keyboard.press("e");
        await until(
          async () => (await ui.focused()) === "subject-notes",
          "the project in the list",
        );
        await ui.rest(400);
        await ui.shot("projects");
        await item("settings-link").click();
        await item("keys").waitFor();
        await item("keys").scrollIntoViewIfNeeded();
        const link = await item("shortcuts").boundingBox();
        assert(
          link.height >= 44 &&
            link.width >= (await item("keys").boundingBox()).width,
        );
        await ui.rest(400);
        await ui.shot("settings");
        await ui.end();
      }
    ok("pictures in both appearances");
  },
};

try {
  for (const [name, run] of Object.entries(cases))
    if (!only || only.split(",").includes(name)) await run();
  if (!only)
    assert.deepEqual(
      [...keys.keys()].filter((name) => !used.has(name)),
      [],
    );
  assert.deepEqual(problems, []);
  ok("no violation, warning or error");
} catch (error) {
  for (const page of browser.contexts().flatMap((c) => c.pages()))
    await page.screenshot({ path: screenshots + "/failed.png" });
  console.error(problems.join("\n"));
  throw error;
} finally {
  await leave(browser);
  served.close();
  await f.close();
  fast.close();
}
