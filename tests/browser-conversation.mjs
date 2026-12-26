import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { connect, enter, openDrawer, overflowing } from "./browser-client.mjs";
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
    // Inside a project of a narrow page only a finger opens the list.
    hasTouch: width <= 800,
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

  const item = (id) => page.getByTestId(id);
  const entry = item("conversation");
  const dialog = page.getByRole("dialog").last();
  const toggle = dialog.getByRole("switch", { name: "Delegation" });
  const alert = dialog.getByRole("alert");
  // A conversation can have a notice in place of its plain row.
  // The directory shown on another row can have this conversation's name.
  // Identify the title at the start of the accessible label.
  const row = (title = name) =>
    item("project-list")
      .getByRole("button", {
        name: new RegExp("^" + RegExp.escape(title) + " · "),
      })
      .first();
  // It ends with the directory, which the old client showed as a tooltip.
  const label = async (title, cwd = f.cwd) => {
    const text = await row(title).getAttribute("aria-label");
    assert(text.endsWith(" · " + cwd), text);
    return text.slice(0, -(" · " + cwd).length);
  };
  const shows = async (value, label) => {
    await dialog
      .locator('[role=switch][aria-checked="' + value + '"]')
      .getByText(label, { exact: true })
      .waitFor();
    // The switch keeps focus through every in-place update.
    assert(await toggle.evaluate((n) => n === document.activeElement));
  };
  const enabled = (value) =>
    dialog
      .locator(
        "[role=switch]" +
          (value ? ':not([aria-disabled="true"])' : '[aria-disabled="true"]'),
      )
      .waitFor();
  const drawer = async () => {
    if (width <= 800) await openDrawer(page);
  };
  const visit = async (title = name) => {
    await drawer();
    await row(title).click();
    await enter(page, title);
  };
  const closed = async () => {
    await page.keyboard.press("Escape");
    await toggle.waitFor({ state: "detached" });
  };
  // A drawer is drawn when it opens. Look there, then return to the dialog.
  const sidebar = async (look) => {
    if (width > 800) return look();
    await closed();
    await drawer();
    await look();
    await page.keyboard.press("Escape");
    await entry.click();
    await toggle.waitFor();
  };
  const focused = (locator) =>
    locator.evaluate((n) => n === document.activeElement);
  const check = async (step) => {
    await settle(page);
    assert.deepEqual(await overflowing(page), [], name + step);
    if (process.env.AEOLUS_SCREENSHOTS)
      await page.screenshot({
        path: process.env.AEOLUS_SCREENSHOTS + "/" + name + step + ".png",
      });
  };

  try {
    await connect(page, listen, token);
    // The console itself has no such settings.
    assert.equal(await entry.count(), 0);
    await visit();
    await entry.waitFor();
    const box = await entry.boundingBox();
    assert(box.x >= 0 && box.x + box.width <= width);
    if (width <= 800) assert(box.width >= 40 && box.height >= 40);
    // The drawer that led here is still closing above the name.
    if (width <= 800) await item("panel-left").waitFor({ state: "hidden" });
    // The name itself opens them, and nothing lies above it.
    const heading = await item("title").boundingBox();
    assert(heading.width > 60);
    assert(heading.x >= box.x && heading.y >= box.y);
    assert(heading.x + heading.width <= box.x + box.width);
    await item("title").click({ position: { x: 5, y: 8 }, force: true });
    await page.getByTestId("delegation").waitFor();
    await page.keyboard.press("Escape");
    await page.getByTestId("delegation").waitFor({ state: "detached" });
    await check("-header");

    // Keyboard only: open, turn off, turn on, close and return.
    await entry.focus();
    await page.keyboard.down("Enter");
    await shows(true, "On");
    // The key is still held when focus arrives on the switch.
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    // A press would have reached the daemon by now.
    await page.evaluate(async () => {
      for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
    });
    assert.equal(posts.length, 0, "a held key");
    const text = await dialog.innerText();
    for (const part of [name, f.cwd, "Claude", "Directory", "Architect"])
      assert(text.includes(part), part);
    assert.match(text, /may delegate according to delegation\.yaml/);
    assert.equal(await row().getByTestId("off-mark").count(), 0);
    await check("-on");
    await page.keyboard.press("Space");
    await shows(false, "Off");
    await dialog.getByText(/^Aeolus jobs are off\./).waitFor();
    const mark = row().getByTestId("off-mark");
    await sidebar(async () => {
      await mark.waitFor();
      assert.equal(await mark.textContent(), "−");
      assert.equal(await label(), name + " · Delegation off");
    });
    await check("-off");
    await page.keyboard.press("Enter");
    await shows(true, "On");
    await sidebar(async () => {
      await mark.waitFor({ state: "detached" });
      assert.equal(await label(), name);
    });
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
    await alert.getByText(LOST).waitFor();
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
    assert.equal(await alert.count(), 0);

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
    await alert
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
    await alert
      .getByText("Delegation cannot change now", { exact: true })
      .waitFor();
    await shows(true, "On");

    // The Actions menu offers the same dialog.
    await closed();
    await item("more").click();
    await dialog.getByRole("button", { name: "Conversation settings" }).click();
    await toggle.waitFor();
    await toggle.click();
    await shows(false, "Off");
    await closed();
    assert(await focused(item("more")));

    // These two are slow and independent of the palette.
    if (theme === "light") {
      // The header changes while the connection is down. The dialog stays
      // open, cannot send, and still returns focus to the entry it came from.
      await entry.click();
      await toggle.waitFor();
      const before = posts.length;
      await f.restart();
      await item("status").getByText("Offline").waitFor();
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
      await sidebar(async () => {
        await working.getByTestId("finishing-mark").waitFor();
        // The mark leaves the state of the run beside it alone.
        const finishing = jobs + " · Delegation off · Finishing executor jobs";
        assert.equal(await label(jobs, cwd), finishing + " · Delegating");
      });
      await check("-finishing");
      await closed();
      writeFileSync(cwd + "/release", "");
      await f.until((s) => {
        const runs = s.runs.filter((r) => r.subject === busy);
        return runs.every(
          (r) => !["running", "delegated", "queued"].includes(r.status),
        );
      });
      await drawer();
      await working.getByTestId("off-mark").getByText("−").waitFor();
      await item("project-list")
        .locator('[aria-label*="Delegating"]')
        .waitFor({ state: "detached" });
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
    await toggle.waitFor({ state: "detached" });
    assert.equal(await entry.count(), 0);

    // An older daemon has no switch to offer. Its stored value still shows.
    snapshot = rewrite((state) => delete state.features.subjects);
    await elsewhere("off");
    await drawer();
    await mark.waitFor();
    assert.equal(await mark.textContent(), "−");
    await row().click();
    await enter(page, name);
    assert.equal(await entry.count(), 0);
    await item("more").click();
    await dialog.getByRole("button", { name: "Rotate session" }).waitFor();
    assert.equal(await dialog.getByText("Conversation settings").count(), 0);
    await page.keyboard.press("Escape");
    assert.deepEqual(errors, []);
  } finally {
    // A request still being rewritten must not outlive its page.
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.close();
  }
  console.log(name, "passed");
}
