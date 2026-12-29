// Read and write conversations in the web export of the app against a real
// fixture daemon. It measures what is painted: a line of text may not move
// while the conversation around it changes.
// Usage from the checkout root, with the daemon's dependencies installed:
//   CHROME_BIN=/usr/bin/chromium \
//     node app/tests/conversation.mjs EXPORT SCREENSHOTS [case,…]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { freeAddress } from "../../tests/client-fixture.ts";
import { setup } from "../../tests/fixture.ts";
import { router } from "../../tests/router-fixture.ts";
import {
  database,
  liveReply,
  long,
  reply,
  turn,
} from "./conversation-data.mjs";
import {
  enter,
  leave,
  settled as shown,
  swipe,
  until,
  wheel,
} from "../../tests/browser-client.mjs";
import { serveExport } from "./serve.mjs";

const [dir, screenshots, only] = process.argv.slice(2);
assert(dir && screenshots, "usage: conversation.mjs EXPORT SCREENSHOTS");
const listen = await freeAddress();
const fast = await router();
const f = await setup({
  models: fast.models,
  web: { enabled: true, listen },
  architect: { adapter: "claude", enabled: ["claude"] },
});
const data = database(f);
const token = readFileSync(f.dir + "/state/web.token", "utf8").trim();
const served = await serveExport(dir, listen);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? "/usr/bin/chromium",
});
const problems = [];
let count = 0;
const fresh = (name) => name + "-" + ++count;
const ok = (text) => console.log("ok " + text);

/** A signed-in client. */
async function client(name, options = {}) {
  const { width = 700, language = "en", theme = "light" } = options;
  const context = await browser.newContext({
    viewport: { width, height: width < 800 ? 844 : 852 },
    colorScheme: theme,
    deviceScaleFactor: width < 800 ? 2 : 1,
    hasTouch: width < 800,
    reducedMotion: options.motion ? "no-preference" : "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const expected = [];
  page.on("console", (message) => {
    if (!["error", "warning"].includes(message.type())) return;
    if (!expected.some((e) => message.text().includes(e)))
      problems.push(`${name}: ${message.text()}`);
  });
  page.on("pageerror", (error) => problems.push(`${name}: ${error.stack}`));
  const posts = [];
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    const path = new URL(request.url()).pathname.slice("/v1/".length);
    posts.push({ path, body: request.postDataJSON() });
  });
  const item = (id) => page.getByTestId(id);
  const list = item("entries");
  async function connect() {
    const [host, port] = served.listen.split(":");
    await item("host").fill(host);
    await item("port").fill(port);
    await item("token").fill(token);
    await item("connect").click();
    await item("draft").waitFor();
  }
  await page.addInitScript((language) => {
    if (location.protocol !== "about:")
      localStorage.setItem("aeolus.language", language);
  }, language);
  await page.goto("http://" + served.listen);
  await connect();
  const settled = () => shown(page);
  /** Call what screens of other files call. */
  const action = (name, ...args) =>
    page.evaluate(
      ([name, args]) => {
        const node = document.getElementById("root").firstElementChild;
        const key = Object.keys(node).find((k) => k.startsWith("__reactFiber"));
        for (let fiber = node[key]; fiber; fiber = fiber.return) {
          const { actions } = fiber.memoizedProps?.value ?? {};
          if (!actions) continue;
          const found = actions[name](...args);
          // Its state has much that cannot be passed on.
          if (name !== "state") return;
          return [...found.subjects, ...found.entries].map((x) => x.id);
        }
        throw Error("No session");
      },
      [name, args],
    );
  /**
   * The places of some elements in every painted frame while `change` runs.
   * An observer reports what was drawn. A script that measures by itself also
   * sees changes that no frame has shown yet.
   */
  async function frames(selectors, change, time) {
    await page.evaluate((selectors) => {
      const frames = (window.frames_ = new Map());
      const observer = new IntersectionObserver((entries) => {
        for (const { target, time, boundingClientRect } of entries) {
          // Replaced before it was drawn. The next frame has its successor.
          if (!target.isConnected) continue;
          const { top, bottom } = boundingClientRect;
          for (const [i, selector] of selectors.entries())
            if (target.matches(selector)) {
              if (!frames.has(time))
                frames.set(
                  time,
                  selectors.map(() => null),
                );
              frames.get(time)[i] = { top, bottom };
            }
        }
      });
      window.sampling = true;
      (function next() {
        observer.disconnect();
        if (!window.sampling) return;
        for (const selector of selectors) {
          const node = document.querySelector(selector);
          if (node) observer.observe(node);
        }
        requestAnimationFrame(next);
      })();
    }, selectors);
    await ui.rest(60);
    await change();
    await ui.rest(time);
    // A busy machine paints fewer frames in the same time.
    await page.waitForFunction(() => window.frames_.size > 10);
    return page.evaluate(() => {
      window.sampling = false;
      return [...window.frames_.values()];
    });
  }
  const child = (which) => `[data-testid="entries"] > * > ${which}`;
  const edges = '[data-testid="entries"]';
  const ui = {
    page,
    context,
    posts,
    expected,
    item,
    entry: (id) => item("entry-" + id),
    list,
    connect,
    settled,
    action,
    async open(subject, id, visit = false) {
      // The client may not have seen a new project yet.
      if (subject !== "main") await ui.knows(subject);
      await action("open", subject, id, visit);
      await settled();
      await ui.rest(150);
    },
    /** The snapshot on the client has a project or an entry. */
    knows: (id) => until(async () => (await action("state")).includes(id), id),
    /** Longer than the pause of the reading rules. */
    rest: (time = 700) => page.waitForTimeout(time),
    place: () =>
      list.evaluate((n) => ({
        top: n.scrollTop,
        left:
          n.firstElementChild.lastElementChild.getBoundingClientRect().bottom -
          n.getBoundingClientRect().bottom,
        height: n.clientHeight,
        rows: n.firstElementChild.children.length - 4,
      })),
    wheel: (by) => wheel(page, list, by),
    /** Where a test ID is, from the upper edge of the list. */
    async top(id) {
      const [box, edge] = await Promise.all([
        item(id).boundingBox(),
        list.boundingBox(),
      ]);
      return box.y - edge.y;
    },
    /** With the key. A press on the folded turn of a project opens that. */
    async unfold(name) {
      await item("open-ask-" + name).focus();
      await page.keyboard.press("z");
    },
    /** The test ID of the text in the middle of the screen. */
    middle: () =>
      list.evaluate((list) => {
        const { x, y, width, height } = list.getBoundingClientRect();
        for (let i = 0; i < height / 2; i += 8) {
          const found = document
            .elementFromPoint(x + width / 2, y + height / 2 - i)
            ?.closest('[data-testid^="entry-"]');
          if (found) return found.dataset.testid;
        }
      }),
    /** The text `id` stays within a point in every painted frame. */
    async still(id, label, change, time = 700) {
      const samples = await frames([`[data-testid="${id}"]`], change, time);
      const tops = samples.map(([text]) => text?.top);
      assert(
        tops.every((y) => Math.abs(y - tops[0]) <= 1),
        `${label}: the text moved: ${tops.map(Math.round)}`,
      );
    },
    /**
     * Neither edge of these elements moves in any painted frame. In place of
     * an ID, a list names elements of which one replaces another.
     */
    async fixed(ids, label, change, time = 300) {
      const samples = await frames(
        ids.map((id) =>
          [id]
            .flat()
            .map((id) => `[data-testid="${id}"]`)
            .join(),
        ),
        change,
        time,
      );
      for (const [i, id] of ids.entries())
        for (const edge of ["top", "bottom"]) {
          // frames() leaves out an element that was replaced before it could
          // report. opacity() finds a frame without one.
          const places = samples.flatMap((sample) =>
            sample[i] || typeof id === "string" ? [sample[i]?.[edge]] : [],
          );
          assert(
            places.every((y) => Math.abs(y - places[0]) < 0.1),
            `${label}: the ${edge} of ${id} moved: ${places}`,
          );
        }
    },
    /** Where the upper edge of an element is painted, one after the other. */
    async path(id, change, time = 700) {
      const samples = await frames([`[data-testid="${id}"]`], change, time);
      const tops = samples.flatMap(([box]) => (box ? Math.round(box.top) : []));
      return tops.filter((top, i) => top !== tops[i - 1]);
    },
    /**
     * The first row of the list, before `change` and after each drawing that
     * adds or takes one above it. Up to 144 rows are all mounted.
     */
    async firsts(change, time = 500) {
      await list.evaluate((list) => {
        const first = () =>
          list.querySelector('[data-testid^="entry-"]')?.dataset.testid;
        const seen = (window.firsts = [first()]);
        window.watching = new MutationObserver(() => {
          const id = first();
          if (id !== seen.at(-1)) seen.push(id);
        });
        window.watching.observe(list, { childList: true, subtree: true });
      });
      await change();
      await ui.rest(time);
      return page.evaluate(() => {
        window.watching.disconnect();
        return window.firsts;
      });
    },
    /** The end of the list stays visible in every painted frame. */
    async pinned(label, change, time = 700) {
      const samples = await frames([edges, child(":last-child")], change, time);
      const left = samples.map(([list, tail]) => tail.bottom - list.bottom);
      assert(
        left.every((y) => Math.abs(y) <= 1),
        `${label}: the end moved: ${left.map(Math.round)}`,
      );
    },
    frames,
    /** How much of the list stays without rows, in points, in each frame. */
    async blank(change, time) {
      const rooms = [child(":nth-child(2)"), child(":nth-last-child(2)")];
      const samples = await frames([edges, ...rooms], change, time);
      // A room that was replaced before its report is missing in that frame.
      const whole = samples.filter((sample) => sample.every(Boolean));
      assert(whole.length > 5, `only ${whole.length} whole frames`);
      return whole.map(([list, above, below]) =>
        Math.max(
          0,
          above.bottom - list.top,
          below.bottom - below.top && list.bottom - below.top,
        ),
      );
    },
    /**
     * How opaque the matching elements are in each frame, from 0 to 1. The
     * list itself does not count. Without an element it is undefined.
     */
    async opacity(selector, change, time = 500) {
      await page.evaluate((selector) => {
        const seen = (window.seen_ = []);
        (function next() {
          if (window.seen_ !== seen) return;
          let least;
          for (const found of document.querySelectorAll(selector)) {
            let opacity = 1;
            for (
              let n = found;
              n && n.dataset.testid !== "entries";
              n = n.parentElement
            )
              opacity *= getComputedStyle(n).opacity;
            least = Math.min(least ?? 1, opacity);
          }
          seen.push(least);
          requestAnimationFrame(next);
        })();
      }, selector);
      await change();
      await ui.rest(time);
      // A busy machine needs longer. Whatever stays pale is for the caller.
      const opaque = () => !(window.seen_.at(-1) < 0.995);
      await page
        .waitForFunction(opaque, null, { timeout: 5000 })
        .catch(() => {});
      return page.evaluate(() => {
        const seen = window.seen_;
        window.seen_ = undefined;
        return seen.map((v) => v && Math.round(v * 100) / 100);
      });
    },
    /** Rewrite each snapshot on its way to the client. */
    async rewrite(change) {
      await page.unrouteAll({ behavior: "wait" });
      await page.route("**/v1/snapshot*", async (route) => {
        const response = await route.fetch({
          url: route.request().url().split("?")[0],
          maxRetries: 2,
        });
        const json = await response.json();
        change(json.state);
        await route.fulfill({ response, json });
      });
    },
    shot: (part) =>
      page.screenshot({ path: `${screenshots}/${name}-${part}.png` }),
    async close() {
      // A snapshot can still be on its way through rewrite().
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await context.close();
    },
  };
  await settled();
  return ui;
}
const add = (subject, id, text) => data.entries(turn(subject, id, "", text)[1]);
/** A question to the console and its answer, each with its time. */
function asked(state, id, blocks, asks, answers = asks) {
  const text = "Question " + id;
  const entry = (role, text, at) =>
    state.entries.push({
      id: (role === "You" ? "ask-" : "reply-") + id,
      subject: "main",
      run: id,
      role,
      text,
      at,
    }) - 1;
  entry("You", text, asks);
  const exchange = { id, text, kind: "direct", status: "done" };
  state.timeline.push({
    exchange: state.exchanges.push(exchange) - 1,
    entries: blocks ? [entry("Console", reply(id, blocks), answers)] : [],
  });
}
/** A new project whose work has finished. */
async function project(title) {
  const { subjectId } = await f.api("projects/create", {
    cwd: f.cwd,
    title,
    text: "Check the parser of " + title,
  });
  await finished(subjectId);
  return subjectId;
}
const finished = (subject, runs = 1) =>
  f.until(
    (s) =>
      s.runs.filter((r) => r.subject === subject && r.status === "completed")
        .length === runs,
  );
const recent = Array.from({ length: 14 }, (_, i) => 986 + i);
long(data, "notes", 1000, [5, ...recent]);

// A console turn that goes as the test says. See consoleTurn.
const thoughts =
  "The request names the import and the export. Both keep the order of " +
  "the source, so the check belongs to the shared reader. First compare " +
  "the reports of the last two runs, then decide which project owns the " +
  "failing case and whether its worker is still busy with it. ";
const block = '[data-testid="work-order"]';
const place = ["work-order", "run-busy"];
const around = ["entry-order", place, "entry-next"];
/** A client whose console is asked twice and answers as the test says. */
async function scripted(name, options) {
  const { offers = true, ...rest } = options;
  const ui = await client(name, rest);
  const it = {
    ...ui,
    asked: Date.now() - 4000,
    /** The state of the exchange, and its run. */
    order: undefined,
    run: undefined,
    more: [],
    /** Leave out every turn that is not of this test. */
    alone: false,
    turns: [],
    seq: 1,
    deleted: [],
    /** How GET /v1/live is answered. */
    delay: 0,
    fails: false,
    reads: [],
    snapshots: 0,
    most: 0,
  };
  let open = 0;
  await ui.rewrite((state) => {
    it.snapshots++;
    if (!offers) delete state.features.live;
    state.deleted.push(...it.deleted);
    if (it.alone) state.timeline.length = 0;
    if (it.usage) state.quotaEnabled = true;
    state.subjects.push({ id: "orders", title: "Order queue", cwd: "/o" });
    const ask = (id, text, change) => {
      state.entries.push({
        id,
        subject: "main",
        run: id,
        role: "You",
        text,
        at: it.asked,
      });
      state.timeline.push({
        exchange: state.exchanges.push({ id, text, ...change }) - 1,
        entries: [],
        ...(change.run && {
          run: state.runs.findIndex((run) => run.id === change.run),
        }),
      });
    };
    if (it.run) state.runs.push(it.run);
    if (it.order) ask("order", "Check the order queue", it.order);
    for (const [id, change] of it.more)
      ask(id, "Which checks are open?", change);
  });
  await ui.page.route("**/v1/live", async (route) => {
    it.reads.push(Date.now());
    it.most = Math.max(it.most, ++open);
    const { turns, fails, delay } = it;
    await new Promise((done) => setTimeout(done, delay));
    open--;
    await (
      fails
        ? route.fulfill({ status: 503, body: "{}" })
        : route.fulfill({ json: { turns } })
    ).catch(() => {});
  });
  it.block = ui.item("work-order");
  it.thinking = it.block.getByTestId("thinking");
  it.publish = () => data.subject("signal", fresh("Signal"));
  it.report = (phase, change) => {
    it.turns = [
      {
        id: "order",
        phase,
        since: it.asked + 500,
        at: Date.now(),
        seq: ++it.seq,
        ...change,
      },
    ];
  };
  it.says = (text) =>
    it.block.getByText(text, { exact: true }).first().waitFor();
  it.begin = async () => {
    it.order = { status: "running" };
    it.publish();
    await it.block.waitFor();
    await ui.settled();
    await ui.rest(300);
  };
  return it;
}
/** Fold or unfold every turn. */
async function foldAll({ item }, action) {
  await item("more").click();
  await item("action-" + action).click();
  await item("action-" + action).waitFor({ state: "detached" });
}
/** How far the ring in a block is turned. */
const angle = (block) =>
  block.evaluate((block) => {
    const ring = [...block.querySelectorAll("*")].find((n) => {
      const { borderTopColor, borderBottomColor } = getComputedStyle(n);
      return borderTopColor !== borderBottomColor;
    });
    return getComputedStyle(ring).transform;
  });
const next = ["next", { status: "done", kind: "status", answer: "One." }];
const dispatched = (ui) => {
  ui.run = {
    id: "busy",
    subject: "orders",
    architect: "claude",
    attempt: "one",
    status: "running",
    started: Date.now(),
    text: "Check the order queue",
  };
  ui.order = {
    status: "done",
    kind: "dispatch",
    subject: "orders",
    run: "busy",
    answer: "Dispatched · Order queue · Press Enter to view",
  };
  ui.publish();
  return ui.item("run-busy").waitFor();
};
/** Grow the thinking as the daemon publishes it. */
async function think(ui, from, to, step = 40, pause = 350) {
  for (let end = from; end <= to; end += step) {
    ui.report("thinking", {
      text: (thoughts + thoughts).slice(0, end).slice(-400).trimStart(),
    });
    await ui.rest(pause);
  }
}
/** The same element or its successor in every painted frame. */
async function never(ui, change, time) {
  const seen = await ui.opacity(
    place.map((id) => `[data-testid="${id}"]`).join(),
    change,
    time,
  );
  assert(seen.length > 10);
  assert(
    seen.every((v) => v === 1),
    "Not in every frame: " + seen,
  );
}

const cases = {
  async scrolling() {
    const ui = await client("scrolling");
    const { page, item, place, wheel, still, pinned, rest } = ui;
    const id = "notes";
    await item("projects").click();
    await page.getByRole("button", { name: "Field notes" }).click();
    await enter(page, "Field notes");
    await ui.settled();
    await page.getByText("Reply notes999 ends here.").waitFor();
    const { left, rows } = await place();
    assert(left <= 1, "opens at the end");
    assert(rows < 40, rows + " rows are mounted");
    assert.equal(await item("latest").count(), 0);
    ok("a conversation of 2,000 entries opens at its end");

    // Also from 40 points above.
    for (const offset of [0, -40]) {
      await wheel(offset);
      const name = fresh("follow");
      add(id, name, reply(name, 3));
      await page.getByText(`Reply ${name} ends here.`).waitFor();
      await until(
        async () => (await place()).left <= 1,
        "follows from " + offset,
      );
      await pinned("a reply that grows", async () => {
        data.text("reply-" + name, reply(name, 9));
        await ui.rest(400);
        data.text("reply-" + name, reply(name, 2));
      });
    }
    ok("the end stays in place while text is added, grows and shrinks");

    await wheel(-900);
    assert((await place()).left > 700);
    const text = await ui.middle();
    const label = () => item("latest").getAttribute("aria-label");
    assert.equal(await label(), "Jump to the latest message");
    const first = fresh("below");
    await still(text, "a new message", () => add(id, first, reply(first, 9)));
    assert.match(await label(), /^New messages/);
    await ui.shot("new");
    ok("new text below leaves the reader alone and marks the button");

    // Something above the screen, but mounted, becomes longer and shorter.
    const above = await ui.list.evaluate((list) => {
      const rows = [...list.querySelectorAll('[data-testid^="entry-reply"]')];
      const { top } = list.getBoundingClientRect();
      const row = rows.findLast((n) => n.getBoundingClientRect().bottom < top);
      return row.dataset.testid.slice("entry-".length);
    });
    await still(text, "a longer reply above", () =>
      data.text(above, reply(above, 25)),
    );
    await still(text, "a shorter reply above", () =>
      data.text(above, reply(above, 1)),
    );
    // The text itself is replaced. Its beginning stays.
    const long = await ui.middle();
    await still(long, "a longer reply on screen", () =>
      data.text(long.slice("entry-".length), reply("replaced", 20)),
    );
    ok("a replaced text leaves everything else in place");

    // First to the beginning of what is new, and from there to the end.
    await item("latest").click();
    await until(async () => (await ui.top("entry-reply-" + first)) < 2, first);
    await ui.rest(300);
    assert((await ui.top("entry-reply-" + first)) >= 0);
    assert((await place()).left > 100);
    assert.equal(await label(), "Jump to the latest message");
    await item("latest").click();
    await page.getByText(`Reply ${first} ends here.`).waitFor();
    await ui.rest(300);
    assert((await place()).left <= 1);
    assert.equal(await item("latest").count(), 0);
    ok("the button leads to the first new message and then to the end");

    // 100 points for each step is a fast fling.
    const { width, height, x, y } = await ui.list.boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
    const fling = async (steps, dy) => {
      for (let i = 0; i < steps; i++) await page.mouse.wheel(0, dy);
    };
    const blank = await ui.blank(() => fling(60, -100), 100);
    assert.equal(Math.max(...blank), 0, "blank while scrolling");
    assert((await place()).left > 5000);
    ok("scrolling shows no blank space");

    // A console that stays open never leaves. Back at the end it gives up what
    // was paged to, or each later snapshot would take longer.
    await ui.open(id, "reply-notes700");
    const high = () => ui.list.evaluate((n) => n.scrollHeight);
    const most = await high();
    await item("latest").click();
    await until(async () => (await place()).left <= 1, "the end");
    await pinned("the pages above go", () =>
      until(async () => (await high()) < most / 3, "a short list"),
    );
    await wheel(-900);
    assert((await place()).left > 700);
    await ui.close();
    ok("a reader who is back at the end has the last page again");
  },

  /** Older messages come by themselves, and the reader does not notice. */
  async paging() {
    const id = "pages";
    // Four pages. So many rows are all mounted, and the first one tells how
    // many pages there are.
    long(data, id, 72);
    data.subject(id, "Paged notes");
    const first = (pages) => "entry-ask-pages" + (72 - 18 * pages);
    for (const width of [700, 1440]) {
      const ui = await client("paging-" + width, { width });
      const { page, item, list, place, wheel, rest, firsts } = ui;
      await ui.open(id);
      const { height, top } = await place();
      assert(top > 2 * height);
      // More than a screen is left above.
      assert.deepEqual(await firsts(() => wheel(1.4 * height - top)), [
        first(1),
      ]);
      // The text goes as far as the wheel, and never further or back.
      const text = await ui.middle();
      const by = Math.round(0.8 * height);
      let way;
      const seen = await firsts(async () => {
        way = await ui.path(text, () => wheel(-by));
      });
      assert.deepEqual(seen, [first(1), first(2)]);
      assert(
        way.every((y, i) => !i || y >= way[i - 1] - 1),
        "the text went back: " + way,
      );
      const far = way.at(-1) - way[0];
      assert(Math.abs(far - by) <= 1, `the wheel moved it by ${far}: ${way}`);
      ok(width + ": older messages come with the wheel, above the text");

      // One page after the other, and nobody stops at the first row.
      const box = await list.boundingBox();
      await page.mouse.move(box.x + width / 4, box.y + height / 2);
      const pages = await firsts(async () => {
        const blank = await ui.blank(async () => {
          while ((await place()).top > 0) await page.mouse.wheel(0, -120);
        }, 100);
        // Above the very first row there is some room.
        assert(Math.max(...blank) < 45, "blank while paging back: " + blank);
      });
      assert.deepEqual(pages, [first(2), first(3), first(4)]);
      assert.equal(
        await list.getByRole("button", { name: "Earlier" }).count(),
        0,
      );
      ok(width + ": each page comes once, up to the first message");

      /** Begin at the end again, with the last page. */
      const again = async () => {
        await item("latest").click();
        await until(async () => (await place()).left <= 1, "the end");
        await rest();
        await ui.open("main");
        await ui.open(id);
      };
      // The tab key and a screen reader go through the rows and bring each one
      // on the screen. That is a way up, too.
      await again();
      const topmost = list.getByRole("button").first();
      const button = await topmost.elementHandle();
      const reached = await firsts(() => topmost.focus());
      assert.deepEqual(reached, [first(1), first(2)]);
      const focus = await button.evaluate((node) => {
        const box = node.getBoundingClientRect();
        const list = node.closest('[data-testid="entries"]');
        const { top, bottom } = list.getBoundingClientRect();
        return [
          node === document.activeElement,
          box.top >= top && box.bottom <= bottom,
        ];
      });
      assert.deepEqual(focus, [true, true]);
      ok(width + ": a page comes for a reader without a pointer");

      // Several events can arrive before the page that the first one asked for.
      // Stay in a long reply, because the list draws first if it has to hold
      // another row. The window ends where that asks for a page.
      await again();
      const [long_, from] = await list.evaluate((list) => {
        const edge = list.firstElementChild.getBoundingClientRect().top;
        for (const row of list.querySelectorAll('[data-testid^="entry-"]')) {
          const { top, height } = row.getBoundingClientRect();
          if (top - edge > 500 && height > 700)
            return [row.dataset.testid, Math.round(top - edge)];
        }
      });
      const size = page.viewportSize();
      const other = from + 80 - (await place()).height;
      await page.setViewportSize({ width, height: size.height + other });
      await rest(300);
      await wheel(from + 120 - (await place()).top);
      await rest(300);
      let held;
      const once = await firsts(async () => {
        held = await list.evaluate((list, id) => {
          list.scrollTop -= 80;
          // Each is further apart than the pause that the list may leave out.
          for (let i = 0; i < 5; i++) {
            list.dispatchEvent(new Event("scroll"));
            const next = performance.now() + 20;
            while (performance.now() < next);
          }
          const row = list.querySelector(`[data-testid="${id}"]`);
          return (
            row.getBoundingClientRect().top - list.getBoundingClientRect().top
          );
        }, long_);
      });
      assert.deepEqual(once, [first(1), first(2)]);
      const now = await ui.top(long_);
      assert(Math.abs(now - held) <= 1, `${long_}: ${held}, ${now}`);
      ok(width + ": several scroll events ask for one page");
      await ui.close();
    }

    // The console, with turns of its own. The first of them are from the day
    // before, and the reply of turn 39 came after midnight.
    const midnight = new Date().setHours(0, 0, 0, 0);
    const count = 72;
    const console_ = async (name, options) => {
      const ui = await client(name, options);
      await ui.rewrite((state) => {
        state.timeline.length = 0;
        for (let i = 0; i < count; i++) {
          const at = midnight + (i < 40 ? i - 40 : i / 1000);
          asked(state, "page" + i, 1, at, i === 39 ? midnight : at);
        }
      });
      data.subject("signal", fresh("Signal"));
      await ui.knows("reply-page71");
      await ui.item("entry-ask-page71").waitFor();
      await ui.rest();
      return ui;
    };
    const ask = (i) => "entry-ask-page" + i;
    /** Which turn is the first one, and how much is above the screen. */
    const above = async (ui) => {
      const [row] = await ui.firsts(() => {}, 0);
      return [Number(row.slice(ask("").length)), await ui.place()];
    };
    /** The rows fill the screen and one more above it, with no page too many. */
    const filled = async (ui, label) => {
      const [turn, { top, height, left }] = await above(ui);
      assert(left <= 1, label + " is at the end");
      assert(top >= height, `${label}: ${top} above ${height}`);
      if (turn + 18 === count) return turn;
      const boxes = [turn, turn + 18].map((i) => ui.item(ask(i)).boundingBox());
      const [from, to] = await Promise.all(boxes);
      const last = to.y - from.y;
      assert(top - last < height, `${label}: ${top - last} was enough`);
      return turn;
    };
    {
      const ui = await console_("paging-first", { width: 1440 });
      const { firsts, path } = ui;
      await foldAll(ui, "fold");
      await ui.rest();
      // Each is the first row of its page, and the screen begins with it. Turn
      // 50 has a line above it and turn 40 the day.
      for (const turn of [50, 40]) {
        let way;
        const seen = await firsts(async () => {
          // The mark beside the text. The row itself can begin above a line.
          const mark = "fold-ask-page" + turn;
          way = await path(mark, () => ui.open("main", "ask-page" + turn));
        });
        assert.deepEqual(seen.slice(-2), [ask(turn), ask(turn - 18)]);
        assert(way.length, "the row was seen");
        assert(
          Math.max(...way) - Math.min(...way) <= 1,
          `the first row ${turn} moved: ${way}`,
        );
        await ui.shot("first-" + turn);
        // Begin with the last page again.
        await ui.item("latest").click();
        await until(async () => (await ui.place()).left <= 1, "the end");
        await ui.rest();
        await ui.open("notes");
        await ui.open("main");
      }
      ok("the first row of a page stays when others come above it");

      // Folding takes away what was above the reader. One page fills it.
      await foldAll(ui, "unfold");
      await ui.rest();
      const { top, height } = await ui.place();
      await ui.wheel(1.3 * height - top);
      const text = await ui.list.evaluate((list) => {
        const edge = list.getBoundingClientRect().top;
        return [...list.querySelectorAll('[data-testid^="entry-ask-"]')].find(
          (row) => row.getBoundingClientRect().top > edge,
        ).dataset.testid;
      });
      const [before] = await above(ui);
      const fold = await firsts(() =>
        ui.still(text, "folding close to the first row", () =>
          foldAll(ui, "fold"),
        ),
      );
      assert.deepEqual(fold, [ask(before), ask(before - 18)]);
      await ui.close();
      ok("one page comes after all turns were folded, not on the way");
    }
    {
      const ui = await console_("paging-short", { width: 1440, motion: true });
      const { page, rest, opacity } = ui;
      await foldAll(ui, "fold");
      await rest();
      const low = await filled(ui, "a folded conversation");
      // Higher than a page of folded turns.
      const fades = await opacity('[data-testid^="entry-"]', () =>
        page.setViewportSize({ width: 1440, height: 2400 }),
      );
      assert(
        fades.every((v) => v === undefined || v === 1),
        "older rows fade: " + fades,
      );
      const high = await filled(ui, "a higher window");
      assert(high < low);
      ok("older messages do not fade in as if they were new");

      // Begin with the last page again, whose open turns fill the window.
      await foldAll(ui, "unfold");
      await ui.open("notes");
      await ui.open("main");
      await rest();
      const open = await filled(ui, "an open conversation");
      assert(open > high);
      await ui.pinned("folding everything at the end", () =>
        foldAll(ui, "fold"),
      );
      const folded = await filled(ui, "all turns folded");
      assert.equal(folded, high);
      await rest(1500);
      assert.equal((await above(ui))[0], folded, "it stops");
      await ui.shot("folded");
      ok("a conversation shorter than the screen fills it and stops");

      // It is filled before anybody sees it, also if it does not fade in. The
      // last page ends far above the lower edge of this window.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width: 1440, height: 3200 });
      await ui.open("notes");
      await page.evaluate(() => {
        // How far the end is from its place in each painted frame.
        window.shown = [];
        const observer = new IntersectionObserver(([tail]) => {
          const list = tail.target.closest('[data-testid="entries"]');
          let opacity = tail.target.isConnected ? 1 : 0;
          for (let n = list; n; n = n.parentElement)
            opacity *= getComputedStyle(n).opacity;
          if (!opacity) return;
          const { bottom } = list.getBoundingClientRect();
          window.shown.push(
            Math.round(tail.boundingClientRect.bottom - bottom),
          );
        });
        (function next() {
          observer.disconnect();
          const list = document
            .querySelector('[data-testid^="entry-ask-page"]')
            ?.closest('[data-testid="entries"]');
          if (list) observer.observe(list.firstElementChild.lastElementChild);
          requestAnimationFrame(next);
        })();
      });
      await ui.open("main");
      await rest();
      const shown = await page.evaluate(() => window.shown);
      assert(shown.length > 10);
      assert(
        shown.every((y) => Math.abs(y) <= 1),
        "it was seen before: " + shown,
      );
      await filled(ui, "a conversation that opens");
      ok("it is full in the first frame that shows it");
      await ui.close();
    }
    {
      // Nothing older is left.
      const ui = await client("paging-all", { width: 1440 });
      long(data, "few", 20);
      data.subject("few", "Few notes");
      await ui.page.setViewportSize({ width: 1440, height: 9000 });
      await ui.open("few");
      const [row] = await ui.firsts(() => {}, 800);
      assert.equal(row, "entry-ask-few0");
      await ui.close();
      ok("a short conversation shows all of it");
    }
  },

  async folding() {
    const ui = await client("folding");
    const { page, item, place, wheel, still, pinned, rest } = ui;
    // The console folds every turn but the last ones of its own.
    const ask = (i) => "entry-ask-notes" + i;
    await item("open-ask-notes999").waitFor();
    assert((await place()).left <= 1);
    await ui.shot("folded");
    const request = item(ask(999));
    const result = item("entry-reply-notes999");
    // No button promises to unfold the turn of a project. Each line is a link,
    // and the tab key stops at one of them.
    assert.equal(await request.getByRole("button").count(), 0);
    const [asks, says] = [request, result].map((row) => row.getByRole("link"));
    assert.match(
      await asks.getAttribute("aria-label"),
      /^You .*Request 999: .* · Field notes$/s,
    );
    assert.match(await says.getAttribute("aria-label"), /^Claude/);
    assert.deepEqual([await asks.count(), await says.count()], [1, 1]);
    assert.deepEqual(
      [
        await asks.getAttribute("tabindex"),
        await says.getAttribute("tabindex"),
      ],
      ["-1", "0"],
    );
    const boxes = await Promise.all(
      [request, asks, says, result].map((part) => part.boundingBox()),
    );
    const [above, line, reply, below] = boxes;
    assert(Math.abs(above.y + above.height - below.y) <= 1, "one surface");
    assert(line.height >= 44 && reply.height >= 44, "both lines are targets");
    // All of the card answers a press, from edge to edge.
    for (const part of [line, reply]) {
      assert(Math.abs(part.x - below.x) <= 1);
      assert(Math.abs(part.width - below.width) <= 1);
    }
    assert(Math.abs(line.y + line.height - reply.y) <= 1, "no gap");
    // The text of the request begins where the state of the result does.
    const start = (part) => part.evaluate((n) => n.getBoundingClientRect().x);
    const [asked, came] = await Promise.all([
      start(request.getByText(/^Request 999: /).first()),
      start(says.locator(":scope > *").first()),
    ]);
    assert(Math.abs(asked - came) < 1, `one edge: ${asked} and ${came}`);
    assert(asked - below.x <= 16, "at the inner edge of the card");
    ok("a folded turn of a project is one target without an arrow");

    // At the end, where the list would otherwise follow the new text. React
    // draws on a message to itself, which takes some frames on a busy page.
    for (const late of [0, 120]) {
      await page.evaluate((late) => {
        const { prototype } = MessagePort;
        const post = (window.post ??= prototype.postMessage);
        prototype.postMessage = late
          ? function (...message) {
              setTimeout(() => post.apply(this, message), late);
            }
          : post;
      }, late);
      const label = `a fold at the end, drawn after ${late} ms`;
      const button = item("fold-ask-notes999");
      await still(ask(999), label, () => ui.unfold("notes999"));
      assert.equal(await button.getAttribute("aria-expanded"), "true");
      assert.equal(await button.getAttribute("aria-label"), "Fold turn");
      await ui.shot("end-true");
      await still(ask(999), label, () => button.click());
      assert.equal(await button.count(), 0);
      await ui.shot("end-false");
    }
    await page.evaluate(() => {
      MessagePort.prototype.postMessage = window.post;
    });
    await item("latest").waitFor({ state: "detached" });
    await wheel(-1500);
    const name = await ui.list.evaluate((list) => {
      const { top, height } = list.getBoundingClientRect();
      return [...list.querySelectorAll('[data-testid^="open-ask-"]')]
        .find((n) => n.getBoundingClientRect().top > top + height / 3)
        .dataset.testid.slice("open-ask-".length);
    });
    const middle = "entry-ask-" + name;
    const fold = item("fold-ask-" + name);
    await still(middle, "unfolding in the middle", () => ui.unfold(name));
    await still(middle, "folding in the middle", () => fold.click());
    ok("the row stays while its turn unfolds and folds");

    // Whatever is pressed on the card, the project opens at the reply. The
    // turn stays folded.
    const before = await ui.top(middle);
    const float = item("float");
    const card = item("open-ask-" + name);
    const { width } = await card.boundingBox();
    for (const [part, position] of [
      [card, { x: 4, y: 22 }],
      [card, { x: width - 4, y: 40 }],
      [card.getByText("Field notes")],
      [item("open-reply-" + name)],
    ]) {
      await part.click({ position });
      await float.getByText(`Reply ${name} begins here.`).waitFor();
      await float.getByTestId("highlight").waitFor();
      await page.keyboard.press("Escape");
      await float.waitFor({ state: "detached" });
      assert.equal(await fold.count(), 0);
      assert.equal(await ui.top(middle), before);
    }
    ok("a press on a folded turn opens its project and moves nothing");

    // The turn survives a visit to another conversation, with its place.
    await ui.unfold(name);
    await fold.waitFor();
    await ui.open("notes");
    await ui.open("main");
    assert(Math.abs((await ui.top(middle)) - before) <= 1);
    assert.equal(await fold.getAttribute("aria-expanded"), "true");
    const left = (await fold.boundingBox()).x - (await ui.list.boundingBox()).x;
    assert(left < 24, "the arrow is at the left edge: " + left);
    await fold.click();
    ok("an unfolded turn stays unfolded");

    await item("latest").click();
    await item("open-ask-notes999").waitFor();
    // The list holds the pressed row until it has landed. Only then does it
    // follow what comes next.
    await item("latest").waitFor({ state: "detached" });

    // The first line is the byline on an open message, the preview when folded.
    data.exchange("own", "Which checks are open?", "None of them.");
    data.entries({
      id: "reply-own",
      subject: "main",
      run: "own",
      role: "Aeolus",
      text: "None of them.",
    });
    const own = item("fold-ask-own");
    await own.waitFor();
    const beside = async (label) => {
      await rest();
      const words =
        (await own.getAttribute("aria-expanded")) === "true"
          ? item("entry-ask-own").getByText("You", { exact: true })
          : page.getByText("Which checks are open?", { exact: true });
      const [mark, line, row] = await Promise.all([
        own.boundingBox(),
        words.boundingBox(),
        item("entry-ask-own").boundingBox(),
      ]);
      const middle = mark.y + mark.height / 2;
      const off = middle - (line.y + line.height / 2);
      assert(Math.abs(off) <= 2, `${label} is ${off} beside its line`);
      assert(mark.x + mark.width <= line.x, label + " covers nothing");
      return [Math.round(middle - row.y), mark.x];
    };
    assert.equal(await own.getAttribute("aria-expanded"), "true");
    const open = await beside("the open mark");
    const copy = await item("entry-ask-own")
      .getByRole("button", { name: "Copy" })
      .boundingBox();
    const mark = await own.boundingBox();
    assert(mark.x + mark.width <= copy.x + 1, "both have their full size");
    await own.click();
    await until(
      async () => (await own.getAttribute("aria-expanded")) === "false",
      "the turn folds",
    );
    assert.deepEqual(await beside("the folded mark"), open);
    ok("the turn control stays beside the byline or preview");
    // The fixture sends this last reply while the previous press may
    // still hold the list. Bring it into view before measuring the press.
    // An automatic scroll by the driver would be part of the sample.
    await wheel(1000);
    await until(async () => (await place()).left <= 1, "the last reply");
    // Its result leads nowhere, so it unfolds the turn and is what stays.
    await still("entry-reply-own", "a press on the text", () =>
      item("entry-reply-own").getByText("None of them.").click(),
    );
    assert.equal(await own.getAttribute("aria-expanded"), "true");
    ok("the result of the console itself unfolds its turn");
    await ui.close();
  },

  /**
   * A press decides where the list is, also if the scroll view reports the new
   * size of its content long after that or after something else has come. Each
   * time the end is so close below the screen that the list may follow it.
   */
  async holding() {
    for (const width of [700, 1440]) {
      const ui = await scripted("holding-" + width, { width });
      const { page, item, list, place, rest } = ui;
      const answer = (id) => [id, { ...next[1], answer: "Two are open." }];
      ui.alone = true;
      ui.more = [answer("first")];
      await ui.begin();
      const row = "fold-first";
      // From here on a report can wait until the test asks for it.
      await list.evaluate((list) => {
        const content = list.firstElementChild;
        let report = content.__reactLayoutHandler;
        const waiting = [];
        window.late = false;
        window.report = () => {
          const events = waiting.splice(0);
          if (!events.length) return false;
          for (const event of events) report(event);
          // Android repeats a report with another rounding.
          const { layout } = events.at(-1).nativeEvent;
          const again = { ...layout, height: layout.height + 0.4 };
          report({ nativeEvent: { layout: again } });
          return true;
        };
        Object.defineProperty(content, "__reactLayoutHandler", {
          get: () => (event) =>
            window.late ? waiting.push(event) : report(event),
          set: (next) => (report = next),
        });
      });
      const late = (on) => page.evaluate((on) => (window.late = on), on);
      // The browser measures with a frame, which can be late.
      const reported = () => page.waitForFunction(() => window.report());
      const open = async (expanded) => {
        const now = await item(row).getAttribute("aria-expanded");
        if (now === String(expanded)) return;
        await item(row).click();
        await rest(350);
      };
      /**
       * Start at the beginning, with a window that ends about 30 points above
       * the end after a press on the turn.
       */
      let { height } = page.viewportSize();
      const begin = async (expanded) => {
        await late(false);
        await open(!expanded);
        const { left, top } = await place();
        height += Math.round(left + top) - 30;
        await page.setViewportSize({ width, height });
        await open(expanded);
        await ui.wheel(-800);
        await rest(200);
        assert.equal((await place()).top, 0);
      };
      const held = (label, change) =>
        ui.still(
          row,
          `${width} ${label}`,
          async () => {
            await item(row).click();
            await rest(300);
            await change?.();
          },
          300,
        );
      const near = async (label) => {
        const { left } = await place();
        assert(left > 5 && left < 55, `${label} leaves ${left}`);
      };

      for (const [name, expanded] of [
        ["unfolding", false],
        ["folding", true],
      ]) {
        await begin(expanded);
        await held(name);
        await near(name);
        await begin(expanded);
        await late(true);
        await held(name + ", reported late", reported);
        await near(name);
        // Nothing is left to wait for, and the list follows what comes next.
        await item("latest").waitFor({ state: "detached" });
      }
      ok(width + ": the report of its size moves no pressed row");

      await begin(false);
      await late(true);
      await held("a message before the report", async () => {
        ui.more.push(answer("second"));
        ui.publish();
        await item("entry-second").waitFor({ state: "attached" });
        await rest(300);
        await reported();
      });
      assert((await place()).left > 60);
      ui.more.pop();
      ui.publish();
      await item("entry-second").waitFor({ state: "detached" });
      await begin(false);
      await late(true);
      await held("a card in place of the block", async () => {
        await dispatched(ui);
        await reported();
      });
      await near("the card");
      ok(width + ": nor does what comes before the report");

      await late(false);
      await item("latest").waitFor({ state: "detached" });
      ui.more.push(answer("third"));
      ui.publish();
      await item("entry-third").waitFor({ state: "attached" });
      await until(async () => (await place()).left <= 1, "the end");
      await ui.close();
      ok(width + ": what comes after it is followed");
    }
  },

  /** Folding or unfolding every turn leaves the reader where they are. */
  async foldingAll() {
    const ui = await client("folding-all");
    const { item, place, wheel, still, pinned, rest } = ui;
    // The first and the last turn of the page.
    const [first, last] = ["notes988", "notes999"];
    // The font of code arrives with the first code block and changes its height.
    await ui.open("notes");
    await ui.open("main");
    await item("open-ask-" + last).waitFor();
    const all = (action) => foldAll(ui, action);
    const open = async (name) => (await item("fold-ask-" + name).count()) > 0;
    const height = async () => {
      await rest(300);
      return ui.list.evaluate((n) => n.scrollHeight);
    };
    // A turn of the console itself starts unfolded.
    await all("fold");
    const folded = await height();
    await pinned("unfolding all at the end", () => all("unfold"));
    assert.equal(await open(last), true);
    const unfolded = await height();
    assert(unfolded > folded + 3000, `${folded} -> ${unfolded}`);
    await pinned("folding all at the end", () => all("fold"));
    assert.equal(await open(last), false);
    assert.equal(await height(), folded);
    ok("the end stays at the end while all turns unfold and fold");

    // Put the start of the row just below the edge. Depending on the
    // font, padding and row height a fixed wheel delta could put either
    // half of a card there. They have independent anchors.
    const align = async (id) => {
      await wheel((await ui.top(id)) - 12);
      await until(async () => Math.abs((await ui.top(id)) - 12) <= 1, id);
    };
    const ask = "entry-ask-notes992";
    const request = "notes992";
    await align(ask);
    assert(
      (await ui.top("entry-ask-" + first)) < 0,
      "the list is away from the beginning",
    );
    await still(ask, "unfolding all", () => all("unfold"));
    assert.equal(await open(request), true);
    await ui.shot("unfolded");
    await still(ask, "folding all", () => all("fold"));
    assert.equal(await open(request), false);
    await ui.shot("folded");
    ok("the request on the screen stays while all turns unfold and fold");

    const answer = "entry-reply-notes992";
    await align(answer);
    await still(answer, "unfolding at the result", () => all("unfold"));
    assert.equal(await open(request), true);
    await still(answer, "folding at the result", () => all("fold"));
    assert.equal(await open(request), false);
    ok("a folded result at the edge keeps its place too");

    // Deep in a reply only its request remains, which is then at the top.
    await all("unfold");
    await rest();
    const { height: screen } = await place();
    const reply = item("entry-reply-notes989");
    await reply.evaluate((row) => {
      const list = row.closest('[data-testid="entries"]');
      const edge = list.getBoundingClientRect().top;
      list.scrollTop += row.getBoundingClientRect().top - edge + 60;
    });
    await rest(300);
    const { height: tall } = await reply.boundingBox();
    assert(tall > screen + 60, `${tall} fills ${screen}`);
    await all("fold");
    await rest(300);
    const top = await ui.top("entry-ask-notes989");
    assert(Math.abs(top) <= 1, "the request is at " + top);
    // Turns that were not in sight are folded as well.
    assert.equal(await open(first), false);
    ok("a reader deep in a reply ends at its request");
    await ui.close();
  },

  /** A running turn has one height while it works, whatever it reports. */
  async working() {
    const started = Date.now() - 90000;
    const says = (text) => ({
      latest: { seq: 1, kind: "progress", text, at: Date.now() - 5000 },
    });
    const uses = (label) => ({
      current: { tool: "Bash", label, at: Date.now() - 3000 },
    });
    // Longer than a line, and as long as an update can be.
    const long = "Comparing the order of the exported records ".repeat(4);
    const helper = (slot, change) => ({
      slot,
      title: "Part " + slot,
      status: "running",
      ...change,
    });
    const team = (...items) => ({ subagents: { items } });
    const job = (id, change) => ({
      id: "part-" + id,
      subject: "orders",
      parent: "busy",
      executor: "codex",
      attempt: "one",
      status: "running",
      started,
      text: "Do " + id,
      member: { name: id },
      ...change,
    });
    const wait = {
      attempt: "one",
      reason: "The nightly build",
      deadline: Date.now() + 3600000,
    };
    const batch = {
      status: "delegated",
      group: { jobs: ["part-queue", "part-tests"] },
      parallel: { limits: { global: 3, project: 3 }, running: 2 },
    };
    // Whatever comes or goes here is a text on one of the lines of the card.
    // The first state of a group settles before the frames are measured.
    const groups = {
      "a turn": [
        [{}, "No update yet"],
        [{ activity: uses("pnpm test") }, "pnpm test"],
        [{ activity: says("Read the queue") }, "Progress · Read the queue"],
        [{ activity: { ...says(long), ...uses(long) } }, /^Progress · Comp/],
        [{ activity: { requestStartedAt: started } }, "Waiting for model"],
        [{ activity: says("Done"), externalWait: wait }, /^The nightly build/],
        [{ status: "waiting" }, "Waiting for reply"],
        [{ nativeQuotaRetryAt: Date.now() + 3600000 }, /^Client retry at/],
        [{ status: "waiting_quota" }, "Waiting for quota"],
      ],
      subagents: [
        [{ activity: team(helper(1), helper(2)) }, "Part 1"],
        [
          {
            activity: {
              ...uses("cargo test"),
              ...team(
                helper(1, {
                  step: "command",
                  tokens: 12400,
                  title: long.slice(0, 80),
                }),
                helper(2, { status: "failed", tokens: 900 }),
              ),
            },
          },
          "Failed · Part 2",
        ],
      ],
      jobs: [
        [batch, "Jobs 2 · Workers 2/3", [job("queue"), job("tests")]],
        [
          { ...batch, activity: says(long) },
          "cargo test",
          [
            job("queue", { activity: uses(long) }),
            job("tests", { activity: uses("cargo test") }),
          ],
        ],
        [
          batch,
          /^The nightly build/,
          [job("queue"), job("tests", { externalWait: wait })],
        ],
      ],
    };
    for (const width of [700, 1360]) {
      const ui = await client("working-" + width, { width });
      const card = ui.item("run-busy");
      let now = {};
      let jobs = [];
      await ui.rewrite((state) => {
        state.subjects.push({ id: "orders", title: "Order queue", cwd: "/o" });
        const run = state.runs.push({
          id: "busy",
          subject: "orders",
          architect: "claude",
          attempt: "one",
          status: "running",
          started,
          text: "Check the order queue",
          ...now,
        });
        state.runs.push(...jobs);
        const asked = (id, text, change) => {
          state.entries.push({ id, subject: "main", run: id, role: "You" });
          return (
            state.exchanges.push({ id, text, status: "done", ...change }) - 1
          );
        };
        state.timeline.push(
          {
            exchange: asked("order", "Check the order queue", {
              kind: "dispatch",
              subject: "orders",
              run: "busy",
              answer: "Dispatched · Order queue · Press Enter to view",
            }),
            entries: [],
            run: run - 1,
          },
          {
            exchange: asked("next", "Which checks are open?", {
              kind: "status",
              answer: "Only the nightly one.",
            }),
            entries: [],
          },
        );
      });
      const publish = () => data.subject("signal", fresh("Signal"));
      const around = ["entry-order", "run-busy", "entry-next"];
      for (const [name, [first, ...rest]] of Object.entries(groups)) {
        const show = async ([change, text, parts = []]) => {
          now = change;
          jobs = parts;
          publish();
          await card.getByText(text, { exact: true }).first().waitFor();
        };
        await show(first);
        await ui.rest(300);
        await ui.shot(name.replace(" ", "-"));
        for (const state of [...rest, first])
          await ui.fixed(around, `${width} ${name}, ${state[1]}`, () =>
            show(state),
          );
      }
      // The card shows the work, so the note that began it has no room.
      assert.equal(await ui.page.getByText(/^Dispatched/).count(), 0);
      await ui.page.getByText("Only the nightly one.").waitFor();
      await ui.close();
    }
    ok("a running card keeps its height while updates and tools change");
  },

  /** What stands below a message until the console has answered it. */
  async consoleTurn() {
    for (const width of [390, 1440]) {
      const ui = await scripted("turn-" + width, { width, motion: true });
      const { page, item, fixed } = ui;
      ui.more = [next];
      ui.publish();
      await item("entry-next").waitFor();
      await ui.rest();
      assert.equal(ui.reads.length, 0, "asked without a block");

      await ui.begin();
      await ui.says("Working");
      const box = await ui.block.boundingBox();
      const dispatch = [
        ["received", "Received"],
        ["history", "Tidying history"],
        ["thinking", "Thinking"],
      ];
      await fixed(
        around,
        width + " the first steps",
        async () => {
          for (const [phase, word] of dispatch) {
            ui.report(phase);
            await ui.says(word);
          }
        },
        200,
      );
      // Nothing outside of the block changes while the words roll, and the
      // snapshot is not read again.
      await page.evaluate((block) => {
        const list = document.querySelector('[data-testid="entries"]');
        window.outside = [];
        window.told = 0;
        new MutationObserver((changes) => {
          for (const { target } of changes) {
            const node = target.nodeType === 1 ? target : target.parentElement;
            if (!node.closest(block)) window.outside.push(node.outerHTML);
            if (node.closest("[aria-live]")) window.told++;
          }
        }).observe(list, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
        });
      }, block);
      const { snapshots } = ui;
      await fixed(
        around,
        width + " the thinking",
        async () => {
          await think(ui, 20, 260);
          assert.equal(ui.snapshots, snapshots, "a snapshot was read");
          await ui.says("Thinking");
          ui.report("thinking", { tokens: 1234 });
          await ui.says(/^about 1,200 tokens/);
          ui.report("reading", { text: "Read the last report." });
          await ui.says("Reading");
          ui.report("pondering", { text: "Read the last report." });
          await ui.says("Working");
          ui.report("dispatching", { text: "Read the last report." });
          await ui.says("Dispatching");
        },
        200,
      );
      const outside = await page.evaluate(() => [window.outside, window.told]);
      assert.deepEqual(outside, [[], 0]);
      ok(width + " nothing moves or is drawn again while the console thinks");

      // The card stands in the same place from one frame to the next.
      await fixed(around, width + " the card", () =>
        never(ui, () => dispatched(ui), 400),
      );
      const card = await item("run-busy").boundingBox();
      for (const side of ["x", "y", "width", "height"])
        assert(Math.abs(card[side] - box[side]) < 0.1, side);
      assert.equal(await page.getByText(/^Dispatched/).count(), 0);
      assert.equal(await ui.block.count(), 0);
      const reads = ui.reads.length;
      await ui.rest(1200);
      assert.equal(ui.reads.length, reads, "asked after the last block");
      assert.equal(ui.most, 1);
      ok(width + " the card of the turn takes the place of the block");
      await ui.close();
    }

    {
      const ui = await scripted("turn-end", { width: 390, motion: true });
      const { page, list, item } = ui;
      const inside = async () => {
        const box = await ui.block.boundingBox();
        const { y, height } = await list.boundingBox();
        assert(box.y >= y && box.y + box.height <= y + height + 0.5);
      };
      // The last row of the conversation, which follows it.
      await ui.pinned("a new block", ui.begin);
      await inside();
      ui.report("thinking", { text: thoughts.slice(0, 30) });
      await ui.says(thoughts.slice(0, 30));
      const text = (end) => thoughts.repeat(2).slice(0, end);
      const words = ui.thinking.getByText(/^The request/);
      // How far the text has rolled in each frame, from now on.
      await ui.thinking.evaluate((room) => {
        window.rolled = [];
        (function look() {
          const edge = room.getBoundingClientRect();
          const all = [...room.querySelectorAll("*")].map((n) =>
            n.getBoundingClientRect(),
          );
          // The edges of the text itself, which is the tallest.
          const { top, bottom } = all.sort((a, b) => b.height - a.height)[0];
          window.rolled.push([edge.top - top, bottom - edge.bottom]);
          if (room.isConnected) requestAnimationFrame(look);
        })();
      });
      const rolled = () => page.evaluate(() => window.rolled);
      assert.deepEqual((await rolled())[0], [0, 0]);
      // From three lines on, the first ones leave at the top until the newest
      // one is at the bottom. One long frame can hide the way there, and then
      // the next words show it.
      const ways = [];
      for (const end of [190, 250, 310, 370]) {
        const before = await rolled();
        const from = before.at(-1)[0];
        ui.report("thinking", { text: text(end) });
        await until(
          async () => (await words.textContent()) === text(end).trimEnd(),
          "the words up to " + end,
        );
        await until(async () => {
          const [above, below] = (await rolled()).at(-1);
          return above > from + 0.5 && Math.abs(below) < 0.5;
        }, "the newest line is at the bottom");
        const way = (await rolled()).slice(before.length).map(([y]) => y);
        ways.push(way);
        const to = way.at(-1);
        if (way.some((y) => y > from + 0.5 && y < to - 0.5)) break;
        assert(end < 370, "it jumps: " + ways.join(" | "));
      }
      await inside();
      await ui.shot("rolled");
      // It is text and nothing else.
      ui.report("thinking", {
        text: "**bold** [link](https://example.com) <b>x</b>\u001b[31m red",
      });
      await ui.says("**bold** [link](https://example.com) <b>x</b> red");
      assert.equal(await ui.thinking.locator("a, b, strong").count(), 0);
      ok("the last two lines stay in sight and older ones roll away");

      // A screen reader hears one sentence and none of the rest.
      const heard = await list.ariaSnapshot();
      assert.equal(heard.split("Console is working").length, 2, heard);
      for (const silent of ["Thinking", "bold", "Working"])
        assert(!heard.includes(silent), silent + " in " + heard);
      assert.equal(
        await ui.block.locator("[aria-live]").getAttribute("aria-live"),
        "polite",
      );
      ok("a screen reader hears once that the console is at work");

      // Two more messages wait behind this one.
      ui.more = [
        ["second", { status: "queued" }],
        ["third", { status: "queued" }],
      ];
      ui.publish();
      const waiting = item("work-second");
      await waiting.getByText("Received", { exact: true }).waitFor();
      await item("work-third").getByText("Received").waitFor();
      assert.equal(await angle(waiting), "none");
      const first = await angle(ui.block);
      await ui.rest(100);
      assert.notEqual(await angle(ui.block), first);
      await ui.shot("waiting");
      ok("a message that waits has a block that stands still");
      ui.more = [];
      ui.publish();
      await waiting.waitFor({ state: "detached" });

      // One change of the height for whatever else comes of it.
      for (const [name, change, text] of [
        [
          "an answer",
          { status: "done", kind: "status", answer: "Two are open." },
          "Two are open.",
        ],
        [
          "a failure",
          { status: "done", kind: "failed", answer: "No model answered." },
          "No model answered.",
        ],
        [
          "a cancellation",
          { status: "done", kind: "interrupted", answer: "Stopped here." },
          "Stopped here.",
        ],
      ]) {
        await ui.begin();
        const places = await ui.path("entry-order", async () => {
          ui.order = change;
          ui.publish();
          await page.getByText(text, { exact: true }).waitFor();
        });
        assert(places.length <= 2, `${name}: ${places}`);
        assert((await ui.place()).left <= 1);
        assert.equal(await ui.block.count(), 0);
      }
      ok("an answer, a failure and a cancellation replace it in one step");

      // A reader further up keeps the place.
      await ui.begin();
      ui.report("thinking", { text: text(60) });
      await ui.wheel(-120);
      const middle = await ui.middle();
      await ui.still(middle, "a reader further up", async () => {
        await think(ui, 60, 180, 40, 200);
        await dispatched(ui);
      });
      ok("a reader further up is not moved");
      await ui.close();
    }

    for (const width of [700, 1440])
      for (const [theme, language] of [
        ["light", "en"],
        ["dark", "zh-CN"],
      ]) {
        const name = `turn-${width}-${theme}`;
        const ui = await scripted(name, { width, theme, language });
        const say = (en, zh) => ui.says(language === "en" ? en : zh);
        ui.more = [next];
        await ui.begin();
        ui.report("received");
        await say("Received", "已收到");
        await ui.shot("received");
        ui.report("thinking", { text: thoughts });
        await say("Thinking", "思考中");
        await ui.shot("text");
        ui.report("thinking", { tokens: 1234 });
        await say(/^about 1,200 tokens/, /^已思考约 1,200 个令牌/);
        await ui.shot("tokens");
        ui.report("dispatching", { text: thoughts });
        await say("Dispatching", "派发中");
        await ui.shot("dispatching");
        await dispatched(ui);
        await ui.shot("card");
        await ui.close();
      }
    ok("both widths, themes and languages of a console turn");
  },

  /** When a client asks what the console does. */
  async consoleReads() {
    const ui = await scripted("turn-requests", {});
    const { page, wheel, item } = ui;
    const quiet = async (label, time = 1300) => {
      // A request that is under way may still arrive.
      await ui.rest(100);
      const { length } = ui.reads;
      await ui.rest(time);
      assert.equal(ui.reads.length, length, "asked " + label);
    };
    const busy = (label) => {
      const { length } = ui.reads;
      return until(() => ui.reads.length > length + 1, "asked " + label);
    };
    await ui.begin();
    ui.report("thinking", { text: "Look." });
    await busy("with a block");
    // The first snapshot of a new page has a turn that runs already. The page
    // also reads the usage in its header. An answer to that never comes and
    // delays nothing, and the block does not ask for it.
    ui.usage = true;
    let usage = 0;
    await page.route("**/v1/quota*", () => void usage++);
    await page.reload();
    await ui.says("Look.");
    await busy("while the usage is read");
    assert.equal(usage, 1);
    const visibility = (state) =>
      page.evaluate((state) => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => state,
        });
        document.dispatchEvent(new Event("visibilitychange"));
      }, state);
    await visibility("hidden");
    await quiet("in the background");
    await visibility("visible");
    await busy("in the foreground");
    await wheel(-2500);
    await quiet("with the block out of sight");
    await item("latest").click();
    await busy("with the block in sight again");
    await ui.action("open", "notes");
    await quiet("from another conversation");
    await ui.action("open", "main");
    await ui.block.waitFor();
    await busy("back on the console");
    /** The time between the next requests. */
    const pauses = async (count) => {
      const from = ui.reads.length;
      await until(() => ui.reads.length > from + count, count + " requests");
      const reads = ui.reads.slice(from);
      return reads.slice(1, count + 1).map((at, i) => at - reads[i]);
    };
    // About twice a second.
    let gaps = await pauses(4);
    assert(
      gaps.every((gap) => gap > 450),
      "" + gaps,
    );
    // A slow answer delays the next request.
    ui.delay = 600;
    await busy("with slow answers");
    gaps = await pauses(2);
    assert(
      gaps.every((gap) => gap > 1050),
      "" + gaps,
    );
    assert.equal(ui.most, 1);
    ui.delay = 0;
    ok("one request at a time, and only for a block in sight");

    // Failures are asked again more slowly and shown nowhere.
    ui.expected.push("503");
    ui.fails = true;
    const [once, twice] = await pauses(2);
    assert(once > 950 && twice > 1900, `${once}, ${twice}`);
    await ui.says("Look.");
    assert.equal(await page.getByRole("alert").count(), 0);
    ui.fails = false;
    await busy("after failures");

    // An answer to an older question comes late.
    ui.report("dispatching", { text: "Look." });
    await ui.says("Dispatching");
    ui.turns[0] = { ...ui.turns[0], phase: "history", seq: 1 };
    await busy("for a late record");
    await ui.says("Dispatching");
    assert.deepEqual(
      await page.evaluate(() =>
        Object.values({ ...localStorage, ...sessionStorage }).filter((v) =>
          v.includes("Look."),
        ),
      ),
      [],
    );
    ok("failures and late records change nothing");

    // Another client deletes the conversation that the thinking quotes. The
    // daemon leaves the turn out, and an answer under way is from before.
    ui.report("thinking", { text: "Quoted." });
    await ui.says("Quoted.");
    ui.delay = 1500;
    const asked = ui.reads.length;
    await until(() => ui.reads.length > asked, "a slow request");
    await ui.rest(50);
    ui.turns = [];
    ui.deleted.push({ id: "gone", at: Date.now() });
    ui.publish();
    await ui.says("Working");
    ui.delay = 0;
    await busy("after a deletion");
    await ui.says("Working");
    assert.equal(await ui.block.getByText("Quoted.").count(), 0);
    ui.report("thinking", { text: "Look." });
    await ui.says("Look.");
    ok("a deletion ends what the console thinks");

    // Under reduced motion the time and the words go on.
    const clock = ui.block.getByText(/^\d+s$/);
    const [first, time] = [await angle(ui.block), await clock.textContent()];
    await ui.rest(1200);
    assert.equal(await angle(ui.block), first);
    await until(async () => (await clock.textContent()) !== time, "the time");
    ok("reduced motion keeps the sign still and the time going");
    await ui.close();

    const old = await scripted("turn-old", { offers: false });
    await old.begin();
    await old.says("Working");
    assert.match(await old.block.innerText(), /\d+s/);
    await old.rest(1200);
    assert.equal(old.reads.length, 0);
    ok("an older daemon is not asked, and its turn still shows the time");
    await old.close();
  },

  /** What news and a press do, and what only comes into sight does not. */
  async movement() {
    const ui = await client("movement", { motion: true });
    const { page, item, wheel, opacity } = ui;
    const id = "notes";
    const steady = (values, label) =>
      assert(
        values.every((v) => v === undefined || v === 1),
        `${label} fades: ${values}`,
      );
    const fades = (values, label) => {
      assert(
        values.some((v) => v > 0.02 && v < 0.98),
        `${label} does not fade: ${values}`,
      );
      assert.equal(values.at(-1), 1, label);
    };
    const messages = '[data-testid^="entry-"]';
    // Up to the list, which stays transparent until it is in place.
    steady(
      await opacity(messages, async () => {
        await ui.action("open", id);
        await item("entry-reply-notes999").waitFor();
        await ui.settled();
      }),
      "the first drawing",
    );
    steady(
      await opacity(messages, async () => {
        for (let i = 0; i < 6; i++) await wheel(-700);
      }),
      "a row reached by scrolling",
    );
    await item("latest").click();
    await until(async () => (await ui.place()).left <= 1, "the end");
    await ui.rest();
    const name = fresh("arrival");
    const reply_ = `[data-testid="entry-reply-${name}"]`;
    fades(
      await opacity(reply_, async () => {
        add(id, name, reply(name, 2));
        // Start the settling interval when the client has the row. A
        // database write can be a whole snapshot interval ahead of it.
        await page.locator(reply_).waitFor({ state: "attached" });
      }),
      "a message at the end",
    );
    assert((await ui.place()).left <= 1);
    // Not in sight, so there is nothing to show.
    await wheel(-900);
    const below = fresh("arrival");
    add(id, below, reply(below, 2));
    await page.getByRole("button", { name: /^New messages/ }).waitFor();
    steady(
      await opacity(`[data-testid="entry-reply-${below}"]`, () =>
        item("latest").click(),
      ),
      "a message that arrived out of sight",
    );
    ok("a message fades in only where the reader follows the end");

    await ui.action("open", "main");
    await ui.settled();
    await item("open-ask-notes999").waitFor();
    await ui.rest();
    const [asked, answered] = ["ask", "reply"].map(
      (role) => `[data-testid="entry-${role}-notes999"] > *`,
    );
    for (const [selector, change] of [
      [answered, () => ui.unfold("notes999")],
      [asked, () => item("fold-ask-notes999").click()],
    ])
      fades(await opacity(selector, change), "what unfolds or folds");
    steady(
      await opacity(messages, () => wheel(-2500)),
      "a folded turn reached by scrolling",
    );
    ok("a turn unfolds with a movement, scrolling shows none");

    // The button grows with the first letter.
    await item("draft").fill("");
    await ui.rest();
    const sign = '[data-testid="send"] > *';
    const grown = await opacity(sign, () => item("draft").fill("Go"));
    assert(grown[0] < 0.5);
    fades(grown, "the button to send");
    await item("draft").fill("");
    ok("the button to send follows the draft");
    await ui.close();
  },

  async opening() {
    const ui = await client("opening");
    const { page, item, entry, place, still } = ui;
    const id = "notes";
    // Far back in the history, from a link on the console.
    await item("open-ask-notes5")
      .waitFor({ state: "attached" })
      .catch(() => {});
    for (const [target, below] of [
      ["reply-notes5", false],
      ["ask-notes640", false],
      ["reply-notes12", true],
      ["reply-notes999", true],
    ]) {
      await ui.open(id, target);
      const box = await entry(target).boundingBox();
      const list = await ui.list.boundingBox();
      const top = box.y - list.y;
      // Whole in the middle, or from its first line.
      if (box.height < list.height)
        assert(top >= 0 && top + box.height <= list.height, target + " " + top);
      else assert(top >= 0 && top < 40, target + " " + top);
      assert.equal(
        await item("highlight").count(),
        1,
        target + " is highlighted",
      );
      // Enough to push it out of the page that it was the first row of.
      await still("entry-" + target, "messages after " + target, async () => {
        for (let i = 0; i < 4; i++) add(id, fresh("later"), reply("later", 4));
        await page.getByRole("button", { name: /^New messages/ }).waitFor();
      });
      if (below) await ui.shot(target);
    }
    await item("highlight").waitFor({ state: "detached" });
    ok("an entry opens anywhere in the history and stays");

    // Again, while it is open and scrolled away.
    await ui.open(id, "reply-notes300");
    await ui.wheel(3000);
    await ui.open(id, "reply-notes300");
    assert((await ui.top("entry-reply-notes300")) >= 0);
    assert.equal(await item("highlight").count(), 1);
    // A folded turn unfolds.
    await ui.open("main", "reply-notes990");
    await page.getByText("Reply notes990 begins here.").waitFor();
    assert.equal(
      await item("fold-ask-notes990").getAttribute("aria-expanded"),
      "true",
    );
    // The source leads from the console to the same request in its project.
    await item("highlight").waitFor({ state: "detached" });
    await item("entry-ask-notes990")
      .getByRole("link", { name: /Field notes/ })
      .click();
    const float = item("float");
    await float.getByText("Reply notes990 begins here.").waitFor();
    assert.match(
      await float.getByTestId("draft").getAttribute("placeholder"),
      /Field notes/,
    );
    await float.getByTestId("highlight").waitFor();
    await enter(page);
    await ui.settled();
    ok("a source opens its entry in the other conversation");

    // An entry that no longer exists.
    await item("highlight").waitFor({ state: "detached" });
    await still("entry-reply-notes990", "a missing entry", () =>
      ui.open(id, "reply-missing"),
    );
    assert.equal(await item("highlight").count(), 0);
    // Asked for from elsewhere, the conversation opens as without an entry.
    const before = await ui.top("entry-reply-notes990");
    await ui.open("main");
    await ui.open(id, "reply-missing");
    const { top, left } = await place();
    assert(top > 0 && left > 100);
    assert(Math.abs((await ui.top("entry-reply-notes990")) - before) <= 1);
    data.subject("unseen", "Nobody was here");
    data.entries(...turn("unseen", "unseen", "First", reply("unseen", 12)));
    await ui.open("unseen", "reply-missing");
    assert((await place()).left <= 1, "a first visit begins at the end");
    assert.equal(await item("highlight").count(), 0);
    ok("a missing entry opens the place that was left, or the end");
    await ui.close();
  },

  /**
   * The letters of a page can arrive after its text and then break the lines
   * elsewhere. Wider ones stand for those of the system, whatever they are.
   */
  async letters() {
    const id = "letters";
    long(data, id, 60);
    data.subject(id, "Late letters");
    const font = readFileSync(dir + "/geist.woff2").toString("base64");
    for (const width of [700, 1360]) {
      const ui = await client("letters-" + width, { width });
      const { page, item, place, rest } = ui;
      await page.addInitScript((font) => {
        if (location.protocol === "about:") return;
        const bytes = Uint8Array.from(atob(font), (c) => c.charCodeAt(0));
        const wide = new FontFace("Geist", bytes, {
          weight: "100 900",
          sizeAdjust: "150%",
        });
        window.letters = (own) =>
          document.fonts[own ? "delete" : "add"](wide) && undefined;
        const { late } = sessionStorage;
        if (!late) return;
        letters(false);
        if (late !== "opening") return;
        // Between the first movement of the list and the event about it.
        const { scroll } = Element.prototype;
        Element.prototype.scroll = function (...to) {
          Element.prototype.scroll = scroll;
          scroll.apply(this, to);
          setTimeout(letters, 0, true);
        };
      }, font);
      const reload = async (late) => {
        await page.evaluate((late) => {
          sessionStorage.late = late;
        }, late);
        await page.reload();
        await ui.settled();
      };
      const arrive = (own) => page.evaluate((own) => letters(own), own);
      const near = async (top, most, text) => {
        const now = await ui.top(tall);
        assert(Math.abs(now - top) <= most, `${width} ${text}: ${top}, ${now}`);
      };

      // In the middle of a message that is higher than the screen.
      const tall = "entry-reply-letters50";
      await ui.open(id, "reply-letters50");
      await reload("");
      const { height } = await item(tall).boundingBox();
      await ui.wheel(height / 2 - 100);
      await rest(500);
      const middle = await ui.top(tall);
      assert(middle < -200, "deep in the message: " + middle);
      await reload("after");
      const wide = (await item(tall).boundingBox()).height;
      assert(wide > height + 40, "other letters: " + [height, wide]);
      await near((middle * wide) / height, 2, "in other letters");
      for (const own of [true, false]) {
        const samples = await ui.frames(
          ['[data-testid="entries"]', `[data-testid="${tall}"]`],
          () => arrive(own),
          600,
        );
        const seen = samples.map(([list, row]) => {
          const high = row.bottom - row.top;
          return [high, row.top - list.top - (middle * high) / height];
        });
        assert.equal(new Set(seen.map(([high]) => high)).size, 2);
        assert(
          seen.every(([, off]) => Math.abs(off) <= 2),
          `${width}: the line moved: ${seen.map(([, off]) => Math.round(off))}`,
        );
      }
      await arrive(true);
      await rest(300);
      await near(middle, 1, "in the first letters again");
      for (let i = 0; i < 3; i++) {
        await reload("opening");
        await near(middle, 1, "with letters that arrive on the way");
        await rest(500);
        await near(middle, 1, "and after that");
      }
      ok(width + ": late letters leave the line of the reader in place");

      // Whoever scrolls at that moment moves by that much and no further.
      await reload("after");
      const before = await ui.top(tall);
      await ui.list.evaluate((list) => {
        list.scrollTop -= 40;
        letters(true);
      });
      await rest(500);
      await near(before + 40, 1, "after a scroll in the same frame");
      ok(width + ": late letters add nothing to a movement of the reader");

      await item("latest").click();
      await until(async () => (await place()).left <= 1, "the end");
      await rest(500);
      await reload("opening");
      assert(Math.abs((await place()).left) <= 1, "opened at the end");
      await reload("after");
      assert(Math.abs((await place()).left) <= 1, "the end in other letters");
      for (const own of [true, false])
        await ui.pinned("late letters", () => arrive(own));
      assert.equal(await item("latest").count(), 0);
      await ui.close();
      ok(width + ": late letters leave the end in place");
    }
  },

  /**
   * A phone turns, a window gets another size and a panel appears beside the
   * conversation. The reader stays at the same line, or at the end.
   */
  async turning() {
    const id = "turns";
    long(data, id, 30);
    data.subject(id, "Other widths");
    // Both panels are docked, then one, then none. Below 600 a project floats.
    const series = [900, 700, 620, 1360];
    const list = '[data-testid="entries"]';
    const row = "entry-reply-turns";
    async function reader(name, width) {
      const ui = await client("turning-" + name, { width });
      const { page } = ui;
      return Object.assign(ui, {
        turn: (width, height = 852) => page.setViewportSize({ width, height }),
        /**
         * From here on the sizes are reported late, as on a busy page. They
         * are measured only then.
         */
        late: () =>
          ui.list.evaluate((list) => {
            for (const node of [list, list.firstElementChild]) {
              let report = node.__reactLayoutHandler;
              const measured = () => {
                const { offsetWidth: width, offsetHeight: height } = node;
                report({ nativeEvent: { layout: { width, height } } });
              };
              Object.defineProperty(node, "__reactLayoutHandler", {
                get: () => () => setTimeout(measured, 120),
                set: (next) => (report = next),
              });
            }
          }),
        /**
         * The place that a new page would open. With `up` the reader moves by
         * that much and leaves before the browser reports the movement.
         */
        stored: (id, up = 0) =>
          ui.list.evaluate(
            (list, [id, up]) => {
              if (up) {
                list.scrollTop -= up;
                dispatchEvent(new Event("pagehide"));
              }
              const all = { ...localStorage, ...sessionStorage };
              const key = Object.keys(all).find((k) =>
                k.endsWith("aeolus.places"),
              );
              const { at, ...place } = JSON.parse(all[key])[id];
              return place;
            },
            [id, up],
          ),
        /** Which part of the row is above the list, and how high it is. */
        part: (id) =>
          ui.item(id).evaluate((row) => {
            const { top, height } = row.getBoundingClientRect();
            const list = row.closest('[data-testid="entries"]');
            return [(list.getBoundingClientRect().top - top) / height, height];
          }),
      });
    }
    /** The line is in its place in every painted frame after `change`. */
    async function kept(ui, key, part, change, text) {
      const samples = await ui.frames(
        [list, `[data-testid="${key}"]`],
        change,
        700,
      );
      const high = ([, row]) => Math.round(row.bottom - row.top);
      const first = samples.findIndex((x) => high(x) !== high(samples[0]));
      const off = samples
        .slice(first)
        .map(([list, row]) =>
          Math.round(list.top - row.top - part * (row.bottom - row.top)),
        );
      // The room above a message has a fixed height.
      assert(
        off.every((y) => Math.abs(y) <= 2),
        `${text}: the line moved: ${off}`,
      );
    }

    // In the middle of a long message, once in a history that is mounted as a
    // whole and once where only the rows near the reader are.
    for (const [subject, key] of [
      [id, row + 25],
      ["notes", "entry-reply-notes505"],
    ]) {
      const ui = await reader(subject, 1360);
      await ui.open(subject, key.slice(6));
      const [, high] = await ui.part(key);
      assert(high > 500, "a long message: " + high);
      await ui.wheel((await ui.top(key)) + high * 0.4);
      await ui.rest();
      const [part] = await ui.part(key);
      assert(part > 0.3 && part < 0.5, "in its middle: " + part);
      const place = await ui.stored(subject);
      assert.deepEqual([place.id, place.end], [key.slice(6), false]);
      const heights = new Set();
      for (const width of series) {
        await kept(ui, key, part, () => ui.turn(width), subject + width);
        heights.add((await ui.part(key))[1]);
        assert.deepEqual(await ui.stored(subject), place);
        assert.equal(await ui.item("latest").count(), 1);
      }
      assert(heights.size > 1, "the lines break elsewhere");
      for (let i = 0; i < 3; i++) {
        await kept(
          ui,
          key,
          part,
          async () => {
            for (const width of series) await ui.turn(width);
          },
          subject + " fast",
        );
        assert.deepEqual(await ui.stored(subject), place);
      }
      // The reader leads again.
      const top = await ui.top(key);
      await ui.wheel(-50);
      await ui.rest();
      assert(Math.abs((await ui.top(key)) - top - 50) <= 1);
      const [next] = await ui.part(key);
      await kept(ui, key, next, () => ui.turn(620), subject + " further up");
      assert((await ui.stored(subject)).part < place.part - 0.02);

      const from = await ui.stored(subject);
      const { part: left } = await ui.stored(subject, 60);
      const [now, all] = await ui.part(key);
      const moved = (from.part - left) * all;
      assert(Math.abs(moved - 60) <= 2, "left after a movement: " + moved);
      await ui.rest();
      await kept(ui, key, now, () => ui.turn(700), subject + " after that");
      // Something else can draw the list before the movement is reported.
      await ui.item(key).evaluate((row) => {
        row.closest('[data-testid="entries"]').scrollTop -= 60;
        getSelection().selectAllChildren(row);
        document.dispatchEvent(new Event("selectionchange"));
      });
      await ui.rest();
      const [drawn, tall] = await ui.part(key);
      const { part: selected } = await ui.stored(subject);
      const by = (left - selected) * tall;
      assert(Math.abs(by - 60) <= 2, "drawn after a movement: " + by);
      await kept(ui, key, drawn, () => ui.turn(620), subject + " selected");
      await ui.close();
      ok(subject + ": another width keeps the line of the reader");
    }

    // The end can come near a line, which makes no reader of the end.
    const near = await reader("near", 620);
    const last = row + 29;
    await near.open(id);
    await near.late();
    await near.wheel(-100);
    await near.rest();
    const [part] = await near.part(last);
    assert((await near.place()).left > 60);
    const place = await near.stored(id);
    // In a high window nothing is left below the line, so it moves down.
    let height;
    for (let i = 0; i < 2; i++) {
      await near.turn(1360, 1300);
      await near.rest();
      assert(Math.abs((await near.place()).left) <= 1);
      assert.deepEqual(await near.stored(id), place);
      // Measure where the line landed in this font and column. Leave
      // half the 60-point follow distance below it in the shorter window.
      const [clamped, tall] = await near.part(last);
      height = 1300 - Math.round((part - clamped) * tall) - 30;
      const again = () => near.turn(620);
      await kept(near, last, part, again, "in a lower window again");
      assert.deepEqual(await near.stored(id), place);
    }
    await kept(near, last, part, () => near.turn(1360, height), "near the end");
    const { left } = await near.place();
    assert(Math.abs(left - 30) <= 2, "the end is near: " + left);
    // The browser reports a scroll position again, which nobody has changed.
    await near.list.evaluate((n) => n.dispatchEvent(new Event("scroll")));
    await near.rest();
    assert.deepEqual(await near.stored(id), place);
    assert.equal(await near.item("latest").count(), 1);
    await kept(near, last, part, () => near.turn(620), "away from the end");
    await near.close();
    ok("the end that comes near a line is not followed");

    const end = await reader("end", 1360);
    await end.open(id);
    await end.late();
    await end.rest();
    for (const width of series) {
      await end.pinned("the end at " + width, () => end.turn(width));
      assert.equal((await end.stored(id)).end, true);
    }
    await end.pinned("the end in a fast series", async () => {
      for (const width of series) await end.turn(width);
    });
    assert.equal((await end.stored(id)).end, true);
    assert.equal(await end.item("latest").count(), 0);
    // Leave before the browser can deliver the scroll. Neither a later
    // event nor a late measurement should undo the choice to leave the end.
    const away = await end.stored(id, 240);
    assert.equal(away.end, false, "left the end before the scroll event");
    await end.rest();
    assert.equal((await end.stored(id)).end, false);
    assert.equal(await end.item("latest").count(), 1);
    assert.equal((await end.stored(id, -240)).end, true);
    await end.rest();
    assert.equal(await end.item("latest").count(), 0);
    await end.close();
    ok("a reader at the end stays there at every width");

    // A reply that is being written has another line at the same part of it.
    const ui = await reader("live", 1360);
    let blocks = 14;
    await ui.rewrite((state) => {
      state.runs.push({
        id: "turned",
        subject: id,
        architect: "claude",
        attempt: "one",
        status: "running",
        started: Date.now() - 60000,
        text: "Check it",
        interimReply: {
          text: reply("turned", blocks),
          at: Date.now(),
          attempt: "one",
          readId: "reply-turned",
          read: true,
          truncated: false,
        },
      });
    });
    const publish = () => data.subject("signal", fresh("Signal"));
    publish();
    await ui.open(id);
    const live = "entry-reply-turned";
    await ui.item(live).waitFor();
    await ui.rest();
    await ui.wheel(-300);
    await ui.rest();
    const [reached] = await ui.part(live);
    assert(reached > 0.05 && reached < 0.9, "in the reply: " + reached);
    await kept(ui, live, reached, () => ui.turn(620), "a live reply");
    await ui.still(live, "a live reply that grows", async () => {
      blocks = 30;
      publish();
      await ui.rest(500);
    });
    await ui.close();
    ok("a reply that is being written grows below the line");
  },

  /** A visit begins where the last one ended, or at what is new since. */
  async remembering() {
    const id = "places";
    long(data, id, 60);
    data.subject(id, "Reading places");
    for (const [width, other] of [
      [600, 1060],
      [1360, 600],
    ]) {
      const ui = await client("remembering-" + width, { width });
      const { page, item, place, posts, wheel, rest } = ui;
      await page.addInitScript(() => {
        window.writes = 0;
        window.scrolls = [];
        const moved = () => window.scrolls.push(performance.now());
        window.addEventListener("scroll", moved, true);
        const { setItem } = Storage.prototype;
        Storage.prototype.setItem = function (key, value) {
          if (key.endsWith("aeolus.places")) window.writes++;
          return setItem.call(this, key, value);
        };
      });
      const label = () => item("latest").getAttribute("aria-label");
      const near = async (id, top, most, text) => {
        const now = await ui.top(id);
        assert(Math.abs(now - top) <= most, `${width} ${text}: ${top}, ${now}`);
      };
      const reload = async () => {
        await page.reload();
        await ui.settled();
      };

      // In the middle of a message that is higher than the screen.
      const tall = "entry-reply-places50";
      await ui.open(id, "reply-places50");
      await reload();
      const { height } = await item(tall).boundingBox();
      assert(height > (await place()).height + 200, "a tall message");
      for (let i = 0; i < 20; i++) await page.mouse.wheel(0, 10);
      await wheel(height / 2 - 200);
      await rest(500);
      await page.waitForFunction(() => window.writes);
      const [writes, pauses] = await page.evaluate(() => {
        // The list stands still for that long on a busy machine as well.
        const still = (at, i, all) => i && at - all[i - 1] > 250;
        return [window.writes, window.scrolls.filter(still).length];
      });
      assert(writes <= 3 + pauses, writes + " writes for 21 steps");
      const middle = await ui.top(tall);
      assert(middle < -200, "deep in the message: " + middle);
      for (let i = 0; i < 2; i++) {
        await reload();
        await near(tall, middle, 2, "after a reload");
      }
      await ui.open("main");
      await ui.open(id);
      await near(tall, middle, 1, "after another conversation");
      assert.equal(await item("news").count(), 0);
      assert.equal(await label(), "Jump to the latest message");
      // Another width breaks the lines elsewhere. The part stays the same.
      const { height: high } = page.viewportSize();
      const address = page.url();
      await page.goto("about:blank");
      await page.setViewportSize({ width: other, height: high });
      await page.goto(address);
      await ui.settled();
      const changed = (await item(tall).boundingBox()).height;
      assert(Math.abs(changed - height) > 50, `${height} became ${changed}`);
      await near(tall, (middle * changed) / height, 2, "in another width");
      await page.goto("about:blank");
      await page.setViewportSize({ width, height: high });
      await page.goto(address);
      await ui.settled();
      await near(tall, middle, 3, "in the first width again");
      ok(width + ": a reader deep in a message continues at the same line");

      // At the end, with nothing new and then with a message that fits.
      await item("latest").click();
      await until(async () => (await place()).left <= 1, "the end");
      await rest(500);
      await reload();
      assert((await place()).left <= 1, "the end stays the end");
      assert.equal(await item("latest").count(), 0);
      const arrive = async (...sizes) => {
        const names = sizes.map(() => fresh("news"));
        data.entries(
          ...names.flatMap((name, i) =>
            turn(id, name, "Request " + name, reply(name, sizes[i])).slice(1),
          ),
        );
        for (const name of names) data.notice("reply-" + name, id, name);
        await ui.knows("reply-" + names.at(-1));
        return names.map((name) => "entry-reply-" + name);
      };
      await ui.open("main");
      const [short] = await arrive(1);
      posts.length = 0;
      await ui.open(id);
      assert((await place()).left <= 1, "what fits shows the end");
      assert((await ui.top("news")) > 0);
      assert.equal(await item("latest").count(), 0);
      await until(() => posts.length, "a short reply on the screen is read");
      assert(posts[0].path.endsWith(short.slice(6) + "/read"));
      ok(width + ": the end stays the end, also with a short message below");

      // More than the screen holds begins below a line.
      await ui.open("main");
      const [first, second, third] = await arrive(1, 12, 1);
      posts.length = 0;
      await ui.open(id);
      const line = item("news");
      assert.equal(await line.innerText(), "New since your last visit");
      await near("news", 0, 1, "the line");
      const below = (await ui.top(first)) - (await ui.top("news"));
      assert(below > 0 && below < 60, "the first message is below the line");
      assert.equal(await item("news").count(), 1);
      await until(() => posts.length, "the first message is read");
      await rest(400);
      // Only what was on the screen counts as read, and the rest as new.
      assert.deepEqual(
        posts.map(({ path }) => path),
        ["inbox/" + first.slice(6) + "/read"],
      );
      assert.equal(await item("news-count").innerText(), "1");
      assert.equal(
        await label(),
        "New messages: 1. Jump to the latest message",
      );
      await ui.shot("line");
      await item("latest").click();
      await item(third).waitFor();
      await until(async () => (await place()).left <= 1, "the end");
      assert.equal(await item("news").count(), 1, "the line stays");
      await until(() => posts.length === 2, "the last message is read");
      assert(posts[1].path.endsWith(third.slice(6) + "/read"));
      await rest(500);
      await reload();
      assert((await place()).left <= 1);
      assert.equal(await item("news").count(), 0, "and ends with the visit");
      ok(width + ": new messages begin at the top, below a line");

      // The place further up stays, and the button counts.
      await wheel(-2000);
      await rest(500);
      const text = await ui.middle();
      const top = await ui.top(text);
      await ui.open("main");
      const [next, last] = await arrive(12, 12);
      posts.length = 0;
      await ui.open(id);
      await near(text, top, 1, "with new messages");
      assert.equal(await item("news-count").innerText(), "2");
      assert.equal(
        await label(),
        "New messages: 2. Jump to the first new message",
      );
      assert((await ui.top("news")) > (await place()).height);
      await ui.shot("count");
      await rest(900);
      assert.deepEqual(posts, [], "nothing new was on the screen");
      await item("latest").click();
      await until(async () => (await ui.top("news")) < 2, "the line");
      await until(
        async () => (await item("news-count").innerText()) === "1",
        "the first one was seen",
      );
      // The other one is still new at the next visit.
      await rest(500);
      await reload();
      assert((await ui.top(next)) < 60);
      assert((await ui.top("news")) > (await ui.top(next)) + 200);
      assert((await ui.top("news")) < (await ui.top(last)));
      await item("latest").click();
      await until(async () => (await ui.top("news")) < 2, "the second line");
      // Both are higher than the screen, and it never showed the end of one.
      // How long all this took does not matter.
      for (const name of [next, last]) {
        const { height } = await item(name).boundingBox();
        assert(height > (await place()).height, "a message of two screens");
      }
      assert.deepEqual(
        posts.map(({ path }) => path.slice(6)),
        [],
      );
      await item("latest").click();
      await until(async () => (await place()).left <= 1, "the end");
      ok(width + ": a place further up stays and the button counts");

      // Whoever asks for a message gets it, whatever is new.
      await ui.open("main");
      await arrive(12);
      await ui.open(id, "reply-places12");
      assert.equal(await item("highlight").count(), 1);
      assert((await ui.top("entry-reply-places12")) >= 0);
      assert.equal(await item("news-count").innerText(), "1");
      await ui.close();
      ok(width + ": a message that was asked for comes first");
    }

    // The console folds a turn again. Its reader still finds the line.
    const ui = await client("remembering-console");
    const fold = ui.item("fold-ask-notes993");
    await ui.item("open-ask-notes993").waitFor();
    await ui.unfold("notes993");
    await ui.rest();
    const open = "entry-reply-notes993";
    await ui.item(open).evaluate((row) => {
      const list = row.closest('[data-testid="entries"]');
      const edge = list.getBoundingClientRect().top;
      list.scrollTop += row.getBoundingClientRect().top - edge + 150;
    });
    await ui.rest(600);
    const top = await ui.top(open);
    assert(Math.abs(top + 150) <= 1);
    await ui.page.reload();
    await ui.settled();
    assert.equal(await fold.getAttribute("aria-expanded"), "true");
    assert(Math.abs((await ui.top(open)) - top) <= 2);
    await ui.close();
    ok("the turn that was read on the console is open again");

    // The first turn of a page gets a line above it once more stands there.
    const paged = await client("remembering-page");
    // They are old, so nothing here is new.
    const start = Date.now() - 3600000;
    await paged.rewrite((state) => {
      for (let i = 0; i < 60; i++) asked(state, "page" + i, 1, start + i);
    });
    data.subject("signal", fresh("Signal"));
    // Newer turns follow, so its row may not be mounted.
    await paged.knows("reply-page59");
    await paged.rest();
    await paged.list.evaluate((list) => (list.scrollTop = 0));
    await paged.rest(500);
    const question = () =>
      paged.list.evaluate((list) => {
        const { top } = list.getBoundingClientRect();
        const [text] = [...list.querySelectorAll("*")].filter(
          (n) => !n.children.length && /^Question page/.test(n.textContent),
        );
        return [text.textContent, text.getBoundingClientRect().top - top];
      });
    const [asks, begins] = await question();
    await paged.page.reload();
    await paged.settled();
    await paged.knows("reply-page59");
    assert((await paged.place()).top > 100, "a page above");
    const now = await paged.page
      .getByText(asks, { exact: true })
      .evaluate(
        (n) =>
          n.getBoundingClientRect().top -
          n.closest('[data-testid="entries"]').getBoundingClientRect().top,
      );
    assert(Math.abs(now - begins) <= 1, `${asks}: ${begins}, ${now}`);
    await paged.close();
    ok("the first turn of a page stays where it was with more above it");
  },

  /** What joins the end is read from its beginning. */
  async arriving() {
    const id = "arrivals";
    long(data, id, 30);
    data.subject(id, "Arrivals");
    for (const width of [700, 1360]) {
      const ui = await client("arriving-" + width, { width });
      const { item, place, wheel, rest, page } = ui;
      const row = (name) => "entry-reply-" + name;
      const label = () => item("latest").getAttribute("aria-label");
      const come = async (name, blocks) => {
        add(id, name, reply(name, blocks));
        await ui.knows("reply-" + name);
      };
      /** The heading is at the upper edge in every frame that shows it. */
      const begins = async (name, change) => {
        const samples = await ui.frames(
          ['[data-testid="entries"]', `[data-testid="${row(name)}"]`],
          async () => {
            await change();
            await item(row(name)).waitFor();
          },
          700,
        );
        assert(samples.at(-1)[1], "the reply is on the screen");
        const tops = samples.flatMap(([list, text]) =>
          text ? text.top - list.top : [],
        );
        assert(tops.length > 1, "in more than one frame");
        assert(
          tops.every((y) => y >= 0 && y < 1),
          `${width} ${name}: ${tops.map(Math.round)}`,
        );
      };
      await ui.open(id);
      assert((await place()).left <= 1);
      const short = fresh("short");
      await ui.pinned("a short reply", () => come(short, 1));
      assert.equal(await item("latest").count(), 0);
      const tall = fresh("tall");
      await begins(tall, () => come(tall, 14));
      // It is seen, so nothing is new, and the end is further down.
      await until(
        async () => (await label()) === "Jump to the latest message",
        "the long reply is seen",
      );
      assert.equal(await item("news-count").count(), 0);
      const later = fresh("later");
      await ui.still(row(tall), "a reply below the one that is read", () =>
        come(later, 14),
      );
      assert.equal(await item("news-count").innerText(), "1");
      ok(width + ": a long reply shows its beginning, a short one its end");

      await wheel(-300);
      const text = await ui.middle();
      const other = fresh("other");
      await ui.still(text, "a long reply below", () => come(other, 14));
      assert.equal(await item("news-count").innerText(), "2");
      ok(width + ": nothing moves a reader who has scrolled away");

      // Several at once, and one after another while nobody looks.
      const toEnd = async () => {
        while (await item("latest").count()) {
          await item("latest").click();
          await rest(900);
        }
        await until(async () => (await place()).left <= 1, "the end");
      };
      await toEnd();
      const [one, two] = [fresh("one"), fresh("two")];
      await begins(one, () =>
        data.entries(
          turn(id, one, "", reply(one, 1))[1],
          turn(id, two, "", reply(two, 14))[1],
        ),
      );
      await toEnd();
      await page.evaluate(() => {
        document.hasFocus = () => false;
        window.dispatchEvent(new Event("blur"));
      });
      const missed = Array.from({ length: 6 }, () => fresh("missed"));
      for (const name of missed) {
        await come(name, 2);
        await rest(200);
      }
      const held = await ui.top(row(missed[0]));
      assert(Math.abs(held) <= 1, `${width} held at ${held}`);
      assert.equal(await item("news-count").innerText(), "6");
      await page.evaluate(() => {
        delete document.hasFocus;
        window.dispatchEvent(new Event("focus"));
      });
      let left;
      await until(async () => {
        left = Number(await item("news-count").innerText());
        return left < 6;
      }, "some of them are seen");
      assert(left > 0, "the others are below the screen");
      await toEnd();
      ok(width + ": the first of several messages stays on the screen");

      // The text of a running turn grows at the end. Only the finished reply
      // goes to its beginning.
      const live = fresh("live");
      let blocks = 1;
      let settled = false;
      await ui.rewrite((state) => {
        const run = {
          id: live,
          subject: id,
          architect: "claude",
          attempt: "one",
          status: settled ? "completed" : "running",
          started: Date.now() - 60000,
          text: "Check it",
        };
        const at = Date.now();
        const said = { id: "reply-" + live, text: reply(live, blocks), at };
        if (settled)
          state.entries.push({
            ...said,
            subject: id,
            run: live,
            role: "Architect",
            architect: "claude",
          });
        else
          run.interimReply = {
            ...said,
            id: undefined,
            attempt: "one",
            readId: said.id,
            read: true,
            truncated: false,
          };
        state.runs.push(run);
      });
      const publish = () => data.subject("signal", fresh("Signal"));
      publish();
      await item(row(live)).waitFor();
      await rest(300);
      await ui.pinned("a reply that is being written", async () => {
        for (blocks = 2; blocks < 14; blocks += 3) {
          publish();
          await page
            .getByText(`Reply ${live} ends here.`)
            .waitFor({ state: "attached" });
          await rest(350);
        }
      });
      const { height } = await item(row(live)).boundingBox();
      assert(height > (await place()).height, "longer than the screen");
      settled = true;
      publish();
      await until(async () => Math.abs(await ui.top(row(live))) <= 1, live);
      await rest();
      assert(Math.abs(await ui.top(row(live))) <= 1);
      await ui.close();
      ok(width + ": a running turn follows its text, then shows its beginning");
    }

    // The console adds a late reply to its own turn, above newer ones.
    const ui = await client("arriving-console");
    const answers = { slow: 0, quick: 12, next: 3 };
    // Later than every turn before, so all of them are new.
    const start = Date.now();
    await ui.rewrite((state) => {
      // The slow one is the last to answer.
      for (const [i, [id, blocks]] of Object.entries(answers).entries())
        asked(state, id, blocks, start + i, start + (i || 9000));
    });
    data.subject("signal", fresh("Signal"));
    await ui.item("entry-reply-next").waitFor();
    await ui.rest();
    // The list shows the beginning of the long one. Go on to the end.
    await ui.item("latest").click();
    await until(async () => (await ui.place()).left <= 1, "the end");
    await ui.rest(600);
    await ui.pinned("a late reply further up", async () => {
      answers.slow = 12;
      data.subject("signal", fresh("Signal"));
      await ui.knows("reply-slow");
    });
    await ui.close();
    ok("a late reply above the screen moves nothing");
  },

  async liveReading() {
    const id = fresh("preview");
    data.subject(id, "Live replies");
    const phone = await client("preview-phone");
    const desktop = await client("preview-desktop", { width: 1360 });
    const text = "ok fixture-live-reply";
    await liveReply(f, id, async (address) => {
      // A direct project turn stays folded on both consoles.
      await phone.page
        .getByText("fixture-live-reply", { exact: true })
        .last()
        .waitFor();
      await phone.rest();
      assert.deepEqual(phone.posts, []);
      assert.deepEqual(desktop.posts, []);
      await phone.open(id);
      await phone.entry(address).waitFor();
      // The closed drawer lists the notice of the same reply.
      assert.equal(
        await phone.list.getByText(text, { exact: true }).count(),
        1,
      );
      await until(
        () => phone.posts.length,
        "the phone acknowledges the live reply",
      );
      assert.deepEqual(
        phone.posts.map((p) => p.path),
        ["inbox/" + address + "/read"],
      );
      await f.until((s) =>
        s.runs.some(
          (r) => r.interimReply?.readId === address && r.interimReply.read,
        ),
      );
      await desktop.open(id);
      await desktop.entry(address).waitFor();
      await desktop.rest();
      assert.deepEqual(desktop.posts, []);
    });
    await phone.rest();
    assert.equal(phone.posts.length, 1);
    assert.deepEqual(desktop.posts, []);
    await phone.close();
    await desktop.close();
    ok(
      "a live reply read on one device stays read on another after settlement",
    );
  },

  async reading() {
    const ui = await client("reading");
    const { page, item, posts, wheel, rest } = ui;
    const id = "reads";
    data.subject(id, "Reading list");
    data.entries(...turn(id, "old", "An older request", reply("old", 12)));
    /** An unread reply, or a failure. */
    const arrive = (name, blocks, kind) => {
      data.entries(...turn(id, name, "Request " + name, reply(name, blocks)));
      data.notice("reply-" + name, id, name, kind);
    };
    const read = (name) => "inbox/reply-" + name + "/read";
    const unread = async (label) => {
      await rest(900);
      assert.deepEqual(posts, [], label);
    };
    const reads = async (name, label) => {
      await until(() => posts.length, label);
      await rest(900);
      assert.deepEqual(
        posts.map((p) => p.path),
        [read(name)],
        label,
      );
      return posts.pop();
    };
    const gone = (name) =>
      f.until((s) => !s.inbox.some((i) => i.id === "reply-" + name));

    // The first visit begins where the first unread reply does.
    const [early, late] = [fresh("early"), fresh("late")];
    for (const name of [early, late]) arrive(name, 14);
    await ui.open(id);
    const heading = await ui.top("entry-reply-" + early);
    assert(heading >= 0 && heading < 2, "heading " + heading);
    await unread("the beginning of a long reply alone");
    await item("latest").click();
    await until(async () => (await ui.place()).left <= 1, "the end");
    await unread("the end of a long reply alone");
    for (const name of [early, late]) {
      await f.api(read(name), {});
      await gone(name);
    }
    ok("a first visit begins at the first unread reply");

    const long = fresh("long");
    arrive(long, 14);
    const begins = page.getByText(`Reply ${long} begins here.`);
    const ends = page.getByText(`Reply ${long} ends here.`);
    const seen = async (line) => {
      const [box, list] = [
        await line.boundingBox(),
        await ui.list.boundingBox(),
      ];
      return box && box.y > list.y && box.y + box.height < list.y + list.height;
    };
    await page.getByText(`Reply ${long} ends here.`).waitFor();
    while (!(await seen(begins))) await wheel(-300);
    await unread("its beginning");
    await item("latest").click();
    await until(() => seen(ends), "the end");
    await unread("a jump over the middle");
    while ((await ui.top("entry-reply-" + long)) < 0) await wheel(-300);
    await rest(400);
    while ((await ui.place()).left > 1) {
      assert.deepEqual(posts, []);
      await wheel(400);
      await rest(400);
    }
    await reads(long, "a reply read page by page");
    await gone(long);
    ok("a long reply counts once it was read to its end");

    // Nothing counts below a sheet or a drawer, out of focus or offline.
    const covers = {
      sheet: [() => item("more").click(), () => page.keyboard.press("Escape")],
      drawer: [
        () => swipe(page, [10, 420], [250, 0]),
        () => page.keyboard.press("Escape"),
      ],
      focus: [
        () =>
          page.evaluate(() => {
            document.hasFocus = () => false;
            window.dispatchEvent(new Event("blur"));
          }),
        () =>
          page.evaluate(() => {
            delete document.hasFocus;
            window.dispatchEvent(new Event("focus"));
          }),
      ],
      selection: [
        () => page.getByText("Reply again ends here.").selectText(),
        () => page.evaluate(() => getSelection().removeAllRanges()),
      ],
    };
    for (const [name, [cover, uncover]] of Object.entries(covers)) {
      const short = fresh("short");
      if (name === "selection") {
        data.entries(...turn(id, "again", "", reply("again", 1)).slice(1));
        await rest();
      }
      await cover();
      await rest();
      arrive(short, 1);
      await rest(300);
      await unread("behind " + name);
      await uncover();
      await reads(short, "after " + name);
      await gone(short);
    }
    // Shown while the user is away, who then returns to an offline app.
    ui.expected.push("Failed to load resource");
    const short = fresh("offline");
    const [cover, uncover] = covers.focus;
    await cover();
    arrive(short, 1);
    await page.getByText(`Reply ${short} ends here.`).waitFor();
    await page.route("**/v1/snapshot*", (route) => route.abort());
    data.text("reply-old", reply("old", 2));
    await item("status").getByText("Offline").waitFor();
    await uncover();
    await unread("offline");
    await page.unrouteAll({ behavior: "wait" });
    await reads(short, "online again");
    await gone(short);
    ok("a short reply counts only while the user can see it");

    const failure = fresh("failure");
    arrive(failure, 1, "review");
    await page.getByText(`Reply ${failure} ends here.`).waitFor();
    await unread("a failure on screen");
    await ui.open("main");
    await ui.open(id, "reply-" + failure);
    await unread("a failure opened from a search");
    await ui.open("main");
    await ui.open(id, "reply-" + failure, true);
    await reads(failure, "a failure opened from the inbox");
    await gone(failure);
    ok("a failure counts only after a visit from the inbox");

    // The daemon has recorded it, but its answer is lost.
    await page.route("**/v1/inbox/*/read", async (route) => {
      await route.abort();
    });
    const lost = fresh("lost");
    arrive(lost, 1);
    await until(() => posts.length > 1, "a lost receipt and its repetition");
    const [first, again] = posts.splice(0);
    assert.deepEqual([first.path, again.path], [read(lost), read(lost)]);
    assert.equal(again.body.requestId, first.body.requestId);
    // The user did not send it, so there is nothing to tell.
    const said = (text) => page.getByText(text).count();
    assert.equal(await said("Response not confirmed"), 0);
    await page.unrouteAll({ behavior: "wait" });
    const second = await reads(lost, "a receipt after a while");
    assert.equal(second.body.requestId, first.body.requestId);
    await gone(lost);
    ok("a lost receipt goes again after a while on screen");

    await page.route("**/v1/inbox/*/read", (route) =>
      route.fulfill({ status: 409, json: { error: "Error: unknown inbox" } }),
    );
    const refused = fresh("refused");
    arrive(refused, 1);
    await reads(refused, "a refused receipt");
    assert.equal(await said("unknown inbox"), 0);
    await page.unrouteAll({ behavior: "wait" });
    assert((await f.api()).inbox.some((i) => i.id === "reply-" + refused));
    await wheel(-3000);
    await rest();
    await item("latest").click();
    await reads(refused, "another look after a refusal");
    await gone(refused);
    ok("a refused receipt says nothing and leaves the reply unread");

    const button = fresh("button");
    arrive(button, 14);
    await page.getByText(`Reply ${button} ends here.`).waitFor();
    await item("action-read").click();
    await reads(button, "the button");
    await gone(button);
    await item("action-read").waitFor({ state: "detached" });
    ok("a button marks a reply as read");
    await ui.close();
  },

  async composing() {
    const ui = await client("composing");
    const { page, item, rest, place } = ui;
    // Without the receipts of replies that were read meanwhile.
    let from = 0;
    const sent = () =>
      ui.posts.slice(from).filter(({ path }) => !path.endsWith("/read"));
    const forget = () => (from = ui.posts.length);
    const draft = item("draft");
    const send = item("send");
    const value = () => draft.inputValue();
    const a = await project("Compiler review");
    const b = await project("Parser limits");
    forget();

    await draft.focus();
    assert.equal(
      await draft.getAttribute("placeholder"),
      "Ask anything across your projects…",
    );
    assert(await send.isDisabled(), "nothing to send");
    // The field expands between two distinct, reachable controls.
    const field = await draft.boundingBox();
    const leading = await item("composer-actions").boundingBox();
    const arrow = await send.boundingBox();
    assert(
      leading.x + leading.width <= field.x && field.x + field.width <= arrow.x,
    );
    assert(leading.width >= 44 && arrow.width >= 44 && field.width > 145);
    assert.equal(await item("title").innerText(), "Console");
    await draft.fill("For the console");
    await ui.open(a);
    assert.equal(await value(), "");
    // The second line of a project composer focuses the field without
    // moving the insertion point, even before there are any send modes.
    await draft.focus();
    await draft.blur();
    const recipient = item("compose-recipient");
    await recipient.click();
    assert((await recipient.boundingBox()).height >= 44);
    assert(await draft.evaluate((node) => node === document.activeElement));
    await page.keyboard.type("For it");
    await draft.press("Home");
    await recipient.click();
    await page.keyboard.type("Not ");
    assert.equal(await value(), "Not For it");
    assert.deepEqual(sent(), []);
    await draft.fill("For the compiler");
    await ui.open(b);
    await draft.fill("For the parser");
    await ui.open(a);
    assert.equal(await value(), "For the compiler");
    // The page opens where it was.
    await page.reload();
    await ui.settled();
    assert.equal(await value(), "For the compiler");
    await ui.open("main");
    assert.equal(await value(), "For the console");
    await ui.open(b);
    assert.equal(await value(), "For the parser");
    await ui.action("signOut");
    await ui.connect();
    await ui.settled();
    assert.equal(await value(), "For the console");
    await ui.open(b);
    assert.equal(await value(), "For the parser");
    assert.deepEqual(sent(), []);
    ok("each conversation keeps its draft, also after a reload and a sign-out");

    // Grow to a limit. The text above follows the end or stays.
    await ui.open("notes");
    await draft.focus();
    const { height } = await draft.boundingBox();
    await draft.press("Enter");
    await draft.press("Enter");
    assert.equal(await value(), "\n\n");
    assert((await draft.boundingBox()).height > height + 30);
    assert.deepEqual(sent(), []);
    const tall = Array.from({ length: 30 }, (_, i) => "Line " + i).join("\n");
    await ui.pinned("a growing draft", () => draft.fill(tall));
    // A larger viewport clamps the scroll offset. A scroll event for the
    // clamp can reach the list before its next layout event.
    await ui.pinned("a draft that shrinks and grows again", async () => {
      for (let i = 0; i < 5; i++) {
        await draft.fill("");
        await ui.rest(80);
        await draft.press("Enter");
        await draft.press("Enter");
        await draft.fill(tall);
        await ui.rest(100);
      }
    });
    assert((await draft.boundingBox()).height < 844 / 3);
    assert((await place()).height > 844 / 2);
    await ui.shot("limit");
    await draft.fill("");
    await ui.open("notes", "reply-notes700");
    await ui.still("entry-reply-notes700", "a growing draft", () =>
      draft.fill("One\nTwo\nThree\nFour\nFive"),
    );
    await draft.fill("");
    ok("the composer grows to a limit and moves no text");

    await ui.open(b);
    await draft.fill("Check the first limit");
    await draft.press("Control+Enter");
    await until(async () => (await value()) === "", "sent");
    assert.deepEqual(
      sent().map(({ path, body: { requestId, ...body } }) => ({ path, body })),
      [
        {
          path: `subjects/${b}/send`,
          body: { text: "Check the first limit" },
        },
      ],
    );
    await finished(b, 2);
    await page.getByText("ok Check the first limit").waitFor();
    await rest(200);
    assert((await place()).left <= 1);
    forget();
    ok("Ctrl+Enter sends");

    // The daemon has the message, but its answer is lost.
    ui.expected.push("Failed to load resource");
    await page.route("**/v1/subjects/*/send", async (route) => {
      await route.fetch({ maxRetries: 2 });
      await route.abort();
    });
    await draft.fill("Check the second limit");
    await send.click();
    assert.equal(await value(), "");
    const state = await finished(b, 3);
    await page.getByText("ok Check the second limit").waitFor();
    // The next snapshot had its receipt, so nobody has to do anything.
    assert.equal(sent().length, 1);
    assert.equal(await item("action-again").count(), 0);
    assert.equal(
      await item("entries").getByText("Check the second limit").count(),
      2,
    );
    assert.equal(
      state.entries.filter((e) => e.text === "Check the second limit").length,
      1,
    );
    await page.unrouteAll({ behavior: "wait" });
    ok("a lost answer changes nothing, and nothing is sent twice");

    // A refused message returns with the reason.
    forget();
    await page.route("**/v1/subjects/*/send", (route) =>
      route.fulfill({ status: 409, json: { error: "Synthetic refusal" } }),
    );
    await draft.fill("Refuse this");
    await send.click();
    await page.getByText("Synthetic refusal").waitFor();
    assert.equal(await value(), "Refuse this");
    await page.unrouteAll({ behavior: "wait" });
    // Text typed while the message is on its way stays as well.
    let release;
    const gate = new Promise((done) => (release = done));
    await page.route("**/v1/subjects/*/send", async (route) => {
      await gate;
      await route.continue();
    });
    await draft.fill("Check the third limit");
    await send.click();
    assert.equal(await value(), "");
    await until(() => sent().length === 2, "on its way");
    assert(await send.isDisabled());
    await draft.press("Control+Enter");
    await draft.fill("Then the fourth");
    release();
    await finished(b, 4);
    await rest(300);
    assert.equal(sent().length, 2);
    assert.equal(await value(), "Then the fourth");
    await page.unrouteAll({ behavior: "wait" });
    await draft.fill("");
    ok("a refused message returns, and newer text stays in the draft");

    // While the client works, a message can wait for it or interrupt it.
    forget();
    await draft.fill("block");
    await send.click();
    await item("mode-queue").waitFor();
    const running = await f.until((s) =>
      s.runs.some((r) => r.subject === b && r.status === "running"),
    );
    const run = running.runs.find(
      (r) => r.subject === b && r.status === "running",
    );
    const pins = { expectedRun: run.id, expectedAttempt: run.attempt };
    await item("mode-interrupt").waitFor();
    // A short translation can measure less than the minimum touch width.
    // Reproduce it independently of the fonts installed on the runner.
    for (const mode of ["queue", "interrupt"]) {
      const size = await item("mode-" + mode).evaluate((button) => {
        const label = document
          .createTreeWalker(button, NodeFilter.SHOW_TEXT)
          .nextNode();
        const text = label.data;
        try {
          label.data = "I";
          const { width, height } = button.getBoundingClientRect();
          return { width, height };
        } finally {
          label.data = text;
        }
      });
      assert(size.width >= 44 && size.height >= 44, mode);
    }
    await draft.fill("Afterwards run the long checks");
    await ui.shot("modes");
    forget();
    await item("mode-queue").click();
    await page.getByText("Waiting for this turn to finish").waitFor();
    assert.equal(await value(), "");
    const [{ body }] = sent();
    delete body.requestId;
    assert.deepEqual(body, {
      text: "Afterwards run the long checks",
      mode: "queue",
      ...pins,
    });
    await ui.shot("held");
    ok("a message waits for the current turn");

    // The client no longer reads its input.
    const closed = (state) => {
      const found = state.runs.find((r) => r.id === run.id);
      if (found)
        Object.assign(found, {
          inputClosed: true,
          canStopAndSend: false,
          canEndAndSend: true,
          canInterrupt: false,
        });
    };
    await ui.rewrite(closed);
    const asked = [];
    await page.route("**/v1/subjects/*/send", (route) => {
      const { requestId, ...body } = route.request().postDataJSON();
      asked.push(body);
      return route.fulfill({ json: { runId: run.id } });
    });
    await page.reload();
    await ui.settled();
    await ui.open(b);
    await draft.focus();
    assert.equal(
      await draft.getAttribute("placeholder"),
      "This client no longer accepts input · End turn and send · Queue",
    );
    await draft.fill("One correction");
    assert(await send.isDisabled());
    await draft.press("Control+Enter");
    const question = page.getByText(/current and background work stops/);
    const answer = (name) =>
      page.getByRole("button", { name, exact: true }).last();
    await item("mode-endAndSend").click();
    await question.waitFor();
    await ui.shot("confirm");
    await answer("Back").click();
    await question.waitFor({ state: "detached" });
    assert.equal(await value(), "One correction");
    assert.deepEqual(asked, []);
    await item("mode-endAndSend").click();
    await answer("End turn and send").click();
    await until(async () => (await value()) === "", "end and send");
    const end = { mode: "endAndSend", ...pins };
    assert.deepEqual(asked, [{ text: "One correction", ...end }]);
    // The held message goes next with its own identity.
    await item("action-release").click();
    await question.waitFor();
    await answer("Back").click();
    await question.waitFor({ state: "detached" });
    assert.equal(asked.length, 1);
    await item("action-release").click();
    await answer("End turn and send now").click();
    await until(() => asked.length === 2, "release");
    assert.deepEqual(asked[1], end);
    ok("ending a turn takes a confirmation");

    await page.unrouteAll({ behavior: "wait" });
    await f.api("runs/" + run.id + "/cancel", {}).catch(() => {});
    await f.api("subjects/" + a + "/send", { text: "ask" });
    await f.until((s) => s.inbox.some((i) => i.subject === a && i.questionId));
    await ui.open(a);
    await draft.fill("");
    await item("compose-answer").click();
    await item("answer").waitFor();
    await page.keyboard.press("Escape");
    await item("action-answer").click();
    await item("answer").waitFor();
    await page.keyboard.press("Escape");
    await ui.shot("question");
    forget();
    await draft.fill("The first one");
    await send.click();
    await until(() => sent().length, "answer");
    const [reply] = sent();
    assert.match(reply.path, /^inbox\/.+\/answer$/);
    assert.equal(reply.body.text, "The first one");
    assert(reply.body.questionId);
    await until(async () => (await value()) === "", "answered");
    ok("a question is answered here or in its sheet");
    await ui.close();
  },

  /** Without a single character in the draft the button stops the turn. */
  async stopping() {
    for (const width of [700, 1360]) {
      const id = await project("Import order " + width);
      const ui = await client("stopping-" + width, { width });
      const { page, item } = ui;
      const draft = item("draft");
      const stop = page.getByRole("button", { name: "Stop task" });
      const send = page.getByRole("button", { name: "Send", exact: true });
      // The architect of the fixture names the project itself.
      const question = page.getByText("Stop task “Inspect project”?");
      const sent = (end) => ui.posts.filter(({ path }) => path.endsWith(end));
      const answer = (id) => item(id).click();
      await ui.open(id);
      assert.equal(await stop.count(), 0, "nothing runs");
      await draft.fill("block");
      await send.click();
      const { runs } = await f.until((s) =>
        s.runs.some((r) => r.subject === id && r.status === "running"),
      );
      const run = runs.find((r) => r.subject === id && r.status === "running");
      await stop.waitFor();
      assert.equal(await send.count(), 0);
      await ui.shot("stop");
      // Text makes it the button to send again, and blank text neither.
      await draft.fill("Look at the export");
      await send.waitFor();
      assert.equal(await stop.count(), 0);
      await draft.fill("\n ");
      assert(await send.isDisabled(), "blank text");
      await draft.press("Control+x");
      await draft.fill("");
      await stop.waitFor();
      // Enter never stops anything.
      await draft.press("Enter");
      await draft.fill("");
      await ui.rest(200);
      assert.equal(await question.count(), 0);
      await draft.press("Control+x");
      await question.waitFor();
      await ui.shot("question");
      await answer("dismiss");
      await question.waitFor({ state: "detached" });
      assert.deepEqual(sent("/cancel"), []);
      assert(await draft.evaluate((n) => n === document.activeElement));
      // The console runs on and has no such button.
      await ui.open("main");
      assert.equal(await stop.count(), 0, "the console");
      await draft.press("Control+x");
      await ui.rest(200);
      assert.equal(await question.count(), 0);
      await ui.open(id);
      // Returning to a running conversation keeps one Stop in reach.
      await stop.waitFor();
      assert.equal(await stop.count(), 1);
      const bounds = await stop.boundingBox();
      assert(bounds.x >= 0 && bounds.x + bounds.width <= width);
      assert(Math.min(bounds.width, bounds.height) >= 44);
      await stop.click();
      await question.waitFor();
      await answer("confirm");
      await until(() => sent("/cancel").length, "stopped");
      const [{ path, body }] = sent("/cancel");
      assert.equal(path, `runs/${run.id}/cancel`);
      assert.equal(body.expectedAttempt, run.attempt);
      assert.equal(body.expectedStatus, "running");
      await f.until((s) => !s.runs.some((r) => r.status === "running"));
      await stop.waitFor({ state: "detached" });
      await send.waitFor();
      assert(await send.isDisabled());
      assert.equal(sent("/cancel").length, 1);
      await ui.close();
    }
    ok("without a draft the button and Ctrl+X stop the turn after a question");
  },

  async layouts() {
    for (const width of [700, 1360])
      for (const [theme, language] of [
        ["light", "en"],
        ["dark", "zh-CN"],
      ]) {
        const name = `layout-${width}-${theme}`;
        // A visit can send a read receipt before the browser closes. The
        // next viewport needs its own unread reply, even on a slow machine.
        const id = await project("Notes review");
        const snapshot = await f.api();
        const shown = snapshot.entries.filter((e) => e.subject === id).at(-1);
        assert(
          snapshot.inbox.some(
            (row) => row.subject === id && row.kind === "unread",
          ),
        );
        data.text(shown.id, reply("shown", 6));
        const ui = await client(name, { width, theme, language });
        await ui.shot("console");
        // Nobody has read the reply yet, also when the view before took long.
        await ui.page.route("**/v1/inbox/*/read", (route) =>
          route.fulfill({ json: {} }),
        );
        await ui.open(id);
        assert((await ui.top("entry-" + shown.id)) >= 0);
        await ui.shot("unread");
        await ui.wheel(3000);
        assert((await ui.place()).left <= 1);
        await ui.shot("end");
        await ui.wheel(-700);
        await ui.shot("above");
        const row = await ui.entry("reply-notes999").count();
        assert.equal(row, 0);
        // No line is wider than the screen.
        const wide = await ui.page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        );
        assert(wide <= 0, name);
        await ui.close();
      }
    ok("both widths, themes and languages");
  },
};

try {
  for (const [name, run] of Object.entries(cases))
    if (!only || only.split(",").includes(name)) await run();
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
