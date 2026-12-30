// The list of conversations in the web export of the app: projects, their
// order and what a folded one shows. The daemon is played here with invented
// conversations, so that every state is there at once and nothing moves by
// itself. projects.mjs covers the same screens against a real daemon.
// Usage from the checkout root, with the daemon's dependencies installed:
//   (cd app && EXPO_PUBLIC_AEOLUS_ADDRESS=1 node_modules/.bin/expo export \
//     --platform web --output-dir DIR)
//   CHROME_BIN=/usr/bin/chromium \
//     node app/tests/list.mjs DIR SCREENSHOTS [case,…]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { encodeSaved } from "../../client/saved.js";
import {
  leave,
  openDrawer,
  overflowing,
  reload,
  simulate,
  until,
} from "../../tests/browser-client.mjs";
import { serveExport } from "./serve.mjs";

const [dir, screenshots, only] = process.argv.slice(2);
assert(dir && screenshots, "usage: list.mjs EXPORT SCREENSHOTS");
const chinese = JSON.parse(readFileSync("ui/zh-CN.json", "utf8"));
const served = await serveExport(dir);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? "/usr/bin/chromium",
});
const problems = [];
const minute = 60_000;
const work = "/home/demo/projects/";
const general = "/home/demo/.local/share/aeolus/general/";

/** Four projects, two of them with one name, and General. */
function invented(change = {}) {
  const now = Date.now();
  const subject = (id, title, folder, ago, text, change = {}) => ({
    id,
    title,
    adapter: "claude",
    cwd: work + folder,
    key: work + folder,
    last: { at: now - ago * minute, text },
    ...change,
  });
  const free = (day, id, ...rest) => {
    const cwd = `${general}${day}-${id}`;
    const own = { cwd, key: cwd, general: true };
    return { ...subject(id, ...rest), ...own };
  };
  const run = (subject, status, change = {}) => ({
    id: "run-" + subject,
    subject,
    attempt: "one",
    architect: "claude",
    status,
    started: now - 4 * minute,
    text: "Go on",
    ...change,
  });
  return {
    throughSeq: 1,
    language: "en",
    mainstage: true,
    quotaEnabled: false,
    delegationAvailable: true,
    features: {
      subjects: ["configure", "rename", "archive", "restore", "delete"],
      projects: ["general", "directories"],
    },
    profiles: [
      { adapter: "claude", model: "opus", preferred: true, levels: ["low"] },
    ],
    subjects: [
      subject(
        "orders",
        "Duplicate orders after a double click",
        "shop/web",
        95,
        "A double click now creates **one** order",
      ),
      subject("cart", "Cart totals", "shop/web", 3, "All 128 tests pass", {
        delegation: "off",
      }),
      subject("pay", "Payment callbacks", "shop/web", 240, "Two are left"),
      subject("notes", "Release notes", "handbook", 2900, "Draft is ready"),
      subject("rank", "Search ranking", "lab/web", 26, "Ranker B wins"),
      subject("rank-2", "Search ranking", "lab/web", 27, "Ranker A wins"),
      free("2026-03-12", "aaaaaaaa", "Trip", "", 50, "Three trains fit"),
      free("2026-04-02", "bbbbbbbb", "Trip", "", 51, "Hotel is booked"),
      subject("night", "Flaky nightly tests", "pipeline", 1500, "", {
        delegation: "off",
      }),
    ],
    archived: [
      {
        id: "old",
        title: "Old parser",
        cwd: work + "parser",
        key: work + "parser",
        at: now - 9 * 24 * 60 * minute,
        reason: "user",
        lastActivity: now - 12 * 24 * 60 * minute,
      },
    ],
    entries: [],
    timeline: [],
    inputs: [],
    exchanges: [],
    runs: [
      run("pay", "running", {
        activity: {
          current: { tool: "Read", label: "Reading the callback handler" },
        },
      }),
      run("night", "delegated"),
    ],
    inbox: [
      {
        id: "ask",
        source: "run-orders",
        subject: "orders",
        kind: "question",
        needs: true,
        text: "Which orders should I check first?",
        questionId: "q",
        form: { choices: ["New ones", "All"] },
      },
      {
        id: "note",
        source: "run-notes",
        subject: "notes",
        kind: "unread",
        text: "Draft is ready",
      },
    ],
    ...change,
  };
}

/** A signed-in client. `state` is what the daemon has, `publish` announces it. */
async function open(name, options = {}) {
  const {
    width = 390,
    dark = false,
    locale = "en",
    state = invented(),
  } = options;
  const phone = width < 600;
  const context = await browser.newContext({
    viewport: { width, height: phone ? 844 : 900 },
    colorScheme: dark ? "dark" : "light",
    deviceScaleFactor: width < 800 ? 2 : 1,
    hasTouch: width < 800,
    isMobile: width < 800,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("console", (message) => {
    // react-native-web says so of the right button of a mouse.
    if (/^Cannot record touch end without/.test(message.text())) return;
    if (options.loses && /ERR_FAILED$/.test(message.text())) return;
    if (["error", "warning"].includes(message.type()))
      problems.push(`${name}: ${message.text()}`);
  });
  page.on("pageerror", (error) => problems.push(`${name}: ${error.stack}`));
  const [host, port] = served.listen.split(":");
  await page.addInitScript(
    ([token, saved, language]) => {
      sessionStorage.setItem("aeolus.token", token);
      sessionStorage.setItem("aeolus.connections", saved);
      localStorage.setItem("aeolus.language", language);
    },
    ["t", encodeSaved({ host, port: Number(port), token: "t" }), locale],
  );
  const posts = [];
  const ui = {
    page,
    context,
    state,
    posts,
    phone,
    item: (id) => page.getByTestId(id),
    list: page.getByTestId("project-list"),
    t: (key) => (locale === "en" ? key : chinese[key]),
    gone: (id) => page.getByTestId(id).waitFor({ state: "detached" }),
    /** Every heading and row of the list, from top to bottom. */
    rows: () =>
      ui.list.evaluate((list) =>
        [...list.querySelectorAll("button")]
          .map((node) => ({ id: node.dataset.testid, node }))
          .filter(({ id }) => /^(group|subject|archived)-/.test(id))
          .sort(
            (a, b) =>
              a.node.getBoundingClientRect().y -
              b.node.getBoundingClientRect().y,
          )
          .map(({ id }) => id),
      ),
    /** The list draws its last rows a moment later. */
    async stands(wanted) {
      const right = async () => String(await ui.rows()) === String(wanted);
      await until(right, "rows").catch(() => {});
      assert.deepEqual(await ui.rows(), wanted);
    },
    menu: (title) => page.getByRole("dialog", { name: title, exact: true }),
    /** What the menu offers, without the value of a switch. */
    entries: () =>
      page
        .locator('[data-testid^="action-"]')
        .evaluateAll((rows) => rows.map((row) => row.innerText.split("\n")[0])),
    focus: () => page.evaluate(() => document.activeElement?.dataset.testid),
    /** A finger that stays on a row, or moves before it does. */
    async hold(id, dy = 0) {
      const box = await page.getByTestId(id).boundingBox();
      const [x, y] = [box.x + 90, box.y + box.height / 2];
      const client = await context.newCDPSession(page);
      const touch = (type, ...points) =>
        client.send("Input.dispatchTouchEvent", { type, touchPoints: points });
      await touch("touchStart", { x, y });
      for (let i = 1; dy && i <= 8; i++)
        await touch("touchMove", { x, y: y + (dy * i) / 8 });
      await page.waitForTimeout(700);
      await touch("touchEnd");
      await client.detach();
    },
    /**
     * The nodes of the list, and those that were drawn again since the last
     * call. React gives a node other props then, also if nothing changes.
     */
    drawn: () =>
      ui.list.evaluate((list) => {
        const props = (node) =>
          node[Object.keys(node).find((k) => k.startsWith("__reactProps"))];
        const now = [...list.querySelectorAll("[data-testid]")];
        const again = window.drawn_?.filter(
          ([node, old]) => props(node) !== old,
        );
        window.drawn_ = now.map((node) => [node, props(node)]);
        return {
          nodes: now.length,
          again: again?.map(([node]) => node.dataset.testid),
        };
      }),
    async shot(part) {
      assert.deepEqual(await overflowing(page), [], part);
      await page.screenshot({
        path: `${screenshots}/list-${name}-${part}.png`,
      });
    },
    async show() {
      if (width < 800) await openDrawer(page);
      await ui.list.waitFor();
    },
    end: () => context.close(),
  };
  ui.publish = await simulate(page, state, async (path, request) => {
    if (request.method() !== "POST") return options.read?.(path) ?? {};
    posts.push({ path, body: request.postDataJSON() });
    // Without an answer the request is lost.
    const { answer = () => ({}) } = options;
    return answer(path, request.postDataJSON());
  });
  await page.goto("http://" + served.listen);
  await ui.item("status").waitFor();
  await ui.show();
  return ui;
}

const web = "group-" + work + "shop/web";
const lab = "group-" + work + "lab/web";
const book = "group-" + work + "handbook";
const pipe = "group-" + work + "pipeline";
const order = [
  "group-inbox",
  web,
  "subject-orders",
  "subject-pay",
  "subject-cart",
  lab,
  "subject-rank",
  "subject-rank-2",
  pipe,
  "subject-night",
  book,
  "subject-notes",
  "group-general",
  "subject-aaaaaaaa",
  "subject-bbbbbbbb",
  "group-archived",
];

const cases = {
  /** Two lines for each conversation, in line with each other, at every size. */
  async rows() {
    for (const [width, dark, locale] of [
      [390, false, "en"],
      [390, true, "zh-CN"],
      [700, false, "zh-CN"],
      [1440, false, "en"],
      [1440, true, "zh-CN"],
      [820, false, "en"],
    ]) {
      const name = [width, dark ? "dark" : "light", locale].join("-");
      const ui = await open("rows-" + name, { width, dark, locale });
      const { item, t, list } = ui;
      await ui.stands(order);
      await ui.shot("top");
      const text = (id) => item(id).innerText();
      assert.equal(await text(web), "shop/web");
      assert.equal(await text(lab), "lab/web");
      assert.equal(await text("group-general"), t("General"));
      assert.deepEqual((await text("subject-cart")).split("\n"), [
        "Cart totals",
        "3m",
        "All 128 tests pass",
        t("No delegation"),
      ]);
      // A mark stands for the time while there is something to say.
      assert.deepEqual((await text("subject-orders")).split("\n"), [
        "Duplicate orders after a double click",
        "Which orders should I check first?",
        t("Can delegate"),
      ]);
      assert.deepEqual((await text("subject-pay")).split("\n"), [
        "Payment callbacks",
        "Reading the callback handler",
        t("Can delegate"),
      ]);
      assert.deepEqual(
        (await text("subject-night")).split("\n").at(-1),
        t("Finishing jobs"),
      );
      assert.match(await text("subject-rank"), /\brank\b/);
      assert.match(await text("subject-aaaaaaaa"), /03-12/);
      assert.match(
        await item("subject-cart").getAttribute("aria-label"),
        new RegExp(
          `^Cart totals · All 128 tests pass · ${t("No delegation")} · 3m ${t("ago")} · ${work}shop/web$`,
        ),
      );
      // Equal heights, one right edge, and nothing on top of something else.
      const found = await list.evaluate((list) =>
        [...list.querySelectorAll('[data-testid^="subject-"]')].map((row) => {
          const { height, right } = row.getBoundingClientRect();
          const leaves = [...row.querySelectorAll("div, span")].filter(
            (n) => !n.childElementCount && n.textContent,
          );
          const boxes = leaves.map((n) => n.getBoundingClientRect());
          const meets = boxes.some((a, i) =>
            boxes.some(
              (b, j) =>
                i < j &&
                a.left < b.right - 1 &&
                b.left < a.right - 1 &&
                a.top < b.bottom - 1 &&
                b.top < a.bottom - 1,
            ),
          );
          return {
            id: row.dataset.testid,
            height,
            meets,
            wraps: boxes.some((b) => b.height > 24),
            ends: Math.round(right - Math.max(...boxes.map((b) => b.right))),
          };
        }),
      );
      const [first] = found;
      for (const row of found) {
        const { id, ...shape } = row;
        assert.deepEqual(
          shape,
          {
            height: first.height,
            meets: false,
            wraps: false,
            ends: first.ends,
          },
          id,
        );
      }
      assert(first.height >= 44);
      await ui.end();
      console.log("ok rows " + name);
    }
  },

  /** What a model writes moves no row. What waits for the user does. */
  async order() {
    const ui = await open("order", { width: 1440 });
    const { state, publish, item } = ui;
    const find = (id) => state.subjects.find((s) => s.id === id);
    find("notes").last.text = "Another line from the model";
    state.runs[0].activity.current.label = "Writing a test";
    await publish();
    await item("subject-pay").getByText("Writing a test").waitFor();
    await item("subject-notes").getByText("Another line").waitFor();
    await ui.stands(order);
    // The user writes to a project far below, and then something is asked.
    find("notes").last.at = Date.now();
    await publish();
    await until(async () => (await ui.rows())[1] === book, "the last project");
    state.inbox.push({
      ...state.inbox[0],
      id: "ask-2",
      subject: "rank-2",
      questionId: "q2",
    });
    await publish();
    const under = async (heading) => {
      const rows = await ui.rows();
      return rows[rows.indexOf(heading) + 1];
    };
    await until(
      async () => (await under(lab)) === "subject-rank-2",
      "a question",
    );
    await ui.end();
    console.log("ok order");
  },

  /** A folded project keeps to its heading, on this device and until it ends. */
  async fold() {
    for (const width of [390, 1440]) {
      const ui = await open("fold-" + width, { width });
      const { page, item, state, publish } = ui;
      const expanded = (id) => item(id).getAttribute("aria-expanded");
      const without = (...ids) => order.filter((id) => !ids.includes(id));
      const inside = ["subject-orders", "subject-pay", "subject-cart"];
      await ui.stands(order);
      await item(web).click();
      await ui.stands(without(...inside));
      assert.equal(await expanded(web), "false");
      // The question in it matters more than the work.
      assert.equal(await item(web).innerText(), "shop/web\n3");
      const label = () => item(web).getAttribute("aria-label");
      assert.equal(await label(), "shop/web 3 · Needs you");
      await item(book).click();
      await ui.shot("folded");
      // Its question is still one press away.
      await item("summary-needs").click();
      await item("peek-notice-ask").waitFor();
      await item("summary-needs").click();
      await ui.gone("peek-notice-ask");
      state.inbox = [];
      await publish();
      await until(
        async () => (await label()) === "shop/web 3 · Running",
        "the work in it",
      );
      // The heading stands for the conversation that is open below it.
      if (width > 800) {
        await item(web).click();
        await item("subject-cart").click();
        await item("expand").click();
        await ui.gone("float");
        await item(web).click();
        assert.equal(await item(web).getAttribute("aria-current"), "page");
        await item("main-link").click();
      }
      await reload(page);
      await item("status").waitFor();
      await ui.show();
      await ui.stands(without(...inside, "subject-notes"));
      // The project ends and begins again.
      const [notes] = state.subjects.splice(
        state.subjects.findIndex((s) => s.id === "notes"),
        1,
      );
      await publish();
      await ui.gone(book);
      state.subjects.push(notes);
      await publish();
      await ui.stands(without(...inside));
      await item(web).click();
      // Nobody asks any more, so the user's last message counts.
      await ui.stands([
        ...order.slice(0, 2),
        "subject-pay",
        "subject-cart",
        "subject-orders",
        ...order.slice(5),
      ]);
      await ui.end();
      console.log("ok fold " + width);
    }
  },

  /** The number of what works leads to the activity, wherever that is. */
  async running() {
    for (const width of [390, 700, 820, 1440]) {
      const ui = await open("running-" + width, { width });
      const { item, state, publish } = ui;
      const count = item("summary-running");
      assert.equal(await count.getAttribute("aria-label"), "Running 2");
      const pressed = () => count.evaluate((node) => node.matches("button"));
      const { height } = await count.boundingBox();
      if (width === 1440) {
        // It stands beside the list.
        assert.equal(await pressed(), false);
        await item("hide-activity").click();
        await until(pressed, "a way to it");
      }
      await count.click();
      await item("activity-run-pay").waitFor();
      if (width === 1440) await until(async () => !(await pressed()), "beside");
      else if (width < 600) await item("projects").click();
      else {
        await ui.page.keyboard.press("Escape");
        await ui.item("panel-right").waitFor({ state: "hidden" });
      }
      await ui.show();
      state.runs = [];
      await publish();
      await until(
        async () => (await count.getAttribute("aria-label")) === "Running 0",
        "nothing left",
      );
      assert.equal(await pressed(), false);
      assert.equal((await count.boundingBox()).height, height);
      await ui.end();
      console.log("ok running " + width);
    }
  },

  /** A row or a project that moves takes nothing in sight along. */
  async moving() {
    const now = Date.now();
    const state = invented({ runs: [], inbox: [], archived: [] });
    state.subjects = Array.from({ length: 60 }, (_, i) => ({
      id: "many-" + i,
      title: "Conversation " + i,
      adapter: "claude",
      cwd: work + (i < 50 ? "long" : "last"),
      last: { at: now - i * minute, text: "Line " + i },
    }));
    const ui = await open("moving", { state, width: 1440 });
    const { item, list, page, publish } = ui;
    const first = () =>
      list.evaluate((list) => {
        const { top } = list.getBoundingClientRect();
        const row = [
          ...list.querySelectorAll('[data-testid^="subject-"]'),
        ].find((node) => node.getBoundingClientRect().top >= top);
        return [row.dataset.testid, row.getBoundingClientRect().top - top];
      });
    const top = async (id, at) => {
      await until(async () => (await ui.rows())[at] === id, id + " on top");
      await page.waitForTimeout(200);
    };
    for (let i = 0; i < 6; i++) {
      await list.evaluate((node) => node.scrollBy(0, 300));
      await page.waitForTimeout(100);
    }
    const [row, y] = await first();
    const below = "many-" + (Number(row.slice("subject-many-".length)) + 5);
    await item("subject-" + below).focus();
    const run = { id: "run", subject: below, attempt: "a", status: "running" };
    state.runs.push({ ...run, architect: "claude", started: now });
    await publish();
    await top("subject-" + below, 2);
    assert.deepEqual(await first(), [row, y]);
    assert.equal(
      await page.evaluate(() => document.activeElement.dataset.testid),
      "subject-" + below,
    );
    state.subjects[55].last.at = now + minute;
    await publish();
    await top("group-" + work + "last", 1);
    assert.deepEqual(await first(), [row, y]);
    await ui.end();
    console.log("ok moving");
  },

  /** A mouse and a key open the menu of a row, wherever the row stands. */
  async menu() {
    for (const [width, locale, dark] of [
      [1440, "en", false],
      [1440, "zh-CN", true],
      [820, "zh-CN", false],
    ]) {
      const name = "menu-" + [width, locale].join("-");
      const ui = await open(name, { width, locale, dark });
      const { item, page, t, posts } = ui;
      const row = item("subject-orders");
      const more = item("more-subject-orders");
      await row.waitFor();
      assert.equal(await more.count(), 0);
      const { height } = await row.boundingBox();
      await row.hover();
      await more.waitFor();
      // It covers neither the title nor the question beside it.
      const [title, button, mark] = await Promise.all([
        row.getByText("Duplicate orders").boundingBox(),
        more.boundingBox(),
        item("notice-ask").locator("svg").boundingBox(),
      ]);
      assert(title.x + title.width <= button.x + 1, "the title");
      assert(button.x + button.width <= mark.x, "the mark");
      assert.equal((await row.boundingBox()).height, height);
      await ui.shot("hover");
      await more.click();
      const menu = ui.menu("Duplicate orders after a double click");
      await menu.waitFor();
      const { x, y } = await menu.boundingBox();
      assert(Math.abs(x - button.x) <= 1, "beside its button");
      assert(Math.abs(y - button.y - button.height) <= 1, "below its button");
      assert.deepEqual(await ui.entries(), [
        t("Open"),
        t("Rename"),
        t("Delegation on/off"),
        t("Conversation settings"),
        t("New conversation in this project"),
        t("Archive"),
        t("Delete"),
      ]);
      await ui.shot("more");
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });

      // The right button, near the lower edge of the window.
      const last = ui.item("subject-notes");
      await last.scrollIntoViewIfNeeded();
      const box = await last.boundingBox();
      await last.click({ button: "right", position: { x: 40, y: 20 } });
      const other = ui.menu("Release notes");
      await other.waitFor();
      const at = await other.boundingBox();
      assert(Math.abs(at.x - box.x - 40) <= 1, "at the mouse");
      assert(at.y >= 8 && at.y + at.height <= 893, "inside the window");
      assert.equal((await ui.entries())[4], t("Mark as read"));
      await ui.shot("pointer");
      // The right button beside it only closes it.
      await page.mouse.click(width - 30, 890, { button: "right" });
      await other.waitFor({ state: "detached" });

      // The keys: the row, its button, the menu and back to where it was.
      await page.keyboard.press("e");
      for (let i = 0; i < 9 && (await ui.focus()) !== "subject-pay"; i++)
        await page.keyboard.press("j");
      assert.equal(await ui.focus(), "subject-pay");
      await page.keyboard.press("Shift+F10");
      const third = ui.menu("Payment callbacks");
      await third.waitFor();
      assert.equal((await ui.entries())[4], t("Stop"));
      await until(async () => (await ui.focus()) === "action-open", "focus");
      await page.keyboard.press("ArrowDown");
      assert.equal(await ui.focus(), "action-rename");
      await page.keyboard.press("Escape");
      await third.waitFor({ state: "detached" });
      await until(async () => (await ui.focus()) === "subject-pay", "back");
      await page.keyboard.press("Tab");
      assert.equal(await ui.focus(), "more-subject-pay");
      await page.keyboard.press("j");
      assert.equal(await ui.focus(), "subject-cart");
      await item("more-subject-pay").waitFor({ state: "detached" });
      assert.deepEqual(posts, []);
      assert.equal(await item("float").count(), 0);
      await ui.end();
      console.log("ok " + name);
    }
  },

  /** A finger that stays opens the menu, and one that moves only scrolls. */
  async held() {
    for (const [width, locale, dark] of [
      [390, "en", false],
      [390, "zh-CN", true],
      [700, "en", false],
    ]) {
      const name = "held-" + [width, locale].join("-");
      const ui = await open(name, { width, locale, dark });
      const { item, page, t, posts, list } = ui;
      const row = item("subject-cart");
      const menu = ui.menu("Cart totals");
      await row.waitFor();
      const rests = async () => {
        await page.waitForTimeout(300);
        const { nodes, again } = await ui.drawn();
        return nodes > 20 && again?.length === 0;
      };
      await until(rests, "the list at rest");
      await ui.hold("subject-cart");
      await menu.waitFor();
      await page.waitForTimeout(500);
      assert.equal(await menu.count(), 1, "the finger is lifted");
      assert.equal(await item("float").count(), 0, "nothing opens below it");
      assert.equal(await page.evaluate(() => String(getSelection())), "");
      // The row itself shows that it is pressed.
      const { again } = await ui.drawn();
      assert.deepEqual(
        again.filter((id) => id !== "subject-cart"),
        [],
        "the list sleeps",
      );
      assert.deepEqual(await ui.entries(), [
        t("Open"),
        t("Rename"),
        t("Delegation on/off"),
        t("Conversation settings"),
        t("New conversation in this project"),
        t("Archive"),
        t("Delete"),
      ]);
      await ui.shot("sheet");
      const low = await item("action-delete").boundingBox();
      assert(low.height >= 44);
      // Whatever it opens leads back to the list, also in a drawer.
      await item("action-configure").click();
      await item("delegation").waitFor();
      await item("close").last().click();
      await ui.gone("delegation");
      assert(await list.isVisible(), "the list");
      assert.equal(await item("float").count(), 0);
      await ui.hold("subject-cart");
      await item("action-delete").click();
      await item("dismiss").click();
      await ui.gone("dismiss");
      assert(await list.isVisible(), "the list after the question");
      await ui.hold("subject-cart");
      await menu.waitFor();
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
      assert(await list.isVisible(), "the list after the way back");
      // A finger that scrolls, however long it stays on the row afterwards.
      const before = await list.evaluate((node) => node.scrollTop);
      await ui.hold("subject-cart", -90);
      await page.waitForTimeout(400);
      assert((await list.evaluate((node) => node.scrollTop)) > before + 20);
      assert.equal(await menu.count(), 0, "a scroll opens nothing");
      assert.equal(await item("float").count(), 0);
      assert.deepEqual(posts, []);
      // An archived one says what is known of it.
      await item("group-archived").scrollIntoViewIfNeeded();
      await item("group-archived").click();
      await item("archived-old").scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      await ui.hold("archived-old");
      await item("restore").waitFor();
      await item("close").last().click();
      await ui.gone("restore");
      await row.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      await row.click();
      await item("float").waitFor();
      await ui.end();
      console.log("ok " + name);
    }
  },

  /** The row can move, change or go while its menu is open. */
  async changes() {
    let gate;
    let refuse;
    const answers = {};
    const ui = await open("changes", {
      width: 1440,
      async answer(path) {
        await gate;
        const [, id] = /^inbox\/(.+)\/read$/.exec(path) ?? [];
        if (id && refuse !== id) {
          ui.state.inbox = ui.state.inbox.filter((n) => n.id !== id);
          setTimeout(ui.publish);
        }
        return answers[path]?.() ?? { throughSeq: ui.state.throughSeq + 1 };
      },
    });
    const { item, page, posts, publish, state } = ui;
    const find = (id) => state.subjects.find((s) => s.id === id);
    const menu = async (id) => {
      await item("subject-" + id).click({ button: "right" });
      await item("action-open").waitFor();
    };
    const toast = (text) => page.getByText(text).last().waitFor();
    const value = () => item("action-delegation").innerText();
    const closed = () => ui.gone("action-open");

    // It moves, and the menu still belongs to the same conversation.
    await menu("cart");
    find("cart").last.at = Date.now() + minute;
    state.subjects.splice(state.subjects.indexOf(find("orders")), 1);
    state.inbox = state.inbox.filter((n) => n.subject !== "orders");
    await publish();
    await ui.gone("subject-orders");

    // A switch on its way is one request for the menu and the settings.
    let release;
    gate = new Promise((done) => (release = done));
    assert.equal(await value(), "Delegation on/off\nOff");
    await item("action-delegation").click();
    await until(async () => /Saving…$/.test(await value()), "saving");
    await item("action-delegation").click({ force: true });
    await item("action-configure").click();
    await item("delegation").waitFor();
    assert.match(await ui.menu("Conversation settings").innerText(), /Saving…/);
    await item("delegation").click({ force: true });
    await page.keyboard.press("Escape");
    await ui.gone("delegation");
    await menu("cart");
    assert.match(await value(), /Saving…$/);
    assert.deepEqual(
      posts.map(({ path, body }) => [path, body.delegation]),
      [["subjects/cart/configure", "inherit"]],
    );
    delete find("cart").delegation;
    release();
    gate = undefined;
    await page.waitForTimeout(100);
    // The daemon has said yes, and the list does not show it yet.
    assert.match(await value(), /Saving…$/);
    await publish();
    await until(async () => /On$/.test(await value()), "the new value");
    await item("subject-cart").getByTestId("on-mark").waitFor();
    await page.keyboard.press("Escape");
    await closed();
    posts.length = 0;

    // Both replies are read, one after the other, and a decision is not.
    state.inbox = ["a", "b", "c"].map((id) => ({
      id,
      source: "run-notes",
      subject: "notes",
      kind: id === "c" ? "question" : "unread",
      text: id,
      ...(id === "c" && { needs: true }),
    }));
    await publish();
    await item("notice-c").waitFor();
    await menu("notes");
    await item("action-read").click();
    await closed();
    await until(() => posts.length === 2 && state.inbox.length === 1, "read");
    assert.deepEqual(
      posts.map(({ path }) => path),
      ["inbox/a/read", "inbox/b/read"],
    );
    await menu("notes");
    assert.equal(await item("action-read").count(), 0);
    await page.keyboard.press("Escape");
    await closed();
    posts.length = 0;

    // The turn that the question was about, although another one runs by then.
    await menu("pay");
    await item("action-stop").click();
    await item("confirm").waitFor();
    state.runs[0].attempt = "two";
    await publish();
    await item("confirm").click();
    await until(() => posts.length === 1, "stopped");
    assert.deepEqual(
      [posts[0].path, posts[0].body.expectedAttempt],
      ["runs/run-pay/cancel", "one"],
    );
    await ui.gone("confirm");
    await menu("pay");
    state.runs = state.runs.filter((run) => run.subject !== "pay");
    await publish();
    await ui.gone("action-stop");

    // It ends while its menu is open, and nothing is sent for it.
    posts.length = 0;
    state.subjects.splice(state.subjects.indexOf(find("pay")), 1);
    await publish();
    await toast("This conversation is deleted.");
    await closed();
    await menu("notes");
    const [notes] = state.subjects.splice(
      state.subjects.indexOf(find("notes")),
      1,
    );
    state.archived.push({ ...notes, at: Date.now(), lastActivity: 1 });
    await publish();
    await toast("Archived · Release notes");
    await closed();
    assert.deepEqual(posts, []);
    await ui.end();
    console.log("ok changes");
  },

  /** A name of the user, and the way back to an automatic one. */
  async rename() {
    for (const [width, locale, dark] of [
      [390, "zh-CN", true],
      [390, "en", false],
      [1440, "en", false],
      [1440, "zh-CN", true],
    ]) {
      let answer = "lost";
      const name = "rename-" + [width, locale].join("-");
      const ui = await open(name, {
        width,
        locale,
        dark,
        loses: true,
        answer(path, { title, automatic }) {
          if (answer === "lost") return;
          const cart = ui.state.subjects.find((s) => s.id === "cart");
          if (title) cart.title = title;
          cart.naming = automatic ? "deferred" : "manual";
          setTimeout(ui.publish);
          return { subjectId: "cart", throughSeq: ui.state.throughSeq + 1 };
        },
      });
      const { item, page, phone, posts, t } = ui;
      const field = item("rename-title");
      const start = async () => {
        if (phone) await ui.hold("subject-cart");
        else await item("subject-cart").click({ button: "right" });
        await item("action-rename").click();
        await field.waitFor();
        await until(async () => (await ui.focus()) === "rename-title", "field");
      };
      const says = (text) => page.getByText(t(text), { exact: true }).waitFor();
      await item("subject-cart").waitFor();
      await start();
      assert.equal(await field.inputValue(), "Cart totals");
      // There is an automatic name already.
      assert.equal(await item("rename-automatic").count(), 0);
      await ui.shot("open");
      // The whole name is selected, so a new one replaces it.
      await page.keyboard.type("   ");
      await page.keyboard.press("Enter");
      await says("Type a name.");
      assert.deepEqual(posts, []);
      await page.keyboard.type("x".repeat(90));
      assert.equal((await field.inputValue()).length, 80);
      await field.fill(" Totals of a cart ");
      await item("rename-save").click();
      await says("Not confirmed. Press again to send the same request.");
      await ui.shot("lost");
      assert.equal(await field.inputValue(), " Totals of a cart ");
      answer = "yes";
      await item("rename-save").click();
      await ui.gone("rename-title");
      await item("subject-cart").getByText("Totals of a cart").waitFor();
      await page.getByText(t("Renamed") + " · Totals of a cart").waitFor();
      const [first, second] = posts;
      assert.deepEqual(first, second);
      assert.deepEqual(first.body, {
        requestId: first.body.requestId,
        title: "Totals of a cart",
      });
      assert.equal(await item("float").count(), 0);

      // From the settings, back to an automatic name.
      if (phone) await ui.hold("subject-cart");
      else await item("subject-cart").click({ button: "right" });
      await item("action-configure").click();
      await ui.shot("settings");
      await item("rename").click();
      await item("rename-automatic").waitFor();
      await ui.shot("manual");
      await item("rename-automatic").click();
      await ui.gone("rename-title");
      assert.equal(posts.length, 3);
      assert.equal(posts[2].body.automatic, true);
      assert.equal(posts[2].body.title, undefined);
      await says("Aeolus names this conversation again.");
      await item("rename").click();
      await item("rename-automatic").waitFor({ state: "detached" });
      // The name changes elsewhere: nothing was typed, so the field follows.
      const cart = ui.state.subjects.find((s) => s.id === "cart");
      cart.title = "Another name";
      await ui.publish();
      await until(
        async () => (await field.inputValue()) === "Another name",
        "the name of another client",
      );
      await field.fill("Mine");
      cart.title = "A third name";
      await ui.publish();
      await item("subject-cart")
        .getByText("A third name")
        .waitFor({ state: "attached" });
      assert.equal(await field.inputValue(), "Mine");
      // It is deleted meanwhile, and nothing is sent for it.
      ui.state.subjects = ui.state.subjects.filter((s) => s.id !== "cart");
      await ui.publish();
      await ui.gone("rename-title");
      await ui.gone("delegation");
      await says("This conversation is deleted.");
      assert.equal(posts.length, 3);
      await ui.end();
      console.log("ok " + name);
    }
  },

  /** A new conversation begins with its place, from a heading or a menu. */
  async create() {
    const tree = {
      "/home/demo": ["archive", "notes", "projects"],
      "/home/demo/projects": ["handbook", "lab", "pipeline", "shop", "site"],
      "/home/demo/projects/site": [],
    };
    const site = work + "site";
    for (const [width, dark, locale] of [
      [1440, false, "en"],
      [1440, true, "zh-CN"],
      [820, false, "zh-CN"],
      [700, false, "en"],
      [390, true, "en"],
      [390, false, "zh-CN"],
    ]) {
      const state = invented();
      for (const [i, folder] of ["billing", "docs", "tools"].entries())
        state.subjects.push({
          id: folder,
          title: "Task " + folder,
          adapter: "claude",
          cwd: work + folder,
          key: work + folder,
          last: { at: Date.now() - (4000 + i) * minute, text: "Done" },
        });
      const read = [];
      const name = [width, dark ? "dark" : "light", locale].join("-");
      const ui = await open("create-" + name, {
        width,
        dark,
        locale,
        state,
        read(path) {
          if (!path.startsWith("directories")) return;
          const at =
            new URL(path, "http://demo.test").searchParams.get("path") ??
            "/home/demo";
          read.push(at);
          return { path: at, folders: tree[at] };
        },
        answer(path, { requestId, ...body }) {
          assert.equal(path, "projects/create");
          state.throughSeq++;
          const key = body.cwd ?? general + "2026-05-06-cccccccc";
          state.subjects.push({
            id: "begun",
            title: "Begun",
            adapter: "claude",
            cwd: key,
            key,
            ...(body.general && { general: true }),
            last: { at: Date.now() },
          });
          return { subjectId: "begun" };
        },
      });
      const { item, t, posts } = ui;
      const place = (key) => item("place-" + key);
      const chosen = async () =>
        page.locator('[data-testid^="place-"][aria-pressed="true"]');
      const { page } = ui;
      // The button of a heading does not fold it.
      const pipeline = work + "pipeline";
      const add = item("new-in-" + pipeline);
      assert.equal(
        await add.getAttribute("aria-label"),
        t("New conversation") + " · pipeline",
      );
      await add.click();
      await ui.menu(t("New conversation")).waitFor();
      assert.deepEqual(await (await chosen()).allInnerTexts(), ["pipeline"]);
      assert.equal(await item("place-detail").innerText(), pipeline);
      const labels = () =>
        page.locator('[data-testid^="place-"][aria-pressed]').allInnerTexts();
      const five = ["shop/web", "lab/web", "pipeline", "handbook", "billing"];
      assert.deepEqual(await labels(), [
        t("General"),
        ...five,
        t("Another folder"),
      ]);
      await ui.shot("chosen");
      await item("place-all").click();
      assert.deepEqual(await labels(), [
        t("General"),
        ...five,
        "docs",
        "tools",
        t("Another folder"),
      ]);
      await item("place-all").waitFor({ state: "detached" });
      await place("general").click();
      await item("place-detail")
        .getByText(t("For work that needs no project files"))
        .waitFor();
      await ui.shot("general");

      // The browser begins at home and gives its folder to the form.
      await place("other").click();
      await item("folder-projects").waitFor();
      await ui.shot("folders");
      await item("folder-projects").click();
      await item("folder-site").click();
      await item("here").getByText("site", { exact: true }).waitFor();
      await page.getByText(t("No folders here"), { exact: true }).waitFor();
      await item("crumb-/home/demo/projects").click();
      await item("folder-shop").waitFor();
      await ui.shot("deeper");
      await item("folder-site").click();
      await item("here").getByText("site", { exact: true }).waitFor();
      assert.deepEqual(read.slice(0, 3), [
        "/home/demo",
        "/home/demo/projects",
        site,
      ]);
      await item("folder-use").click();
      await ui.gone("folder-use");
      assert.equal(await item("project-cwd").inputValue(), site);
      assert.deepEqual(await (await chosen()).allInnerTexts(), [
        t("Another folder"),
      ]);
      await ui.shot("typed");

      // Closing keeps the form. The button of another project only moves it.
      await item("project-text").fill("Check the links");
      await page.keyboard.press("Escape");
      await ui.gone("create");
      await ui.show();
      await item("group-" + work + "handbook").click();
      await ui.gone("subject-notes");
      await item("new-in-" + work + "handbook").click();
      assert.equal(await item("project-text").inputValue(), "Check the links");
      assert.deepEqual(await (await chosen()).allInnerTexts(), ["handbook"]);
      assert.deepEqual(posts, []);
      await item("create").click();
      await ui.gone("create");
      assert.equal(posts.length, 1);
      assert.partialDeepStrictEqual(posts[0].body, {
        cwd: work + "handbook",
        text: "Check the links",
      });
      // What has begun is not hidden in a folded project.
      await page
        .getByTestId(width < 1000 ? "float-title" : /^(float-)?title$/)
        .first()
        .waitFor();
      await page.keyboard.press("Escape");
      await ui.show();
      await item("subject-begun").waitFor();
      await item("subject-notes").waitFor();
      await ui.end();
      console.log("ok create-" + name);
    }

    // The menu of a row leads to its own project, and so for General.
    const ui = await open("create-menu", { width: 1440 });
    await ui.item("subject-aaaaaaaa").click({ button: "right" });
    await ui.item("action-new").click();
    await ui.gone("action-new");
    assert.equal(
      await ui.item("place-general").getAttribute("aria-pressed"),
      "true",
    );
    await ui.end();

    // An older daemon has neither General nor folders to show.
    const state = invented();
    delete state.features.projects;
    const older = await open("create-older", { width: 1440, state });
    assert.equal(await older.item("new-in-general").count(), 0);
    await older.item("new-project").click();
    assert.equal(await older.item("place-general").count(), 0);
    await older.item("place-other").click();
    await older.item("project-cwd").waitFor();
    assert.equal(await older.item("browse").count(), 0);
    assert.equal(await older.item("folder-use").count(), 0);
    await older.item("create").click();
    await older.page
      .getByRole("alert")
      .getByText("Enter a directory", { exact: true })
      .waitFor();
    await older.shot("missing");
    await older.end();
    console.log("ok create");
  },

  /** The same menu for a result of the search and for running work. */
  async elsewhere() {
    for (const width of [390, 1440]) {
      const ui = await open("elsewhere-" + width, {
        width,
        answer: () => ({ throughSeq: ui.state.throughSeq + 1 }),
      });
      const { item, page, phone, state, publish } = ui;
      const press = (id) =>
        phone ? ui.hold(id) : item(id).click({ button: "right" });
      const steps = async () => (await ui.entries()).join();
      if (phone) await item("activity").click();
      const work = item("activity-run-pay");
      await work.waitFor();
      if (!phone) {
        await work.hover();
        await item("more-activity-run-pay").waitFor();
        await ui.shot("activity");
        // A text that is selected keeps the menu of the browser.
        const text = item("work-run-pay").getByText("Reading the callback");
        await text.evaluate((node) => {
          getSelection().selectAllChildren(node);
          const own = (event) => (window.own_ = event.defaultPrevented);
          addEventListener("contextmenu", own);
        });
        await text.click({ button: "right" });
        assert.equal(await page.evaluate(() => window.own_), false);
        assert.equal(await item("action-open").count(), 0);
        await page.evaluate(() => getSelection().removeAllRanges());
        await text.click({ button: "right" });
        assert.equal(await page.evaluate(() => window.own_), true);
        await item("action-open").waitFor();
        await page.keyboard.press("Escape");
        await ui.gone("action-open");
      }
      await press("activity-run-pay");
      await item("action-stop").waitFor();
      if (!phone) {
        // Beside the panel at the right edge there is no room for it.
        const { x, width: across } = await ui
          .menu("Payment callbacks")
          .boundingBox();
        assert(x + across <= width - 7, "inside the window");
      }
      assert.match(
        await steps(),
        /^Open,.*,Stop,New conversation in this project,Archive,Delete$/,
      );
      await ui.shot("activity-menu");
      await page.keyboard.press("Escape");
      await ui.gone("action-open");
      if (phone) await item("projects").click();
      await item("search-projects").first().click();
      await item("search").fill("search ranking");
      const result = item("result-subject-rank");
      // It is also among the recent conversations, which stay for another
      // frame. The results replace that row, and a finger on it finds nothing.
      await ui.gone("result-subject-cart");
      await result.waitFor();
      if (!phone) {
        // In line with the arrow at the end of its row.
        await result.hover();
        const more = item("more-result-subject-rank");
        await more.waitFor();
        const middle = ({ y, height }) => y + height / 2;
        const arrow = await result.locator("svg").last().boundingBox();
        const button = await more.boundingBox();
        assert(Math.abs(middle(arrow) - middle(button)) <= 1, "one line");
        assert(button.x + button.width <= arrow.x, "beside the arrow");
        await ui.shot("search-hover");
      }
      await press("result-subject-rank");
      await item("action-open").waitFor();
      await ui.shot("search-menu");
      // The way back closes the menu, and the search is as it was.
      await page.keyboard.press("Escape");
      await ui.gone("action-open");
      assert.equal(await item("search").inputValue(), "search ranking");
      // What the menu of a result changes shows in the results.
      state.subjects.find((s) => s.id === "rank").title = "Search ranking B";
      await publish();
      await result.getByText("ranking B").waitFor();
      await press("result-subject-rank");
      await item("action-open").click();
      await item("float").waitFor();
      await ui.gone("search");
      assert.equal(await item("float-title").innerText(), "Search ranking B");
      await ui.end();
      console.log("ok elsewhere " + width);
    }
  },

  /** A long list draws what is near, and an older daemon sends less. */
  async many() {
    const now = Date.now();
    const state = invented({ runs: [], inbox: [], archived: [] });
    state.subjects = Array.from({ length: 200 }, (_, i) => ({
      id: "many-" + i,
      title: "Conversation " + i,
      adapter: "claude",
      cwd: work + "p" + (i % 20),
      last: { at: now - i * minute, text: "Line " + i },
    }));
    const ui = await open("many", { state });
    const { item, list } = ui;
    const drawn = () => list.getByTestId(/^subject-/).count();
    await item("subject-many-0").waitFor();
    await ui.page.waitForTimeout(500);
    const count = await drawn();
    assert(count < 130, count + " rows for one screen");
    await list.evaluate((node) => (node.scrollTop = node.scrollHeight));
    await until(async () => {
      await list.evaluate((node) => (node.scrollTop = node.scrollHeight));
      return (await item("subject-many-199").count()) === 1;
    }, "the last row");
    await ui.end();

    const old = invented({ features: {}, delegationAvailable: undefined });
    old.subjects = old.subjects.map(
      ({ key, general, last, delegation, ...subject }) => subject,
    );
    const older = await open("older", { state: old, width: 1440 });
    await older.stands([
      "group-inbox",
      web,
      "subject-orders",
      "subject-pay",
      "subject-cart",
      "group-" + work + "handbook",
      "subject-notes",
      lab,
      "subject-rank",
      "subject-rank-2",
      ...["2026-03-12-aaaaaaaa", "2026-04-02-bbbbbbbb"].flatMap((name) => [
        "group-" + general + name,
        "subject-" + name.slice(-8),
      ]),
      pipe,
      "subject-night",
    ]);
    assert.equal(await older.item("subject-cart").innerText(), "Cart totals");
    await older.shot("top");
    await older.end();
    console.log("ok many");
  },
};

const wanted = only?.split(",") ?? Object.keys(cases);
assert(
  wanted.length && wanted.every((name) => cases[name]),
  "no such case: " + only,
);
try {
  for (const name of wanted) await cases[name]();
  assert.deepEqual(problems, []);
} catch (error) {
  for (const context of browser.contexts())
    for (const page of context.pages())
      await page.screenshot({ path: `${screenshots}/failure.png` });
  if (problems.length) console.error(problems);
  throw error;
} finally {
  await leave(browser);
  served.close();
}
