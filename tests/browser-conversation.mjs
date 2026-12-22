import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { setup } from "./fixture.ts";

// Conversation settings against a real daemon. Only lost responses, refusals,
// older daemons and removed subjects are injected between it and the page.
const worker = {
  command: process.execPath,
  args: [
    "-e",
    `const fs = require("node:fs"), dir = process.cwd();
process.stdin.resume();
(function poll() {
  if (!fs.existsSync(dir)) process.exit(2);
  if (fs.existsSync(dir + "/release")) {
    console.log("done");
    process.exit(0);
  }
  setTimeout(poll, 50);
})();`,
  ],
};
const LOST = "Not confirmed. Switch again to retry the same change.";
const IN_FLIGHT =
  "Delegation is off. Running jobs finish first, then the architect takes over. Jobs not yet started are withdrawn.";

export async function conversationScenarios(browser, listen, settle) {
  const f = await setup({
    web: { enabled: true, listen },
    executors: { worker },
    architect: { adapter: "claude", enabled: ["claude"] },
  });
  try {
    writeFileSync(
      f.dir + "/config/delegation.yaml",
      "assignments:\n  code: {scope: Execute fixture, executor: worker}\n",
    );
    const token = readFileSync(f.dir + "/state/web.token", "utf8").trim();
    for (const theme of ["light", "dark"])
      for (const width of [1360, 390])
        await scenario(browser, listen, settle, f, token, theme, width);
  } finally {
    await f.close();
  }
}

async function scenario(browser, listen, settle, f, token, theme, width) {
  const name = "conversation-" + theme + "-" + width;
  const page = await browser.newPage({
    viewport: { width, height: 844 },
    colorScheme: theme,
  });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const create = (title, text, cwd = f.cwd) =>
    f.api("projects/create", { cwd, title, text });
  // An idle conversation without an unread notice has a plain sidebar row.
  const { subjectId: id } = await create(name, "check");
  const done = await f.until((s) =>
    s.runs.some((r) => r.subject === id && r.status === "completed"),
  );
  for (const i of done.inbox.filter((i) => i.subject === id))
    await f.api("inbox/" + i.id + "/read", {});

  const configured = () => {
    const db = new DatabaseSync(f.dir + "/state/state.sqlite", {
      readOnly: true,
    });
    try {
      return Number(
        db
          .prepare(
            "SELECT count(*) AS n FROM events WHERE topic='subject.configured' AND entity=?",
          )
          .get(id).n,
      );
    } finally {
      db.close();
    }
  };
  const elsewhere = (delegation, subject = id) =>
    f.api("subjects/" + subject + "/configure", { delegation });

  // Requests pass through unless a step replaces one of these handlers.
  let snapshot, configure;
  const posts = [];
  await page.route("**/v1/snapshot*", (route) =>
    snapshot ? snapshot(route) : route.continue(),
  );
  await page.route("**/v1/subjects/*/configure", (route) => {
    posts.push(route.request().postData());
    return configure ? configure(route) : route.continue();
  });
  // Keep the page on its current snapshot while the daemon moves on.
  const hold = () => {
    const gate = Promise.withResolvers();
    snapshot = async (route) => {
      await gate.promise;
      await route.continue();
    };
    return () => {
      snapshot = undefined;
      gate.resolve();
    };
  };
  // The daemon may close an idle pooled connection just before its reuse.
  const pass = (route, options) => route.fetch({ maxRetries: 2, ...options });
  // Edit full snapshots only. Deltas address rows by position.
  const rewrite = (change) => async (route) => {
    const response = await pass(route, {
      url: "http://" + listen + "/v1/snapshot",
    });
    const body = await response.json();
    change(body.state);
    await route.fulfill({ response, json: body });
  };

  const button = (label) =>
    page.getByRole("button", { name: label, exact: true }).first();
  const entry = page.locator('header [data-key="conversation"]');
  const dialog = page.locator("dialog[open]");
  const toggle = dialog.getByRole("switch", { name: "Delegation" });
  // A conversation can have a notice in place of its plain row.
  const row = (title = name) =>
    page.locator("#navigator .session").filter({ hasText: title }).first();
  const shows = async (value, label) => {
    await dialog
      .locator('[role=switch][aria-checked="' + value + '"]')
      .getByText(label, { exact: true })
      .waitFor();
    // The switch keeps focus through every in-place update.
    assert(await toggle.evaluate((n) => n === document.activeElement));
  };
  const enabled = (value) =>
    dialog.locator('[role=switch][aria-disabled="' + !value + '"]').waitFor();
  const visit = async (title = name) => {
    if (width <= 800) await button("Projects").click();
    await row(title).click();
    await page.waitForFunction(
      (title) =>
        document.querySelector("header .title strong").textContent === title,
      title,
    );
  };
  const closed = async () => {
    await page.keyboard.press("Escape");
    await page.locator("dialog").waitFor({ state: "detached" });
  };
  const focused = (locator) =>
    locator.evaluate((n) => n === document.activeElement);
  const check = async (step) => {
    await settle(page);
    assert.deepEqual(
      await page.evaluate(() =>
        [...document.querySelectorAll("header,dialog[open],#navigator")]
          .filter((n) => n.scrollWidth > n.clientWidth + 1)
          .map((n) => n.nodeName),
      ),
      [],
      name + step,
    );
    if (process.env.AEOLUS_SCREENSHOTS)
      await page.screenshot({
        path: process.env.AEOLUS_SCREENSHOTS + "/" + name + step + ".png",
      });
  };

  try {
    await page.goto("http://" + listen);
    await page.fill("#token", token);
    await button("Connect").click();
    await page.waitForSelector("#workspace:not([hidden])");
    // The console itself has no such settings.
    assert.equal(await entry.count(), 0);
    await visit();
    await entry.waitFor();
    const box = await entry.boundingBox();
    assert(box.x >= 0 && box.x + box.width <= width);
    if (width <= 800) assert(box.width >= 40 && box.height >= 40);
    const heading = await page.locator("header .title").boundingBox();
    assert(heading.width > 60 && heading.x + heading.width <= box.x + 1);
    await check("-header");

    // Keyboard only: open, turn off, turn on, close and return.
    await entry.focus();
    await page.keyboard.down("Enter");
    await shows(true, "On");
    // The key is still held when focus arrives on the switch.
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    assert.equal(posts.length, 0);
    const text = await dialog.innerText();
    for (const part of [name, f.cwd, "Claude", "Directory", "Architect"])
      assert(text.includes(part), part);
    assert.match(text, /may delegate according to delegation\.yaml/);
    assert.equal(await row().locator(".off-mark").count(), 0);
    await check("-on");
    await page.keyboard.press("Space");
    await shows(false, "Off");
    await dialog.getByText(/^Aeolus jobs are off\./).waitFor();
    const mark = row().locator(".off-mark");
    await mark.waitFor({ state: "attached" });
    assert.equal(await mark.textContent(), "−");
    assert.equal(
      await row().getAttribute("aria-label"),
      name + " · Delegation off",
    );
    await check("-off");
    await page.keyboard.press("Enter");
    await shows(true, "On");
    await mark.waitFor({ state: "detached" });
    assert.equal(await row().getAttribute("aria-label"), name);
    assert.deepEqual(
      posts.map((p) => JSON.parse(p).delegation),
      ["off", "inherit"],
    );
    assert.equal(configured(), 2);
    await closed();
    assert(await focused(entry));

    // A committed change whose response is lost. The retry repeats the
    // request byte for byte, so the daemon applies it once.
    await entry.click();
    await toggle.waitFor();
    let release = hold();
    posts.length = 0;
    configure = async (route) => {
      configure = undefined;
      const response = await pass(route);
      assert.equal(response.status(), 202);
      await route.abort();
    };
    await toggle.click();
    await dialog.getByRole("alert").getByText(LOST).waitFor();
    await shows(true, "On");
    assert.equal(configured(), 3);
    await check("-lost");
    await toggle.click();
    await shows(true, "Saving…");
    await enabled(false);
    // Pressing again while it is saved sends nothing.
    await page.keyboard.press("Space");
    release();
    await shows(false, "Off");
    await enabled(true);
    assert.equal(posts.length, 2);
    assert.equal(posts[0], posts[1]);
    assert.equal(configured(), 3);
    assert.equal(await dialog.locator("[role=alert]").textContent(), "");

    // Another client changes the open value, then wins against this one.
    await elsewhere("inherit");
    await shows(true, "On");
    release = hold();
    await toggle.click();
    await enabled(false);
    await f.until(
      (s) => s.subjects.find((x) => x.id === id).delegation === "off",
    );
    await elsewhere("inherit");
    release();
    await dialog
      .getByRole("alert")
      .getByText("Delegation changed again. Showing the latest value.")
      .waitFor();
    await shows(true, "On");

    // A refusal leaves the value and shows the daemon's own words.
    configure = (route) => {
      configure = undefined;
      return route.fulfill({
        status: 409,
        json: { error: "Delegation cannot change now" },
      });
    };
    await toggle.click();
    await dialog
      .getByRole("alert")
      .getByText("Delegation cannot change now", { exact: true })
      .waitFor();
    await shows(true, "On");

    // The Actions menu offers the same dialog.
    await closed();
    await button("Actions").click();
    await dialog.getByRole("button", { name: "Conversation settings" }).click();
    await toggle.waitFor();
    await toggle.click();
    await shows(false, "Off");
    await closed();
    assert(await focused(button("Actions")));

    // These two are slow and independent of the palette.
    if (theme === "light") {
      // The header is rebuilt while the connection is down. The dialog stays
      // open, cannot send, and still returns focus to the entry it came from.
      await entry.click();
      await toggle.waitFor();
      const before = posts.length;
      await f.restart();
      await page.waitForFunction(() => document.querySelector("header .error"));
      await enabled(false);
      await page.keyboard.press("Space");
      await enabled(true);
      assert.equal(posts.length, before);
      await shows(false, "Off");
      await closed();
      assert(await focused(entry));

      // Running jobs finish first. The mark follows them to the end.
      const cwd = f.dir + "/" + name,
        jobs = "jobs-" + theme + "-" + width;
      mkdirSync(cwd);
      const { subjectId: busy } = await create(jobs, "develop", cwd);
      await f.until((s) =>
        s.runs.some(
          (r) => r.subject === busy && r.parent && r.status === "running",
        ),
      );
      await visit(jobs);
      await entry.click();
      await shows(true, "On");
      await toggle.click();
      await shows(false, "Off");
      await dialog.getByText(IN_FLIGHT, { exact: true }).waitFor();
      const working = row(jobs);
      await working
        .locator(".off-mark.finishing")
        .waitFor({ state: "attached" });
      assert.equal(
        await working.getAttribute("aria-label"),
        jobs + " · Delegation off · Finishing executor jobs",
      );
      // The mark leaves the running indicator alone.
      assert.equal(await working.locator(".spinner").count(), 1);
      await check("-finishing");
      await closed();
      writeFileSync(cwd + "/release", "");
      await f.until((s) => {
        const runs = s.runs.filter((r) => r.subject === busy);
        return runs.every(
          (r) => !["running", "delegated", "queued"].includes(r.status),
        );
      });
      await working
        .locator(".off-mark")
        .getByText("−")
        .waitFor({ state: "attached" });
      await working.locator(".spinner").waitFor({ state: "detached" });
      if (width <= 800) await button("Projects").click();
      await check("-marks");
      if (width <= 800) await page.keyboard.press("Escape");
    }

    // The dialog closes with its conversation.
    await visit();
    await entry.click();
    await toggle.waitFor();
    snapshot = rewrite((state) => {
      state.subjects = state.subjects.filter((s) => s.id !== id);
    });
    await elsewhere("inherit");
    await page.locator("dialog").waitFor({ state: "detached" });
    assert.equal(await entry.count(), 0);

    // An older daemon has no switch to offer. Its stored value still shows.
    snapshot = rewrite((state) => delete state.features.subjects);
    await elsewhere("off");
    await mark.waitFor({ state: "attached" });
    await visit();
    assert.equal(await entry.count(), 0);
    assert.equal(await mark.textContent(), "−");
    await button("Actions").click();
    await dialog.getByRole("button", { name: "Rotate session" }).waitFor();
    assert.equal(await dialog.getByText("Conversation settings").count(), 0);
    await closed();
    assert.deepEqual(errors, []);
  } finally {
    // A request still being rewritten must not outlive its page.
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.close();
  }
  console.log(name, "passed");
}
