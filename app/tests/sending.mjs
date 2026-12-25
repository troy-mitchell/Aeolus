// A message from the press until the daemon's own entry stands in its place,
// in the web export of the app against a real fixture daemon. The test decides
// when an answer and when a snapshot arrives. Usage from the checkout root,
// with the daemon's dependencies installed:
//   CHROME_BIN=/usr/bin/chromium \
//     node app/tests/sending.mjs EXPORT SCREENSHOTS [case,…]
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { settled as shown } from "../../tests/browser-client.mjs";
import { freeAddress } from "../../tests/client-fixture.ts";
import { setup } from "../../tests/fixture.ts";
import { router } from "../../tests/router-fixture.ts";
import { database, reply, turn } from "./conversation-data.mjs";
import { serveExport } from "./serve.mjs";

const [dir, screenshots, only] = process.argv.slice(2);
assert(dir && screenshots, "usage: sending.mjs EXPORT SCREENSHOTS");
const listen = await freeAddress();
/** Messages to the console that begin with "Hold" wait for this. */
let console_ = Promise.withResolvers();
const fast = await router((text) =>
  text.startsWith("Hold") ? console_.promise : undefined,
);
const f = await setup({
  models: fast.models,
  web: { enabled: true, listen },
  architect: { adapter: "claude", enabled: ["claude"] },
});
const data = database(f);
for (let i = 0; i < 12; i++)
  data.exchange("earlier-" + i, `Is check ${i} open?`, reply("check" + i, 1));
const token = readFileSync(f.dir + "/state/web.token", "utf8").trim();
const served = await serveExport(dir, listen);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? "/usr/bin/chromium",
});
const problems = [];
const ok = (text) => console.log("ok " + text);
let count = 0;
const until = async (check, label) => {
  for (let i = 0; i < 160; i++) {
    if (await check()) return;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw Error("Timeout: " + label);
};

/** Holds what arrives until it opens. An open one holds nothing. */
function gate() {
  let wait = Promise.resolve();
  let open = () => {};
  return {
    close() {
      const next = Promise.withResolvers();
      wait = next.promise;
      open = next.resolve;
    },
    open: () => open(),
    get passed() {
      return wait;
    },
  };
}

/**
 * A signed-in client. `leaving` holds its messages before they reach the
 * daemon, `answers` what the daemon says to them, and `snapshots` every read
 * before it reaches the daemon.
 */
async function client(name, options = {}) {
  const { width = 390, motion = true, theme = "light" } = options;
  const { language = "en" } = options;
  const phone = width < 800;
  const context =
    options.context ??
    (await browser.newContext({
      viewport: { width, height: phone ? 844 : 852 },
      colorScheme: theme,
      deviceScaleFactor: phone ? 2 : 1,
      hasTouch: phone,
      reducedMotion: motion ? "no-preference" : "reduce",
    }));
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("console", (message) => {
    // The browser reports each answer that a test takes away.
    if (/ERR_(FAILED|TIMED_OUT)|status of 409/.test(message.text())) return;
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
  const leaving = gate();
  const answers = gate();
  const snapshots = gate();
  /** What becomes of the next messages. "lost" arrives without an answer. */
  let fate;
  await page.route(
    /\/v1\/(mainstage|subjects|inbox)\/.*(send|answer)$/,
    async (route) => {
      const now = fate;
      if (now === "gone") return route.abort();
      await leaving.passed;
      const response = await route.fetch({ maxRetries: 2 });
      if (now === "lost") return route.abort();
      await answers.passed;
      await route.fulfill({ response }).catch(() => {});
    },
  );
  /** Changes what the page learns, as long as the test wants. */
  let change = options.change;
  let reachable = true;
  let stream;
  await page.route("**/v1/snapshot*", async (route) => {
    await snapshots.passed;
    if (!reachable) return route.abort();
    if (!change) return route.continue().catch(() => {});
    const url = route.request().url().replace(/\?.*/, "");
    const response = await route.fetch({ url, maxRetries: 2 });
    const json = await response.json();
    change(json.state);
    await route.fulfill({ response, json }).catch(() => {});
  });
  if (change)
    await page.routeWebSocket("**/events", (ws) => {
      if (!reachable) return ws.close();
      stream = ws;
      ws.connectToServer();
    });
  await page.addInitScript((language) => {
    if (location.protocol !== "about:")
      localStorage.setItem("aeolus.language", language);
  }, language);
  const item = (id) => page.getByTestId(id);
  const ui = {
    page,
    context,
    item,
    phone,
    posts,
    leaving,
    answers,
    snapshots,
    list: item("entries"),
    draft: item("draft"),
    fate: (next) => (fate = next),
    /** The page reads another state now. */
    learn(next) {
      change = next;
      if (reachable) stream.send("-1");
    },
    /** No request and no event passes while it is offline. */
    connected(now) {
      reachable = now;
      if (!now) stream.close();
    },
    sent: () => posts.filter(({ path }) => /\/(send|answer)$/.test(path)),
    async connect() {
      const [host, port] = served.listen.split(":");
      await item("host").fill(host);
      await item("port").fill(port);
      await item("token").fill(token);
      await item("connect").click();
      await ui.draft.first().waitFor();
    },
    /** The tab keeps its connection. */
    async reload(then = () => {}) {
      await page.reload();
      then();
      await ui.draft.first().waitFor();
      await shown(page);
    },
    /** Call what the screens call. */
    actions: () =>
      page.evaluateHandle(() => {
        const node = document.getElementById("root").firstElementChild;
        const key = Object.keys(node).find((k) => k.startsWith("__reactFiber"));
        for (let fiber = node[key]; fiber; fiber = fiber.return) {
          const { actions } = fiber.memoizedProps?.value ?? {};
          if (actions) return actions;
        }
      }),
    async open(subject, way = "open") {
      const actions = await ui.actions();
      await until(
        () =>
          actions.evaluate(
            (actions, id) =>
              id === "main" ||
              actions.state().subjects.some((s) => s.id === id),
            subject,
          ),
        "the client knows " + subject,
      );
      await actions.evaluate(
        (actions, [way, subject]) => actions[way](subject),
        [way, subject],
      );
      await shown(page);
      await ui.rest(150);
    },
    /** Write a text and press a button. */
    async send(text, button = "send") {
      await ui.draft.last().fill(text);
      await item(button).last().click();
      assert.equal(await ui.field(), "", "the field is empty at once");
    },
    /**
     * The rows of the texts, from the top, with what stands below each, but
     * without the time that a mouse uncovers.
     */
    lines: (...texts) =>
      ui.list.last().evaluate(
        (list, texts) =>
          [...list.querySelectorAll('[data-testid^="entry-"]')].flatMap(
            (row) => {
              const text = texts.find((text) => row.textContent.includes(text));
              // The architect of the fixture repeats it in its reply.
              if (!text || row.textContent.includes("ok " + text)) return [];
              const hidden = [
                ...row.querySelectorAll("[aria-hidden=true]"),
              ].map((node) => node.innerText?.trim());
              const rest = row.innerText.split(text)[1].split("\n");
              const shown = rest.map((s) => s.trim());
              return [[text, ...shown.filter((s) => s && !hidden.includes(s))]];
            },
          ),
        texts,
      ),
    /** What the page still has about a conversation or a message. */
    kept: (text) =>
      page.evaluate(
        (text) =>
          [sessionStorage, localStorage]
            .flatMap((area) => Object.entries(area))
            .filter((entry) => entry.join(" ").includes(text))
            .map(([key]) => key),
        text,
      ),
    /** Where the page would open the conversation again. */
    place: (subject) =>
      page.evaluate((subject) => {
        const all = { ...localStorage, ...sessionStorage };
        const key = Object.keys(all).find((k) => k.endsWith("aeolus.places"));
        const { at, ...place } = JSON.parse(all[key])[subject];
        return place;
      }, subject),
    /** How much is left below the screen. */
    left: () =>
      ui.list.evaluate((n) => n.scrollHeight - n.clientHeight - n.scrollTop),
    async wheel(by) {
      const { x, y } = await ui.list.boundingBox();
      await page.mouse.move(x + 150, y + 200);
      await page.mouse.wheel(0, by);
      // The place is written down after that.
      await ui.rest(700);
    },
    pending: (text) =>
      page.locator('[data-testid^="entry-pending:"]').filter({ hasText: text }),
    entry: (text) =>
      page
        .locator('[data-testid^="entry-"]:not([data-testid^="entry-pending:"])')
        .filter({ hasText: text }),
    field: () => ui.draft.last().inputValue(),
    title: (title) =>
      page.waitForFunction(
        (title) =>
          document.querySelector("[data-testid=title]")?.textContent === title,
        title,
      ),
    focused: () =>
      page.evaluate(
        () => document.activeElement?.closest("[data-testid]")?.dataset.testid,
      ),
    rest: (time) => page.waitForTimeout(time),
    /**
     * Every painted frame until `stop` is called: the rows on the screen, how
     * often the text of a message is there, and the end of the list. An
     * observer reports what was drawn. A script that measures by itself also
     * sees changes that no frame has shown yet.
     */
    async film(text) {
      await page.evaluate((text) => {
        const film = (window.film = { frames: [], on: true });
        const observer = new IntersectionObserver((all) => {
          const frame = { rows: {}, found: 0 };
          for (const { target, boundingClientRect: box } of all) {
            // Replaced before it was drawn. The next frame has its successor.
            if (!target.isConnected) return;
            const { testid } = target.dataset;
            const place = { top: box.top, bottom: box.bottom };
            if (testid === "entries") frame.list = place;
            else if (!testid) frame.tail = place;
            else {
              frame.rows[testid] = place;
              const words = target.textContent;
              if (words.includes(text) && !words.includes("ok " + text)) {
                frame.found++;
                frame.words = words;
                let opacity = 1;
                for (let n = target; n && n !== frame.root; n = n.parentElement)
                  opacity *= getComputedStyle(n).opacity;
                frame.opacity = opacity;
                frame.at = place;
              }
            }
          }
          frame.field = [
            ...document.querySelectorAll('[data-testid="draft"]'),
          ].at(-1)?.value;
          film.frames.push(frame);
        });
        (function next() {
          observer.disconnect();
          if (!film.on) return;
          const lists = document.querySelectorAll('[data-testid="entries"]');
          const list = [...lists].at(-1);
          for (const node of [
            list,
            list.firstElementChild.lastElementChild,
            ...list.querySelectorAll(
              '[data-testid^="entry-"], [data-testid^="work-"], [data-testid^="run-"]',
            ),
          ])
            observer.observe(node);
          requestAnimationFrame(next);
        })();
      }, text);
      await ui.rest(60);
      return async () => {
        await ui.rest(250);
        await page.waitForFunction(() => window.film.frames.length > 10);
        return page.evaluate(() => {
          window.film.on = false;
          return window.film.frames;
        });
      };
    },
    shot: (part) =>
      page.screenshot({ path: `${screenshots}/sending-${name}-${part}.png` }),
    async close() {
      leaving.open();
      answers.open();
      snapshots.open();
      await page.unrouteAll({ behavior: "ignoreErrors" });
      if (options.context) await page.close();
      else await context.close();
    },
  };
  await page.goto("http://" + served.listen);
  if (await item("connect").count()) await ui.connect();
  else await ui.draft.first().waitFor();
  await shown(page);
  return ui;
}

/**
 * Once the message is there it stays: one row in each frame, fully drawn, and
 * none of the rows moves while another one takes its place.
 */
function steady(frames, label, { sent = false } = {}) {
  const from = frames.findIndex(({ found }) => found);
  assert(sent ? !from : from > 0, label + ": the message appears");
  const rest = frames.slice(from);
  const counts = rest.map(({ found }) => found);
  assert(
    counts.every((found) => found === 1),
    `${label}: rows with the message: ${counts}`,
  );
  const opacity = rest.map((frame) => frame.opacity);
  assert(
    opacity.every((value) => value > 0.99),
    `${label}: it fades: ${opacity}`,
  );
  // The field is empty in the same frame.
  if (!sent) assert.equal(rest[0].field, "", label);
  // What the reader sees of the rows before it, and the message itself.
  const last = rest.at(-1);
  /** Each layout once, with the top and the height of what is on the screen. */
  const story = () =>
    [
      ...new Set(
        rest.map(({ rows, list }) =>
          Object.entries(rows)
            .filter(([, { bottom }]) => bottom > list.top)
            .map(([id, { top, bottom }]) =>
              [id, Math.round(top), Math.round(bottom - top)].join(" "),
            )
            .join("\n  "),
        ),
      ),
    ].join("\n\n  ");
  for (const id of Object.keys(last.rows)) {
    if (last.rows[id].bottom <= last.list.top) continue;
    const places = rest.flatMap(({ rows }) => rows[id] ?? []);
    for (const edge of ["top", "bottom"]) {
      const all = places.map((place) => place[edge]);
      assert(
        all.every((y) => Math.abs(y - all.at(-1)) < 0.6),
        `${label}: the ${edge} of ${id} moved:\n  ${story()}`,
      );
    }
  }
  const own = rest.map(({ at }) => at.top);
  assert(
    own.every((y) => Math.abs(y - own.at(-1)) < 0.6),
    `${label}: the message moved: ${own.map(Math.round)}`,
  );
  // A reader further up keeps the place. Anyone else stays at the end.
  const left = rest.map(({ list, tail }) => tail.bottom - list.bottom);
  const end = sent ? left.at(-1) : 0;
  assert(
    left.every((y) => Math.abs(y - end) <= 1),
    `${label}: the end moved: ${left.map(Math.round)}`,
  );
}

/**
 * What the message says may need another height. The row takes it once for each
 * change, and nothing passes through another place on the way.
 */
function calm(frames, label, { changes, further = false }) {
  assert(
    frames.every(({ found, opacity }) => found === 1 && opacity > 0.99),
    `${label}: one row in each frame`,
  );
  const steps = (values) =>
    values.filter((v, i) => !i || Math.abs(v - values[i - 1]) >= 0.6);
  const heights = steps(frames.map(({ at }) => at.bottom - at.top));
  assert(heights.length <= changes + 1, `${label}: the height: ${heights}`);
  const tops = steps(frames.map(({ at }) => at.top));
  assert(
    tops.length <= (further ? 1 : changes + 1),
    `${label}: the message moved: ${tops}`,
  );
  if (further) return;
  const left = frames.map(({ list, tail }) => tail.bottom - list.bottom);
  assert(
    left.every((y) => Math.abs(y) <= 1),
    `${label}: the end moved: ${left.map(Math.round)}`,
  );
}

const UNSENT = {
  en: "Not sent yet. It leaves this device when the task begins.",
  "zh-CN": "尚未发出，任务开始后从本设备发送。",
};
/** As if the turn of a project had not begun. It `waits` for another one. */
const before =
  (subject, waits = true) =>
  (state) => {
    const run = state.runs.find(
      (r) => r.subject === subject && r.status === "running",
    );
    if (!run) return;
    for (const key of ["attempt", "started", "canInterrupt", "activity"])
      delete run[key];
    run.status = "queued";
    if (waits) run.blockedBy = ["another"];
  };
const nothing = () => {};

/** Each has a directory of its own, so that none waits for another one. */
async function project(title = "Check the parser", text = title) {
  const cwd = `${f.dir}/project-${++count}`;
  mkdirSync(cwd);
  const { subjectId } = await f.api("projects/create", { cwd, title, text });
  await f.until((s) => {
    const runs = s.runs.filter((r) => r.subject === subjectId);
    return runs.length && runs.every((r) => r.status === "completed");
  });
  // More than a screen of it.
  data.entries(
    ...Array.from({ length: 6 }, (_, i) =>
      turn(subjectId, `${subjectId}-${i}`, `Request ${i}`, reply("r" + i, 3)),
    ).flat(),
  );
  return subjectId;
}
const work = async (subject, status = "running") => {
  const find = (s) =>
    s.runs.find((r) => r.subject === subject && r.status === status);
  return find(await f.until((s) => !!find(s)));
};
/** Give a project a turn that ends when it is stopped. */
async function busy(id) {
  await f.api(`subjects/${id}/send`, { text: "block" });
  return work(id);
}
async function stop(subject) {
  const { id, attempt } = await work(subject);
  const guard = { expectedAttempt: attempt, expectedStatus: "running" };
  await f.api(`runs/${id}/cancel`, guard);
  await f.until((s) => s.runs.find((r) => r.id === id).status === "cancelled");
}
/** A project that waits for the answer to its question. */
async function asking() {
  const id = await project();
  await f.api(`subjects/${id}/send`, { text: "ask" });
  await f.until((s) => s.inbox.some((i) => i.subject === id && i.questionId));
  return id;
}
/** The console starts nothing new before this. */
function release() {
  console_.resolve();
  console_ = Promise.withResolvers();
}

const kinds = {
  console: { subject: () => "main", text: "Hold on to the order" },
  idle: { subject: () => project(), text: "block" },
  step: { subject: () => project(), before: busy, text: "Keep the order" },
  queue: {
    subject: () => project(),
    before: busy,
    text: "Then run the checks",
    button: "mode-queue",
  },
  answer: { subject: asking, text: "block" },
};

const cases = {
  /**
   * The answer first, the snapshot first and both held for a moment. In no
   * painted frame are there two rows or none, and nothing moves.
   */
  async orders() {
    for (const [width, names] of [
      [390, Object.keys(kinds)],
      [1440, ["console", "step"]],
    ])
      for (const name of names) {
        const kind = kinds[name];
        for (const order of ["answer", "snapshot"]) {
          const label = `${width} ${name}, the ${order} first`;
          const subject = await kind.subject();
          await kind.before?.(subject);
          const ui = await client(`${name}-${width}-${order}`, { width });
          await ui.open(subject);
          // The fixture ends a turn at once, unless it reads this one word.
          const words =
            kind.text === "block" ? kind.text : `${kind.text} ${++count}`;
          ui[order === "answer" ? "snapshots" : "answers"].close();
          const end = await ui.film(words);
          await ui.send(words, kind.button);
          // On its way out it would push the buttons of the turn into another
          // line, and the whole conversation up.
          if (name === "answer")
            assert.equal(await ui.item("compose-answer").count(), 0);
          await until(() => ui.sent().length === 1, "it leaves");
          if (order === "answer") {
            // The daemon has answered. Only its state is missing.
            await ui.pending(words).waitFor();
            await ui.rest(400);
            assert.equal(await ui.pending(words).count(), 1);
            ui.snapshots.open();
          }
          await ui.entry(words).first().waitFor();
          assert.equal(await ui.pending(words).count(), 0);
          if (order === "snapshot") {
            await ui.rest(300);
            ui.answers.open();
          }
          const frames = await end();
          steady(frames, label);
          assert.equal(ui.sent().length, 1);
          if (subject === "main") release();
          await ui.close();
          ok(label);
        }
      }
  },

  /** A reader who has scrolled up since the press is not moved either. */
  async further() {
    for (const width of [390, 1440]) {
      const subject = await project();
      await busy(subject);
      const ui = await client("further-" + width, { width });
      const { page } = ui;
      await ui.open(subject);
      ui.snapshots.close();
      await ui.send("Keep the order");
      await until(() => ui.sent().length === 1, "it leaves");
      await ui.wheel(-120);
      // The offset itself changes when a row above gets its real height.
      const place = async (row) => Math.round((await row.boundingBox()).y);
      const before = await place(ui.pending("Keep the order"));
      const end = await ui.film("Keep the order");
      ui.snapshots.open();
      await ui.entry("Keep the order").waitFor();
      steady(await end(), width + " further up", { sent: true });
      assert.equal(await place(ui.entry("Keep the order")), before);
      // The next message leads to the end, as each one does.
      await ui.send("And the names");
      await until(async () => (await ui.left()) <= 1, "the end");
      await ui.close();
    }
    ok("a reader further up keeps the place, and a press leads to the end");
  },

  /**
   * A reader who has not moved since the page opened or got another width stays
   * at a line. A press ends that, and no message on its way becomes a place.
   */
  async line() {
    for (const width of [390, 1440]) {
      const subject = await project();
      await busy(subject);
      const ui = await client("line-" + width, { width });
      const { page } = ui;
      const { height } = page.viewportSize();
      const turn = async (width) => {
        await page.setViewportSize({ width, height });
        await ui.rest(700);
      };
      const other = width === 390 ? 700 : 900;
      await ui.open(subject);
      for (const how of ["opened", "turned"]) {
        const label = `${width} ${how} at a line`;
        // From the end into a message, whose height another width changes.
        await ui.wheel(9999);
        await ui.wheel(-900);
        for (let i = 0; i < 9 && !(await ui.place(subject)).part; i++)
          await ui.wheel(-60);
        const line = await ui.place(subject);
        assert(line.part > 0 && !line.end, label);
        if (how === "opened") {
          await ui.reload();
          await ui.open(subject);
        } else {
          await turn(other);
          await turn(width);
        }
        assert((await ui.left()) > 400, label);
        assert.deepEqual(await ui.place(subject), line, label);
        ui.leaving.close();
        const words = `Keep it ${how}`;
        const end = await ui.film(words);
        await ui.send(words);
        await ui.pending(words).waitFor();
        steady(await end(), label);
        for (const next of [other, width]) {
          await turn(next);
          assert((await ui.left()) <= 1, `${label}: the end at ${next}`);
          assert.equal((await ui.place(subject)).end, true, label);
        }
        ui.leaving.open();
        await ui.entry(words).waitFor();
        await ui.pending(words).waitFor({ state: "detached" });
        assert((await ui.left()) <= 1, label);
      }

      // The upper edge is inside of a long message that is on its way.
      ui.leaving.close();
      const words = "Keep the order of the records";
      const text = Array(40).fill(words).join("\n\n");
      await ui.send(text);
      const row = ui.pending(words);
      await row.waitFor();
      await ui.wheel(-150);
      const top = (await ui.list.boundingBox()).y;
      const cut = async (row) => {
        const box = await row.boundingBox();
        assert(box.y < top && box.y + box.height > top + 200, "it is cut");
        return box.y;
      };
      const known = async () => {
        const { entries } = await f.api();
        const place = await ui.place(subject);
        assert.equal(place.end, false);
        for (const id of [place.id, place.last])
          assert(
            entries.some((e) => e.id === id),
            id,
          );
      };
      await cut(row);
      await known();
      for (const next of [other, width]) {
        await turn(next);
        await cut(row);
        await known();
      }
      const before = await cut(row);
      ui.leaving.open();
      await ui.entry(words).waitFor();
      await row.waitFor({ state: "detached" });
      await ui.rest(400);
      const after = await cut(ui.entry(words));
      assert(Math.abs(after - before) <= 1, `${before} and ${after}`);
      await known();
      await ui.close();
    }
    ok("a press leaves the line of a reader, and only entries are places");
  },

  /** The daemon answers after three seconds. */
  async typing() {
    for (const width of [390, 1440]) {
      const subject = await project();
      await busy(subject);
      const ui = await client("typing-" + width, { width });
      const { page, item } = ui;
      await ui.open(subject);
      await ui.draft.click();
      await page.keyboard.type("Look at the import");
      ui.leaving.close();
      const start = Date.now();
      if (ui.phone) await item("send").tap();
      else await page.keyboard.press("Enter");
      await ui.pending("Look at the import").waitFor();
      assert.equal(await ui.focused(), "draft", "the field keeps the focus");
      await page.keyboard.type("And at the exxport");
      for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("Backspace");
      const typed = "And at the export";
      assert.equal(await ui.field(), typed);
      // The button offers to send the next one, and never to stop the turn.
      assert.equal(await item("stop").count(), 0);
      await ui.rest(3000 - (Date.now() - start));
      assert.deepEqual(await ui.lines("Look at the import"), [
        ["Look at the import", "Sending…"],
      ]);
      ui.leaving.open();
      await ui.entry("Look at the import").waitFor();
      await ui.pending("Look at the import").waitFor({ state: "detached" });
      assert.equal(await ui.field(), typed);
      assert.equal(await ui.focused(), "draft");
      // The cursor is where it was.
      await page.keyboard.type("-");
      assert.equal(await ui.field(), "And at the e-xport");
      assert.equal(ui.sent().length, 1);
      await ui.close();
    }
    ok("the field takes the next text while the daemon is slow");
  },

  /** Two quick presses on the button are one message and no stop. */
  async twice() {
    const subject = await project();
    await busy(subject);
    const ui = await client("twice", { width: 1440 });
    await ui.open(subject);
    await ui.draft.fill("Look at the import");
    ui.answers.close();
    ui.snapshots.close();
    await ui.item("send").dblclick();
    await ui.pending("Look at the import").waitFor();
    await ui.rest(300);
    assert.equal(await ui.page.getByText(/^Stop task/).count(), 0);
    assert.equal(await ui.item("stop").count(), 0);
    ui.answers.open();
    ui.snapshots.open();
    await ui.item("stop").waitFor();
    assert.equal(ui.sent().length, 1);
    await ui.close();
    ok("a double click sends one message and stops nothing");
  },

  /** The daemon says no. The turn has ended since the page showed it. */
  async refusal() {
    for (const width of [390, 1440]) {
      const subject = await project();
      await busy(subject);
      const ui = await client("refusal-" + width, { width });
      const { page } = ui;
      await ui.open(subject);
      ui.leaving.close();
      ui.snapshots.close();
      await ui.send("Then run the checks", "mode-queue");
      await ui.draft.fill("and the linter");
      await until(() => ui.sent().length === 1, "it leaves");
      await stop(subject);
      ui.leaving.open();
      await page.getByText(/Project turn changed\./).waitFor();
      await ui.pending("Then run").waitFor({ state: "detached" });
      const both = "Then run the checks\nand the linter";
      assert.equal(await ui.field(), both);
      ui.snapshots.open();
      await ui.rest(400);
      assert.deepEqual(await ui.lines("Then run the checks"), []);
      assert.equal(await ui.field(), both);
      await ui.reload();
      await ui.open(subject);
      assert.equal(await ui.field(), both);
      await ui.close();
    }
    ok("a refused message returns in front of the text that was typed since");
  },

  /** No answer arrives. The daemon has the message or not. */
  async lost() {
    for (const width of [390, 1440]) {
      const subject = await project();
      await busy(subject);
      const ui = await client("lost-" + width, { width });
      const { page, item } = ui;
      await ui.open(subject);
      // The next snapshot settles what has arrived, before anyone asks.
      ui.fate("lost");
      const end = await ui.film("First");
      await ui.send("First");
      await ui.entry("First").waitFor();
      steady(await end(), width + " lost");
      assert.equal(await item("action-again").count(), 0);

      ui.fate("gone");
      await ui.send("Second");
      const stuck = ["Second", "Not confirmed", "Send again", "Edit"];
      const lines = async (...rows) => {
        const texts = rows.map(([text]) => text);
        await until(
          async () =>
            JSON.stringify(await ui.lines(...texts)) === JSON.stringify(rows),
          JSON.stringify(rows),
        ).catch(async (error) => {
          throw Error(error.message + JSON.stringify(await ui.lines(...texts)));
        });
      };
      await lines(stuck);
      ui.fate(undefined);
      await ui.send("Third");
      const waits = ["Third", "Waiting for the message above", "Edit"];
      await lines(stuck, waits);
      await ui.shot("stuck");
      // It stays until the user decides, also after a new start.
      await ui.rest(1500);
      assert.equal(ui.sent().length, 2);
      await ui.reload();
      await ui.open(subject);
      await lines(stuck, waits);
      assert.equal(await ui.field(), "");
      assert.equal(ui.sent().length, 2);
      await item("action-again").click();
      await until(() => ui.sent().length === 4, "both leave");
      const [, second, again, third] = ui.sent();
      assert.deepEqual(again, second);
      assert.equal(third.body.text, "Third");
      await ui.entry("Third").waitFor();
      const texts = await ui.lines("First", "Second", "Third");
      assert.deepEqual(
        texts.map(([text]) => text),
        ["First", "Second", "Third"],
      );
      assert.equal(await ui.pending("").count(), 0);

      // Back into the field.
      ui.fate("gone");
      await ui.send("Fourth");
      await item("action-edit").click();
      await page.getByText(/^This message may have arrived\./).waitFor();
      assert.equal(await ui.field(), "Fourth");
      assert.equal(await ui.focused(), "draft");
      assert.equal(await ui.pending("Fourth").count(), 0);
      ui.fate(undefined);
      await ui.send("Fourth, later");
      await ui.entry("Fourth, later").waitFor();
      const ids = ui.sent().map(({ body }) => body.requestId);
      assert.notEqual(ids.at(-1), ids.at(-2));

      // The page ends before the answer. The next one asks the daemon.
      ui.answers.close();
      ui.snapshots.close();
      await ui.send("Fifth");
      await until(() => ui.sent().at(-1).body.text === "Fifth", "it leaves");
      await f.until((s) => s.entries.some((e) => e.text === "Fifth"));
      await ui.reload(() => {
        ui.answers.open();
        ui.snapshots.open();
      });
      await ui.open(subject);
      await ui.entry("Fifth").waitFor();
      assert.equal((await ui.lines("Fifth")).length, 1);
      assert.deepEqual(await ui.kept("Fifth"), []);
      await ui.close();
    }
    ok("without an answer the daemon is asked, and then the user");
  },

  /** The second message waits for the answer to the first one. */
  async order() {
    for (const kind of ["console", "idle", "step"]) {
      const { subject: make, before } = kinds[kind];
      const subject = await make();
      await before?.(subject);
      const ui = await client("order-" + kind);
      await ui.open(subject);
      ui.answers.close();
      ui.snapshots.close();
      // A turn takes the second message only once it runs.
      const first = kind === "idle" ? "block" : "Hold the first";
      const second = "Hold the second";
      await ui.send(first);
      await ui.send(second);
      await ui.rest(300);
      assert.equal(ui.sent().length, 1);
      for (const text of [first, second])
        assert.equal(await ui.pending(text).count(), 1);
      await ui.shot("two");
      const end = await ui.film(second);
      ui.answers.open();
      if (kind !== "idle")
        await until(() => ui.sent().length === 2, "the second leaves");
      await ui.rest(300);
      ui.snapshots.open();
      await ui.entry(second).waitFor();
      steady(await end(), kind + " two messages", { sent: true });
      assert.deepEqual(
        ui.sent().map(({ body }) => body.text),
        [first, second],
      );
      assert.deepEqual(
        (await ui.lines(first, second)).map(([text]) => text),
        [first, second],
      );
      const { entries } = await f.api();
      const stored = entries.flatMap(({ subject: s, role, text }) =>
        s === subject && role === "You" ? text : [],
      );
      assert.deepEqual(stored.slice(-2), [first, second]);
      assert.equal(await ui.page.getByText("Not delivered").count(), 0);
      if (subject === "main") release();
      await ui.close();
    }
    // Nothing is held back. The daemon refuses a message to a turn that has
    // been recorded but does not run yet.
    const subject = await project();
    const ui = await client("order-quick");
    await ui.open(subject);
    await ui.send("block");
    await ui.send("Hold the second");
    await ui.entry("Hold the second").waitFor();
    const { inputs } = await f.until((s) => {
      const own = s.entries.filter((e) => e.subject === subject && e.inputId);
      const ids = own.map((e) => e.inputId);
      return s.inputs.some((i) => ids.includes(i.id) && i.status !== "sending");
    });
    assert.equal(inputs.filter((i) => i.status === "rejected").length, 0);
    assert.equal(await ui.page.getByText("Not delivered").count(), 0);
    assert.equal(ui.sent().length, 2);
    await ui.close();
    ok("a second message waits for the first and stands below it");
  },

  /** Until its turn begins, a message is on the device only and says so. */
  async waiting() {
    const text = "Keep the order";
    for (const width of [390, 1440]) {
      const label = width + " waiting";
      const subject = await project();
      await busy(subject);
      const change = before(subject);
      const ui = await client("waiting-" + width, { width, change });
      const { page, item } = ui;
      const says = (...lines) =>
        until(
          async () =>
            JSON.stringify(await ui.lines(text)) ===
            JSON.stringify([[text, ...lines]]),
          `the message says "${lines}"`,
        );
      await ui.open(subject);
      let end = await ui.film(text);
      await ui.send(text);
      await says(UNSENT.en, "Edit");
      let frames = await end();
      // It never said anything else.
      steady(frames, label);
      for (const { found, words } of frames)
        if (found) assert(words.includes(UNSENT.en), words);
      assert.deepEqual(ui.sent(), []);

      // Whoever takes it back has it for sure.
      await item("action-edit").click();
      assert.equal(await ui.field(), text);
      assert.equal(await page.getByText(/^This message may have/).count(), 0);
      await ui.send(text);
      const id = await ui.pending(text).getAttribute("data-testid");

      // The turn begins while the device is offline.
      ui.connected(false);
      await item("status").getByText("Offline").waitFor();
      ui.learn(nothing);
      await ui.rest(400);
      assert.deepEqual(ui.sent(), []);
      await says(UNSENT.en, "Edit");
      end = await ui.film(text);
      ui.connected(true);
      await ui.entry(text).waitFor();
      frames = await end();
      calm(frames, label + ", then offline", { changes: 1 });
      assert.deepEqual(
        ui.sent().map(({ body }) => "entry-pending:" + body.requestId),
        [id],
      );
      await ui.close();

      // Or while the page is closed. The next one asks again first.
      const other = await project();
      await busy(other);
      const next = await client("waiting-reload-" + width, {
        width,
        change: before(other),
      });
      await next.open(other);
      await next.send(text);
      const kept = await next.pending(text).getAttribute("data-testid");
      await next.reload();
      await next.open(other);
      assert.deepEqual(await next.lines(text), [[text, UNSENT.en, "Edit"]]);
      assert.deepEqual(next.sent(), []);
      await next.page.goto("about:blank");
      next.learn(nothing);
      await next.page.goto("http://" + served.listen);
      await next.draft.first().waitFor();
      // It leaves although nobody opens the conversation.
      await until(() => next.sent().length === 1, "it leaves");
      assert.equal("entry-pending:" + next.sent()[0].body.requestId, kept);
      await next.open(other);
      await next.entry(text).waitFor();
      assert.equal(await next.pending(text).count(), 0);
      assert.equal((await next.lines(text)).length, 1);
      assert.equal(next.sent().length, 1);
      await next.close();
    }

    // The page learns only later that the turn waits.
    for (const further of [false, true]) {
      const label = further ? "further up" : "at the end";
      const subject = await project();
      await busy(subject);
      const ui = await client("waiting-late" + (further ? "-further" : ""), {
        change: before(subject, false),
      });
      await ui.open(subject);
      await ui.send(text);
      assert.deepEqual(await ui.lines(text), [[text, "Sending…"]]);
      if (further) await ui.wheel(-120);
      const region = await ui
        .pending(text)
        .locator("[aria-live=polite]")
        .elementHandle();
      const end = await ui.film(text);
      ui.learn(before(subject));
      const read = () =>
        region.evaluate((node) => node.isConnected && node.textContent);
      // A screen reader hears a change of what is there, not a new element.
      await until(async () => (await read()) === UNSENT.en, "it says why");
      ui.leaving.close();
      ui.learn(nothing);
      await until(async () => (await read()) === "Sending…", "it leaves");
      ui.leaving.open();
      await ui.entry(text).waitFor();
      calm(await end(), label, { changes: 2, further });
      assert.equal(ui.sent().length, 1);
      await ui.close();
    }
    ok("a message to a turn that has not begun waits on the device");

    // Both languages, also with the text of a phone at twice its size.
    for (const language of ["en", "zh-CN"]) {
      const subject = await project();
      await busy(subject);
      const ui = await client("waiting-" + language, {
        language,
        change: before(subject),
      });
      await ui.open(subject);
      await ui.send(text);
      for (const scale of [1, 2]) {
        await ui.page.evaluate((scale) => {
          const sheet = new CSSStyleSheet();
          const sized = [...document.querySelectorAll("[dir=auto], textarea")];
          for (const [i, node] of sized.entries()) {
            const { fontSize, lineHeight } = getComputedStyle(node);
            node.dataset.size = i;
            const [size, line] = [fontSize, lineHeight].map(parseFloat);
            if (size && line)
              sheet.insertRule(`[data-size="${i}"] {
                font-size: ${size * scale}px !important;
                line-height: ${line * scale}px !important; }`);
          }
          document.adoptedStyleSheets = [sheet];
        }, scale);
        await ui.rest(300);
        const row = ui.pending(text);
        const note = row.getByText(UNSENT[language], { exact: true });
        const box = await note.evaluate((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          const lines = new Set(
            [...range.getClientRects()].map(({ top }) => Math.round(top)),
          );
          const { left, right, bottom } = range.getBoundingClientRect();
          return { left, right, bottom, lines: lines.size };
        });
        const list = await ui.list.boundingBox();
        assert(
          box.left >= list.x && box.right <= list.x + list.width,
          `${language} at ${scale}: ${JSON.stringify(box)}`,
        );
        const edit = await row.getByTestId("action-edit").boundingBox();
        assert(edit.y >= box.bottom && edit.x + edit.width <= list.width);
        console.log(`${language} at ${scale}: ${box.lines} lines`);
        await ui.shot("size-" + scale);
      }
      await ui.close();
    }
    ok("what it says fits a phone in both languages and with large text");
  },

  /** The floating conversation becomes the full one while it sends. */
  async expand() {
    for (const width of [390, 1440]) {
      const subject = await project();
      await busy(subject);
      const ui = await client("expand-" + width, { width });
      const { item } = ui;
      await ui.open(subject, "peek");
      await item("float").waitFor();
      ui.answers.close();
      ui.snapshots.close();
      await ui.send("Look at the import");
      await ui.draft.last().fill("And at the export");
      await ui.pending("Look at the import").waitFor();
      await item("expand").click();
      await item("float").waitFor({ state: "detached" });
      await shown(ui.page);
      assert.equal(await ui.pending("Look at the import").count(), 1);
      assert.equal(await ui.field(), "And at the export");
      const end = await ui.film("Look at the import");
      ui.answers.open();
      ui.snapshots.open();
      await ui.entry("Look at the import").waitFor();
      steady(await end(), width + " expanded", { sent: true });
      assert.equal(ui.sent().length, 1);
      assert.equal(await ui.field(), "And at the export");
      await ui.close();
    }
    ok("the full conversation continues what the floating one sends");
  },

  /** Only the tab that sends a message shows it on its way. */
  async tabs() {
    const subject = await project();
    await busy(subject);
    const one = await client("tab-one", { width: 1440 });
    const two = await client("tab-two", { width: 1440, context: one.context });
    await one.open(subject);
    await two.open(subject);
    one.leaving.close();
    await one.send("Look at the import");
    await one.pending("Look at the import").waitFor();
    await two.rest(500);
    assert.deepEqual(await two.lines("Look at the import"), []);
    assert.equal(await two.field(), "");
    const end = await two.film("Look at the import");
    one.answers.close();
    one.leaving.open();
    for (const ui of [one, two]) await ui.entry("Look at the import").waitFor();
    const frames = await end();
    assert(frames.every(({ found }) => found <= 1));
    one.answers.open();
    await one.rest(300);
    for (const ui of [one, two])
      assert.equal((await ui.lines("Look at the import")).length, 1);
    assert.deepEqual([one.sent().length, two.sent().length], [1, 0]);
    await two.close();
    await one.close();
    ok("another tab shows only the message that the daemon has");
  },

  /** The conversation is deleted while a message is on its way. */
  async deletion() {
    const subject = await project();
    await busy(subject);
    const ui = await client("deleted", { width: 1440 });
    await ui.open(subject);
    ui.fate("gone");
    await ui.send("Look at the import");
    await ui.item("action-again").waitFor();
    await ui.send("Look at the export");
    await ui.draft.fill("Look at the names");
    assert.equal((await ui.kept("Look at the")).length, 3);
    await stop(subject);
    const { stamp } = await f.api(`subjects/${subject}/deletion`);
    await f.api(`subjects/${subject}/delete`, { stamp });
    await ui.title("Console");
    assert.deepEqual(
      [await ui.kept("Look at the"), await ui.kept(subject)],
      [[], []],
    );
    await ui.close();
    ok("a deletion takes the text along");
  },

  /**
   * The conversation is archived before the device knows what became of its
   * message, and restored here with Undo or by another device.
   */
  async archive() {
    const texts = ["Look at the names", "Look at the import", "And the export"];
    for (const [width, undo] of [
      [390, true],
      [1440, false],
    ])
      for (const fate of ["lost", "gone"]) {
        const label = `${width} ${undo ? "undone" : "elsewhere"} ${fate}`;
        const subject = await project();
        const name = ["archive", width, undo, fate].join("-");
        const ui = await client(name, { width });
        const other = await client(name + "-other", { width });
        for (const one of [ui, other]) await one.open(subject);
        // The first one ends its turn at once, if it arrives at all.
        ui.snapshots.close();
        ui.fate(fate);
        await ui.send(texts[0]);
        await until(() => ui.sent().length === 1, "it leaves");
        if (fate === "lost")
          await f.until((s) => {
            const runs = s.runs.filter((r) => r.subject === subject);
            return (
              s.entries.some((e) => e.text === texts[0]) &&
              runs.every((r) => r.status === "completed")
            );
          });
        await ui.send(texts[1]);
        await ui.draft.fill(texts[2]);
        const archived = `subjects/${subject}/archive`;
        if (undo) {
          const actions = await ui.actions();
          await actions.evaluate(
            (actions, subject) => void actions.archive(subject),
            subject,
          );
          await until(
            () => ui.posts.some(({ path }) => path === archived),
            "the archive",
          );
        } else await f.api(archived, {});
        ui.snapshots.open();
        for (const one of [ui, other]) await one.title("Console");
        const own = texts.slice(fate === "lost" ? 1 : 0);
        // All of it is in the draft, and only there.
        const [key, ...rest] = await ui.kept("Look at the");
        assert(key.endsWith("aeolus.draft." + subject), key);
        assert.deepEqual(rest, [], label);

        if (undo) await ui.item("toast-action").click();
        else await f.api(`subjects/${subject}/restore`, {});
        for (const one of [ui, other]) {
          await one.open(subject);
          await one.rest(300);
          const found = await one.lines(...texts);
          assert.deepEqual(
            found.map(([text]) => text),
            fate === "lost" ? [texts[0]] : [],
            label,
          );
          assert.equal(await one.pending("").count(), 0);
        }
        assert.equal(await ui.field(), own.join("\n"), label);
        assert.equal(await other.field(), "");
        assert.deepEqual([ui.sent().length, other.sent().length], [1, 0]);

        // The user decides about it.
        ui.fate(undefined);
        await ui.item("send").last().click();
        for (const one of [ui, other]) await one.entry(texts[2]).waitFor();
        const { entries } = await f.api();
        const stored = entries.filter(
          (e) => e.subject === subject && e.role === "You",
        );
        for (const text of texts)
          assert.equal(
            stored.filter((e) => e.text.includes(text)).length,
            1,
            `${label}: ${text}`,
          );
        assert.equal(ui.sent().length, 2);
        await other.close();
        await ui.close();
        ok("archived, " + label);
      }
  },

  /** To look at. It checks nothing and runs only by its name. */
  async pictures() {
    for (const width of [390, 1440])
      for (const theme of ["light", "dark"]) {
        for (const kind of ["console", "idle", "step"]) {
          const { subject: make, before } = kinds[kind];
          const subject = await make();
          await before?.(subject);
          const ui = await client(`${kind}-${width}-${theme}`, {
            width,
            theme,
            motion: false,
          });
          await ui.open(subject);
          ui.leaving.close();
          await ui.send("Look at the import of the records");
          await ui.rest(200);
          await ui.shot("sending");
          await ui.send("Then run the checks again");
          await ui.rest(200);
          await ui.shot("two");
          await ui.close();
        }
        for (const language of ["en", "zh-CN"]) {
          const subject = await project();
          await busy(subject);
          const ui = await client(`waiting-${width}-${theme}-${language}`, {
            width,
            theme,
            language,
            motion: false,
            change: before(subject),
          });
          await ui.open(subject);
          await ui.send("Look at the import of the records");
          await ui.rest(200);
          await ui.shot("one");
          await ui.close();
        }
        const subject = await project();
        await busy(subject);
        const ui = await client(`stuck-${width}-${theme}`, {
          width,
          theme,
          motion: false,
        });
        await ui.open(subject);
        ui.fate("gone");
        await ui.send("Look at the import of the records");
        await ui.item("action-again").waitFor();
        await ui.shot("one");
        await ui.send("Then run the checks again");
        await ui.rest(200);
        await ui.shot("two");
        await ui.item("action-edit").first().click();
        await ui.rest(200);
        await ui.shot("edit");
        await ui.close();
      }
    ok("pictures");
  },
};

try {
  for (const [name, run] of Object.entries(cases))
    if (only ? only.split(",").includes(name) : name !== "pictures")
      await run();
  assert.deepEqual(problems, []);
  ok("no violation, warning or error");
} catch (error) {
  for (const page of browser.contexts().flatMap((c) => c.pages()))
    await page.screenshot({ path: screenshots + "/failed.png" });
  console.error(problems.join("\n"));
  throw error;
} finally {
  console_.resolve();
  await browser.close();
  served.close();
  await f.close();
  fast.close();
}
