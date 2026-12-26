// Archive, find, restore and replace conversations from the app's web export
// against a fixture daemon: the drawer, the sheet, the search, both questions
// of the console and what a second device sees. The database gets some old
// conversations, because nobody can wait for them. Only lost responses, a cut
// connection, an older daemon and the worktrees of one question are injected.
// Usage from the checkout root, with the daemon's dependencies installed:
//   CHROME_BIN=/usr/bin/chromium node app/tests/archive.mjs EXPORT SCREENSHOTS [VIEW...]
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright-core";
import { choice, spoken } from "../../client/archive.js";
import { language, tr, translations } from "../../client/text.js";
import {
  leave,
  reload,
  settled as shown,
  until,
  wheel,
} from "../../tests/browser-client.mjs";
import { freeAddress } from "../../tests/client-fixture.ts";
import { setup } from "../../tests/fixture.ts";
import { database, long as conversation } from "./conversation-data.mjs";
import { actions, device, faults, red } from "./device.mjs";
import { serveExport } from "./serve.mjs";

const [dir, screenshots, ...wanted] = process.argv.slice(2);
assert(dir && screenshots, "usage: archive.mjs EXPORT SCREENSHOTS [VIEW...]");
translations(JSON.parse(readFileSync("ui/zh-CN.json", "utf8")));
mkdirSync(screenshots, { recursive: true });

const views = [
  ["phone", 390, 844, "light", "en"],
  ["phone-dark", 390, 844, "dark", "zh-CN"],
  ["desktop", 1440, 900, "light", "zh-CN"],
  ["desktop-dark", 1440, 900, "dark", "en"],
].filter(([name]) => !wanted.length || wanted.includes(name));
assert(views.length, "no such view");

const DAY = 24 * 60 * 60 * 1000;
// Sixty characters each.
const long = "Rework the usage windows so that both of them reset together";
const chinese = "重做两个用量窗口的重置逻辑，";
const titles = { en: long, "zh-CN": chinese.repeat(5).slice(0, 60) };

// The console chooses the conversation of the present view. Nobody else is
// asked, so every conversation keeps its title.
let target;
/** Holds its choice back. */
let gate;
const models = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const data = JSON.parse(raw);
  const [exchangeId] =
    /(?<=exchangeId=)[\w-]+/.exec(data.messages[0].content) ?? [];
  if (!exchangeId) return res.writeHead(500).end();
  await gate;
  res.writeHead(200, { "content-type": "text/event-stream" });
  const call = {
    index: 0,
    id: "call",
    type: "function",
    function: {
      name: "dispatch_to_subject",
      arguments: JSON.stringify({ exchangeId, subjectId: target }),
    },
  };
  for (const [delta, finish_reason] of [
    [{ role: "assistant", tool_calls: [call] }, null],
    [{}, "tool_calls"],
  ])
    res.write(
      `data: ${JSON.stringify({
        id: "m",
        object: "chat.completion.chunk",
        created: 1,
        model: data.model,
        choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`,
    );
  res.end("data: [DONE]\n\n");
});
models.listen(0, "127.0.0.1");
await once(models, "listening");
const baseUrl = `http://127.0.0.1:${models.address().port}/v1`;
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? "/usr/bin/chromium",
});
try {
  for (const [name, width, height, scheme, locale] of views) {
    language(locale);
    const listen = await freeAddress();
    const f = await setup({
      models: { fast: { model: "fast", baseUrl } },
      web: { enabled: true, listen },
      architect: { adapter: "claude", enabled: ["claude"] },
    });
    const served = await serveExport(dir, listen);
    try {
      await scenario({ f, served, name, width, height, scheme, locale });
    } finally {
      served.close();
      await f.close();
    }
    console.log("ok", name);
  }
} finally {
  await leave(browser);
  models.close();
  models.closeAllConnections();
}

async function scenario(options) {
  const { f, name, width, locale } = options;
  const phone = width < 800;
  async function create(title, text) {
    const cwd = f.dir + "/" + title.toLowerCase().replaceAll(" ", "-");
    mkdirSync(cwd, { recursive: true });
    return (await f.api("projects/create", { cwd, title, text })).subjectId;
  }
  const settled = (id) =>
    f.until((s) => {
      const runs = s.runs.filter((r) => r.subject === id);
      return runs.length && runs.every((r) => r.status === "completed");
    });
  const lost = (route) => route.abort();

  const reader = await create("Reader", "check");
  const cache = await create("Offline cache", "check");
  const busy = await create("Import", "fixture-native-7");
  await settled(reader);
  await settled(cache);
  // One conversation that rests since the daemon put it there, one that was
  // hidden before the archive existed, and the console's line about both.
  const title = titles[locale];
  const deep =
    f.dir + "/clients/northern-region/platform/services/usage-accounting";
  mkdirSync(deep, { recursive: true });
  const now = Date.now();
  const db = new DatabaseSync(f.dir + "/state/state.sqlite");
  // The daemon writes at the same time.
  db.exec("PRAGMA busy_timeout=5000");
  const line = "2 conversations archived after 30 days without activity";
  for (const [table, ...rows] of [
    [
      "subjects(id,body)",
      {
        id: "old",
        title,
        cwd: deep,
        archived: { at: now - 6 * DAY, reason: "age" },
      },
      { id: "hidden", title: "Colour study", cwd: f.dir + "/colour" },
    ],
    [
      "entries(id,body)",
      {
        id: "old-1",
        subject: "old",
        role: "Architect",
        text: "Secret words",
        at: now - 36 * DAY,
      },
      {
        id: "hidden-1",
        subject: "hidden",
        role: "You",
        text: "A question",
        at: now - 80 * DAY,
      },
      { id: "line", subject: "main", role: "Console", text: line, at: now },
    ],
  ])
    for (const row of rows) {
      const subject = table.startsWith("subjects");
      const body = JSON.stringify(
        subject
          ? {
              ...row,
              key: row.cwd,
              adapter: "claude",
              detached: true,
              turns: 0,
            }
          : row,
      );
      if (subject)
        db.prepare("INSERT INTO subjects VALUES(?,?)").run(row.id, body);
      else db.prepare("INSERT INTO entries VALUES(?)").run(body);
    }
  db.close();
  // Any event brings the rows into the next snapshot.
  await f.api(`subjects/${busy}/configure`, { delegation: "off" });
  await f.until((s) => s.archived.length === 2);

  const d = await device(browser, options);
  const other = await device(browser, options);
  const { page, item } = d;
  async function capture(part) {
    assert.deepEqual(await faults(page), [], part);
    await page.screenshot({
      path: `${screenshots}/archive-${name}-${part}.png`,
    });
  }
  const box = (id) => item(id).boundingBox();
  const closed = async (client) => {
    await client.page.keyboard.press("Escape");
    await client.page.getByRole("dialog").waitFor({ state: "detached" });
  };
  const rows = async (client) =>
    (await client.page.getByTestId(/^archived-/).all()).length;
  /** Press the group until it shows its rows. */
  async function unfold(client) {
    await client.drawer();
    const group = client.item("group-archived");
    if ((await group.getAttribute("aria-expanded")) === "false")
      await group.click();
    await client.page
      .getByTestId(/^archived-/)
      .first()
      .waitFor();
  }
  /** The sheet of an archived conversation, from the drawer. */
  async function look(client, id) {
    await unfold(client);
    await client.item("archived-" + id).click();
    await client.item("archive-facts").waitFor();
  }
  const lines = async (id) =>
    (await item(id).innerText()).split("\n").filter(Boolean);

  /**
   * A conversation closes under its reader, who has not stopped scrolling.
   * Only the last look at it can tell the place then. The motion of a phone
   * keeps a screen for a moment while something closes above it.
   */
  async function reading() {
    const id = "notes";
    conversation(database(f), id, 40);
    await d.drawer();
    await item("project-list").getByText("Field notes").first().waitFor();
    const place = () =>
      item("entries").evaluate((list) => {
        const { top } = list.getBoundingClientRect();
        const row = [...list.querySelectorAll('[data-testid^="entry-"]')].find(
          (n) => n.getBoundingClientRect().bottom > top,
        );
        return [row.dataset.testid, row.getBoundingClientRect().top - top];
      });
    const written = async () => {
      const [, value = "{}"] =
        (await d.stored()).find(([key]) => key.endsWith("aeolus.places")) ?? [];
      return "entry-" + JSON.parse(value)[id]?.id;
    };
    for (const [below, up] of [
      ["nothing", 1700],
      ["drawer", 2400],
      ["menu", 3100],
    ]) {
      if (below === "drawer" && !phone) continue;
      await d.visit(id, "Field notes");
      await item("draft").fill("Read below " + below);
      // The list leaves its end only for a hand. A drawer or a menu keeps the
      // hand away, so a script goes on from there.
      await shown(page);
      await wheel(page, item("entries"), -400);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      if (below === "drawer") await d.drawer();
      if (below === "menu") {
        await item("more").click();
        await item("action-archive").waitFor();
      }
      await item("entries").evaluate((list, up) => {
        let step = 1;
        list.scrollTop -= up;
        // Two steps within one frame would be none.
        requestAnimationFrame(function move() {
          if (!list.isConnected) return;
          list.scrollTop += step = -step;
          requestAnimationFrame(move);
        });
      }, up);
      // Without a frame for a while the list rests, and its place is written.
      // Then go on to the next one.
      let row, top;
      for (let i = 0; i < 6; i++) {
        await page.waitForTimeout(700);
        [row, top] = await place();
        if ((await written()) !== row) break;
        await item("entries").evaluate((list) => (list.scrollTop -= 1500));
      }
      assert.notEqual(await written(), row, "it still moves");
      if (below === "menu") await item("action-archive").click();
      else await f.api(`subjects/${id}/archive`, {});
      await d.heading(tr("Console"));
      await d.gone("entry-reply-notes39");
      // It is written as the screen goes, after its movement on a phone.
      await until(async () => (await written()) === row, "the place: " + row);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await look(d, id);
      await item("restore").click();
      await d.heading("Field notes");
      await item(row).waitFor();
      await page.waitForTimeout(400);
      assert.equal(await item("toast-action").count(), 0, "already restored");
      const [again, now] = await place();
      assert.equal(again, row);
      assert(Math.abs(now - top) <= 3, `${top} became ${now}`);
      assert.equal(await item("draft").inputValue(), "Read below " + below);
    }
    d.sent();
    await d.visit(cache, "Offline cache");
  }
  /** The same above the console, where a conversation floats. */
  async function floating() {
    const id = "notes";
    const list = "project-list";
    const float = item("float");
    const of = (id) => float.getByTestId(id);
    const elsewhere = tr("This conversation is archived. Its draft is kept.");
    const said = tr("Archived") + " · Field notes";
    /** This one floats, nothing covers it, and the console is below it. */
    async function floats(title) {
      await page.waitForFunction((title) => {
        const at = (id) => document.querySelector(`[data-testid="${id}"]`);
        const list = at("float")?.querySelector("[data-testid=entries]");
        if (!list || at("float-title").textContent !== title) return false;
        for (let node = list; node; node = node.parentElement)
          if (getComputedStyle(node).opacity !== "1") return false;
        const sheets = "[role=dialog]:not([id^=panel-])";
        return document.querySelectorAll(sheets).length === 1;
      }, title);
      assert.equal(await item("title").textContent(), tr("Console"));
      assert.equal(await page.evaluate(() => location.hash), "");
    }
    const landed = async () => {
      await d.gone("float");
      assert.equal(await item("title").textContent(), tr("Console"));
    };
    const place = () =>
      of("entries").evaluate((list) => {
        const { top } = list.getBoundingClientRect();
        const row = [...list.querySelectorAll('[data-testid^="entry-"]')].find(
          (n) => n.getBoundingClientRect().bottom > top,
        );
        const at = row.getBoundingClientRect().top - top;
        return [row.dataset.testid, Math.round(at)];
      });
    const same = async ([row, top]) => {
      await page.waitForTimeout(400);
      const [again, now] = await place();
      assert.equal(again, row);
      assert(Math.abs(now - top) <= 3, `${top} became ${now}`);
      assert.equal(await of("draft").inputValue(), "Above the console");
    };
    /** In the list, also beside what waits there. */
    const press = async (title) => {
      await d.drawer();
      await item(list)
        .getByTestId(/^(subject|notice)-/)
        .filter({ hasText: title })
        .first()
        .click();
    };
    const box = (node) => node.boundingBox();
    /** A message stands above the composer of the console, not where the
     * floating one was. */
    async function below(text) {
      const node = page.getByText(text, { exact: true });
      await node.waitFor();
      await page.waitForTimeout(300);
      const { y, height } = await box(node);
      const field = await box(item("draft"));
      assert(y > field.y - 200 && y + height < field.y, `${text} at ${y}`);
    }

    await d.drawer();
    await item("main-link").click();
    await d.heading(tr("Console"));
    await press("Field notes");
    await floats("Field notes");
    await of("draft").fill("Above the console");
    const before = await place();
    await wheel(page, of("entries"), -1700);
    const there = await place();
    assert.notDeepEqual(there, before);

    // By the name in its heading, which says it on the console. Undoing it
    // brings back all of it.
    await of("float-conversation").click();
    await item("archive").click();
    await landed();
    await below(said);
    await capture("float-undo");
    assert.equal(await item("draft").inputValue(), "");

    // The offer stays live when a different project and its sheet open.
    // Its place follows the surface, without a second notification.
    await press("Reader");
    await floats("Reader");
    const button = item("toast-action");
    const belowHeading = async () => {
      const head = await box(item("close"));
      const offer = await box(button);
      return (
        offer &&
        offer.y >= head.y + head.height &&
        offer.y < head.y + head.height + 40
      );
    };
    await until(belowHeading, "an existing offer moves below the new heading");
    await of("float-conversation").click();
    await item("archive").waitFor();
    await until(
      async () => (await box(button))?.y < 48,
      "the sheet keeps its controls clear",
    );
    await page.keyboard.press("Escape");
    await floats("Reader");
    await until(belowHeading, "the offer returns to the project");
    await page.keyboard.press("Escape");
    await landed();
    await below(said);
    await button.click();
    await floats("Field notes");
    await same(there);

    // A restore on another device retires only this offer.
    await of("float-conversation").click();
    await item("archive").click();
    await landed();
    await button.waitFor();
    await f.api("subjects/" + id + "/restore", {});
    await d.gone("toast-action");
    await press("Field notes");
    await floats("Field notes");
    await same(there);

    // Someone else does it, also below a sheet of its own.
    for (const covered of [false, true]) {
      if (covered) {
        await of("float-conversation").click();
        await item("archive").waitFor();
      }
      await f.api(`subjects/${id}/archive`, {});
      await landed();
      await below(elsewhere);
      assert.equal(await page.getByRole("dialog").count(), 0);
      assert.equal(await item("toast-action").count(), 0);
      await look(d, id);
      await item("restore").click();
      await floats("Field notes");
      await same(there);
    }

    // The answer arrives after the next one floats. The message is below its
    // heading, and undoing it leaves one of them.
    let answer;
    const late = new Promise((done) => (answer = done));
    d.answer = async (route) => {
      await late;
      await route.continue();
    };
    await of("float-conversation").click();
    await item("archive").click();
    await d.gone("archive");
    await item("close").click();
    await landed();
    await press("Reader");
    await floats("Reader");
    answer();
    const message = page.getByText(said, { exact: true });
    await message.waitFor();
    await page.waitForTimeout(300);
    const head = await box(item("close"));
    const [text, undo, all] = [
      await box(message),
      await box(item("toast-action")),
      await box(float),
    ];
    assert(undo.y >= head.y + head.height, "it covers the heading");
    assert(undo.y < head.y + head.height + 40, "it is too far below");
    assert(undo.height >= 44 && text.x >= all.x, "it is beside the float");
    assert(undo.x + undo.width <= all.x + all.width, "it is cut off");
    await capture("float-message");
    await item("toast-action").click();
    await floats("Field notes");
    await same(there);
    await page.keyboard.press("Escape");
    await landed();

    // The list below goes on, and its group stays as the user left it.
    await unfold(d);
    const had = await rows(d);
    await press("Reader");
    await floats("Reader");
    await f.api(`subjects/${id}/archive`, {});
    const session = await actions(page);
    await until(
      () =>
        session.evaluate(
          (actions, id) => actions.state().archived.some((s) => s.id === id),
          id,
        ),
      "it is in the archive",
    );
    if (!phone) {
      const { x, y } = await box(item("archived-" + id));
      const hit = await page.evaluate(
        ([x, y]) =>
          !!document.elementFromPoint(x, y).closest("[data-testid^=archived-]"),
        [x + 20, y + 20],
      );
      assert.equal(hit, false, "the list can be pressed below the float");
    }
    await floats("Reader");
    // The search opens above it. One step back closes one sheet.
    await page.keyboard.press("Control+k");
    await item("search").fill("Field notes");
    await item("result-archived-" + id).click();
    await item("archive-facts").waitFor();
    await capture("float-sheet");
    for (const sheet of ["archive-facts", "search"]) {
      await page.keyboard.press("Escape");
      await d.gone(sheet);
      assert.equal(await item("float-title").textContent(), "Reader");
    }
    await page.keyboard.press("Escape");
    await landed();
    await d.drawer();
    assert.equal(await rows(d), had + 1);
    const group = item("group-archived");
    assert.equal(await group.getAttribute("aria-expanded"), "true");

    // Restored from there, it takes the place of the one that floats.
    await press("Reader");
    await floats("Reader");
    await page.keyboard.press("Control+k");
    await item("search").fill("Field notes");
    await item("result-archived-" + id).click();
    await item("restore").click();
    await floats("Field notes");
    await same(there);
    await page.keyboard.press("Escape");
    await landed();

    // Inside a project it changes the project.
    await f.api(`subjects/${id}/archive`, {});
    await d.visit(reader, "Reader");
    await look(d, id);
    await item("restore").click();
    await page.waitForFunction(
      () =>
        document.querySelector("[data-testid=title]").textContent ===
        "Field notes",
    );
    assert.equal(await float.count(), 0);
    assert.equal(await item("draft").inputValue(), "Above the console");
    d.sent();
    await d.visit(cache, "Offline cache");
  }
  /** What the title of the window and the button in its header say. */
  async function counts(client, unread) {
    await client.page.waitForFunction(
      (start) => document.title.startsWith(start),
      `(${unread}) `,
    );
    // Beside the panel there is no button.
    if (!phone) return;
    const back = await client.item("back").count();
    const button = client.item(back ? "back" : "projects");
    assert.equal(
      await button.getAttribute("aria-label"),
      tr(back ? "Back" : "Projects") +
        (locale === "en" ? ", " : "，") +
        tr("{count} unread").replace("{count}", unread),
    );
  }

  // The console's line is a message like any other, and nothing is unread.
  await d.shows(spoken(line));
  assert.equal(locale === "en", spoken(line) === line);

  // The group is the last one and folded. The drawer keeps it as it was.
  await d.drawer();
  const group = item("group-archived");
  await group.waitFor();
  assert.equal(await group.getAttribute("aria-expanded"), "false");
  assert.equal(await group.getAttribute("aria-label"), tr("Archived") + " 2");
  assert.equal(await rows(d), 0);
  const list = await item("project-list").innerText();
  assert(list.trim().endsWith(tr("Archived") + "\n2"), list);
  assert(!list.includes(title));
  await capture("folded");
  await group.click();
  await item("archived-hidden").waitFor();
  assert.equal(await group.getAttribute("aria-expanded"), "true");
  // One that was hidden has the time of its last message instead.
  assert.deepEqual(
    await page
      .getByTestId(/^archived-/)
      .evaluateAll((nodes) => nodes.map((n) => n.dataset.testid)),
    ["archived-old", "archived-hidden"],
  );
  assert.deepEqual(await lines("archived-old"), [
    title,
    "usage-accounting · 36d " + tr("ago"),
  ]);
  await capture("unfolded");
  // At the end of a list that scrolls, its rows would open below the edge.
  await group.click();
  assert.equal(await rows(d), 0);
  await page.setViewportSize({ width, height: 420 });
  const panel = item("project-list");
  /** How far it is scrolled, and how far it could be. */
  const place = () =>
    panel.evaluate(({ scrollHeight, scrollTop, clientHeight }) => [
      Math.round(scrollTop),
      scrollHeight - clientHeight,
    ]);
  let before;
  await until(async () => {
    await panel.evaluate((list) => {
      list.scrollTop = list.scrollHeight;
    });
    const [at, end] = await place();
    before = at;
    return at > 0 && at >= end - 1;
  }, "the end of the list");
  await group.click();
  await item("archived-hidden").waitFor();
  await until(async () => {
    const [at, end] = await place();
    return at > before && at >= end - 1;
  }, "the rows of the group");
  const [around, heading] = [
    await box("project-list"),
    await box("group-archived"),
  ];
  assert(heading.y >= around.y - 1, "The heading left the screen");
  // The links still fit beside the theme switch on a short screen.
  const foot = await box("settings-link");
  const theme = await box("theme");
  assert(foot.height >= 44 && theme.height >= 44);
  assert(foot.x + foot.width <= theme.x + 1);
  if (await item("usage-link").count()) {
    const usage = await box("usage-link");
    assert(Math.abs(usage.y - foot.y) < 1);
    assert(usage.width >= 44 && usage.x + usage.width <= foot.x + 1);
  }
  await page.setViewportSize({ width, height: options.height });
  if (phone) {
    await item("hide-projects").click();
    await d.drawer();
    assert.equal(await group.getAttribute("aria-expanded"), "true");
  }

  // The sheet says what the snapshot knows and promises no messages.
  await look(d, "old");
  await d.shows(tr("Archived conversation"));
  await d.shows(deep);
  const facts = await lines("archive-facts");
  assert.equal(facts.length, 2);
  assert(facts[0].startsWith(tr("Last activity") + " · "), facts[0]);
  assert(facts[0].endsWith(" · 36d " + tr("ago")), facts[0]);
  assert.equal(
    facts[1],
    tr("Archived after {days} days without activity").replace("{days}", "30"),
  );
  await d.shows(
    tr("Its messages are kept. Restore the conversation to read them."),
  );
  assert.deepEqual(
    [await red(item("delete")), await red(item("restore"))],
    [true, false],
  );
  await item("conversation-target").getByText(title, { exact: true }).waitFor();
  await capture("sheet");
  await closed(d);
  await look(d, "hidden");
  assert.equal((await lines("archive-facts")).length, 1);
  await closed(d);
  assert.deepEqual(d.sent(), []);

  // Both devices have the conversation open, each with a draft of its own.
  for (const [client, text] of [
    [other, "Other draft"],
    [d, "Own draft"],
  ]) {
    await client.visit(cache, "Offline cache");
    await client.item("draft").fill(text);
  }
  for (const client of [d, other]) await counts(client, 2);
  // Directly above the deletion, and no question comes first.
  await item("more").click();
  await item("action-archive").waitFor();
  assert.deepEqual(
    (
      await page
        .getByTestId(/^action-/)
        .evaluateAll((nodes) => nodes.map((n) => n.dataset.testid))
    ).slice(-2),
    ["action-archive", "action-delete"],
  );
  assert.equal(await red(item("action-archive")), false);
  await capture("menu");
  const elsewhere = tr("This conversation is archived. Its draft is kept.");
  await page.evaluate((text) => {
    window.wrong = false;
    new MutationObserver(() => {
      window.wrong ||= document.body.textContent.includes(text);
    }).observe(document.body, {
      characterData: true,
      childList: true,
      subtree: true,
    });
  }, elsewhere);
  await item("action-archive").click();
  await d.heading(tr("Console"));
  await d.shows(tr("Archived") + " · Offline cache");
  // That is for the other device, and not even for a moment for this one.
  assert.equal(await page.evaluate(() => window.wrong), false);
  const undo = item("toast-action");
  await undo.waitFor();
  assert((await box("toast-action")).height >= 44);
  await capture("undo");
  let posts = d.sent();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].path, `subjects/${cache}/archive`);
  assert.deepEqual(Object.keys(posts[0]).toSorted(), ["path", "requestId"]);
  // The second device follows and says what happened to the open one.
  await other.heading(tr("Console"));
  await other.shows(elsewhere);
  assert.equal(await other.item("toast-action").count(), 0);
  // Its unread reply waits with it.
  for (const client of [d, other]) await counts(client, 1);

  // Undo returns to the conversation, and each device has its own text.
  await undo.click();
  await d.heading("Offline cache");
  assert.equal(await item("draft").inputValue(), "Own draft");
  for (const client of [d, other]) await counts(client, 2);
  await d.gone("toast-action");
  assert.equal(d.sent()[0].path, `subjects/${cache}/restore`);
  await other.drawer();
  await other.item("project-list").getByText("Offline cache").first().waitFor();
  await other.visit(cache, "Offline cache");
  assert.equal(await other.item("draft").inputValue(), "Other draft");
  await other.drawer();
  await other.item("main-link").click();
  await other.heading(tr("Console"));

  await reading();
  await floating();

  // The settings have both below everything else. A lost answer changes
  // nothing here, and the next press is a new request.
  await item("conversation").click();
  await item("archive").waitFor();
  const tops = await d.tops("delegation", "archive", "delete");
  assert(tops[0] < tops[1] && tops[1] < tops[2], "order: " + tops);
  await capture("settings");
  d.answer = lost;
  await item("archive").click();
  await d.shows(tr("Response not confirmed"));
  await d.heading("Offline cache");
  await item("conversation").click();
  await item("archive").click();
  await d.heading(tr("Console"));
  await d.shows(tr("Archived") + " · Offline cache");
  posts = d.sent();
  assert.equal(posts.length, 2);
  assert.notEqual(posts[0].requestId, posts[1].requestId);

  // One device looks at it while the other restores it.
  await look(other, cache);
  await look(d, cache);
  await item("restore").click();
  await d.heading("Offline cache");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  assert.equal(await item("draft").inputValue(), "Own draft");
  await other.gone("archive-facts");
  await other.shows(tr("Restored") + " · Offline cache");
  await other.heading(tr("Console"));
  assert.equal(d.sent().length, 1);

  // Offline nothing happens. A refusal says what to do first.
  const back = d.cut();
  await d.shows(tr("Offline"));
  await item("more").click();
  await item("action-archive").click();
  await d.shows(tr("Offline. Nothing was changed."));
  back();
  const status = phone ? "offline-cache" : tr("Connected");
  await item("status")
    .and(page.getByText(status, { exact: true }))
    .waitFor();
  assert.deepEqual(d.sent(), []);
  await d.visit(busy, "Import");
  await item("more").click();
  await item("action-archive").click();
  await d.shows(
    tr(
      "Work is in progress or queued. Wait for it or cancel it before you archive this conversation.",
    ),
  );
  await capture("refused");
  await d.heading("Import");
  writeFileSync(f.dir + "/fixture-native-7", "");
  await settled(busy);
  d.sent();

  // The search finds titles and directories below everything else. It looks
  // once per input, so the device has to know about the third one first.
  await f.api(`subjects/${cache}/archive`, {});
  await d.drawer();
  await item("group-archived").filter({ hasText: "3" }).waitFor();
  const find = async (text) => {
    await d.drawer();
    await item("search-projects").click();
    await item("search").fill(text);
  };
  await find("usage-acc");
  await item("result-archived-old").waitFor();
  await capture("search");
  await item("search").fill("Offline");
  await item("result-archived-" + cache).waitFor();
  assert.equal(await item("result-subject-" + cache).count(), 0);
  await item("search").fill("Secret words");
  await d.shows(tr("No matches for") + " “Secret words”");
  await item("search").fill(title.slice(4, 24));
  await item("result-archived-old").click();
  await item("archive-facts").waitFor();
  await page.keyboard.press("Escape");
  await d.gone("archive-facts");
  await item("result-archived-old").waitFor();
  await closed(d);

  // The deletion is the usual one. It goes with every draft, and whoever
  // looks at the conversation elsewhere learns about it.
  await look(other, cache);
  await look(d, cache);
  await item("delete").click();
  await item("delete-gone").waitFor();
  await d.shows(tr("Delete conversation"));
  await item("dismiss").click();
  await d.gone("delete-gone");
  await item("archive-facts").waitFor();
  await item("delete").click();
  await item("confirm")
    .and(page.locator(":not([aria-disabled=true])"))
    .waitFor();
  assert(JSON.stringify(await d.stored()).includes("Own draft"));
  await item("confirm").click();
  await d.shows(tr("Deleted") + " · Offline cache");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await other.gone("archive-facts");
  await other.shows(tr("This conversation is deleted."));
  for (const client of [d, other]) {
    const stored = JSON.stringify(await client.stored());
    assert(!stored.includes(cache) && !stored.includes('draft"'), stored);
  }
  await other.close();

  // The console asks before anything goes to an archived conversation.
  target = "old";
  await d.drawer();
  await item("main-link").click();
  await d.heading(tr("Console"));
  await item("draft").fill(title + ": check the retry path as well");
  let choose;
  gate = new Promise((done) => (choose = done));
  let live = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/v1/live")) live++;
  });
  await item("send").click();
  // The console thinks about it below a project, where nobody sees that.
  const block = item("entries")
    .first()
    .getByTestId(/^work-/);
  await block.waitFor();
  while (!live) await page.waitForTimeout(50);
  await d.drawer();
  await item("project-list").getByText("Reader").first().click();
  await item("float").getByTestId("draft").waitFor();
  await page.waitForTimeout(700);
  const seen = live;
  await page.waitForTimeout(1200);
  assert.equal(live, seen, "nobody sees what the console does");
  choose();
  const asked = await f.until((s) =>
    s.inbox.some((i) => i.subject === "main" && i.questionId),
  );
  const first = asked.inbox.find((i) => i.subject === "main" && i.questionId);
  // Its question opens above the project and closes before it.
  const session = await actions(page);
  await until(
    () =>
      session.evaluate(
        (actions, id) => actions.state().inbox.some((i) => i.id === id),
        first.id,
      ),
    "the question arrives",
  );
  assert.equal(await block.count(), 1, "the console stands still");
  await session.evaluate(
    (actions, id) => actions.show("Decision", { id }),
    first.id,
  );
  await item("answer-send").waitFor();
  await capture("float-question");
  await page.keyboard.press("Escape");
  await d.gone("answer-send");
  assert.equal(await item("float-title").textContent(), "Reader");
  await page.keyboard.press("Escape");
  await d.gone("float");
  await block.waitFor({ state: "detached" });
  const question = asked.entries.find((e) => e.id === first.id).text;
  const { choices } = first.form;
  assert.equal(choices.length, 3);
  await d.shows(spoken(question).split("\n")[0]).catch(() => {});
  await d.drawer();
  await item("notice-" + first.id).click();
  await item("answer-send").waitFor();
  const words = async () =>
    (await page.getByRole("dialog").innerText()).replace(/\s+/g, " ");
  for (const part of [
    ...spoken(question).split("\n"),
    ...choices.map((c) => choice(question, c)),
  ])
    assert((await words()).includes(part), part);
  assert.equal(await red(item("answer-send")), false);
  await capture("question");
  await item("choice-1").click();
  await item("answer-send").click();
  await d.gone("answer-send");

  // Only now something can be lost, and only now the button is red.
  const review = await f.until((s) =>
    s.inbox.some((i) => i.kind === "confirmation"),
  );
  const second = review.inbox.find((i) => i.kind === "confirmation");
  const { text } = review.entries.find((e) => e.id === second.id);
  const trees = ["usage-windows", "usage-accounting-retry"].map(
    (branch) =>
      `- Worktree · /home/dev/.local/state/aeolus/worktrees/${branch}-3f2a91 · aeolus/${branch}`,
  );
  const [head, tail] = text.split("\n\nYour request\n");
  const full = [head, ...trees].join("\n") + "\n\nYour request\n" + tail;
  d.snapshot = (state) => {
    for (const row of state.entries) if (row.id === second.id) row.text = full;
  };
  await reload(page);
  await d.drawer();
  await item("notice-" + second.id).click();
  await item("answer-approve").waitFor();
  for (const part of spoken(full).split("\n"))
    assert((await words()).includes(part.trim()), part);
  assert.deepEqual(
    [await red(item("answer-approve")), await red(item("answer-decline"))],
    [true, false],
  );
  // Whoever does not scroll has read it all the same.
  const undone = await item("answer-approve").evaluate((button, start) => {
    const dialog = button.closest("[role=dialog]");
    const text = document.createTreeWalker(dialog, NodeFilter.SHOW_TEXT);
    while (text.nextNode())
      if (text.currentNode.data.startsWith(start)) {
        const range = document.createRange();
        range.setStart(text.currentNode, 0);
        range.setEnd(text.currentNode, start.length);
        const box = range.getBoundingClientRect();
        const hit = document.elementFromPoint(
          (box.left + box.right) / 2,
          box.bottom - 4,
        );
        return !!hit && text.currentNode.parentElement.contains(hit);
      }
  }, spoken(full).split("\n")[0]);
  assert.equal(undone, true, "the first line is on the screen");
  await capture("confirmation");
  d.snapshot = undefined;
  await item("answer-approve").click();
  await d.gone("answer-approve");
  const done = await f.until(
    (s) =>
      !s.archived.some((a) => a.id === "old") &&
      s.subjects.some((a) => a.cwd === deep),
  );
  assert.equal(done.deleted.at(-1).id, "old");
  assert(
    done.runs.some((r) => r.text.endsWith("check the retry path as well")),
  );
  await unfold(d);
  await d.gone("archived-old");
  assert.equal(await rows(d), 1);

  // The settings name the limit. The app does not change it.
  await item("settings-link").click();
  await item("archive-rule").waitFor();
  assert.match(
    await item("archive-rule").innerText(),
    /30.*archive\.afterDays/,
  );
  await item("archive-rule").scrollIntoViewIfNeeded();
  await capture("rule");

  // An older daemon has none of it.
  d.snapshot = (state) => {
    state.features.subjects = ["configure", "delete"];
    delete state.archived;
    delete state.archiveAfterDays;
  };
  await reload(page);
  await item("language").or(item("tab-general")).first().waitFor();
  assert.equal(await item("archive-rule").count(), 0);
  if (phone) await item("back").click();
  await d.visit(reader, "Reader");
  await item("more").click();
  await item("action-delete").waitFor();
  assert.equal(await item("action-archive").count(), 0);
  await item("action-configure").click();
  await item("delete").waitFor();
  assert.equal(await item("archive").count(), 0);
  await closed(d);
  await d.drawer();
  assert.equal(await item("group-archived").count(), 0);
  await d.close();
}
