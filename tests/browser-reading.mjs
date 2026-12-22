import assert from "node:assert/strict";

// Read real layouts with native scrolling and frames. Deadlines, snapshots
// and receipts are controlled. A reply stays pending after its write.
const text = Array.from(
  { length: 70 },
  (_, i) => "Step " + (i + 1) + " checks the exported field notes.",
).join("\n\n");

export async function readingScenarios(browser, listen) {
  for (const width of [390, 1360]) {
    const page = await browser.newPage({ viewport: { width, height: 852 } });
    page.setDefaultTimeout(6000);
    const errors = [],
      writes = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("dialog", (d) => {
      errors.push(d.message());
      return d.dismiss();
    });
    const run = { id: "run", subject: "notes", attempt: "a" };
    const state = {
      throughSeq: 1,
      language: "en",
      mainstage: true,
      features: { send: [], inbox: [] },
      profiles: [],
      subjects: [{ id: "notes", title: "Field notes", cwd: "/work/notes" }],
      runs: [{ ...run, status: "running", started: Date.now() }],
      inbox: [],
      inputs: [],
      exchanges: [],
      entries: [],
      timeline: [],
    };
    let stream,
      lose = false;
    await page.routeWebSocket("**/events", (ws) => {
      stream = ws;
    });
    await page.route("**/v1/**", (route) => {
      const req = route.request();
      if (req.method() === "POST") {
        writes.push([
          new URL(req.url()).pathname.slice("/v1/inbox/".length),
          req.postDataJSON().requestId,
        ]);
        if (lose) return route.abort();
      }
      return route.fulfill({
        json: req.url().includes("/v1/snapshot")
          ? { state, revision: String(state.throughSeq) }
          : {},
      });
    });
    const main = page.locator("main");
    const button = (name) =>
      page.getByRole("button", { name, exact: true }).first();
    const navigate = async (name) => {
      if (width <= 800) await button("Projects").click();
      await page
        .locator("#navigator")
        .getByRole("button", { name, exact: true })
        .click();
    };
    const row = (id) => page.locator('[data-entry="' + id + '"]');
    // Leave the reader where it is for much longer than any pause.
    const frames = () =>
      page.evaluate(async () => {
        for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
      });
    const rest = async () => {
      await frames();
      await page.clock.runFor(1500);
      await frames();
    };
    // The daemon's heartbeat. A stream that stays silent counts as lost, which
    // on a slow machine would happen in the middle of a message. Send it only
    // after a check, because it also makes the page measure again.
    const heartbeat = () => stream.send(String(state.throughSeq));
    const unread = async (label) => {
      await rest();
      assert.deepEqual(writes, [], width + " " + label);
      heartbeat();
    };
    const read = async (id, label) => {
      await rest();
      for (let i = 0; !writes.length && i < 20; i++) await rest();
      await rest();
      assert.deepEqual(
        writes.map(([path]) => path),
        [id + "/read"],
        width + " " + label,
      );
      heartbeat();
      return writes.pop();
    };
    const arrive = async (id, notice, body = text) => {
      await navigate("Console");
      const reply = { id, subject: "notes", run: "run", text: body };
      state.entries = [
        { ...reply, id: "ask", role: "You", text: "Check the notes" },
        { ...reply, role: "Architect" },
      ];
      state.inbox = [{ ...notice, id, subject: "notes", source: "run" }];
      stream.send(String(++state.throughSeq));
      await page.locator('[data-key="notice-' + id + '"]').waitFor({
        state: "attached",
      });
    };
    const place = () =>
      main.evaluate((n) => ({
        top: n.scrollTop,
        left: n.scrollHeight - n.clientHeight - n.scrollTop,
        heading:
          n.querySelector("[data-entry]:last-of-type").getBoundingClientRect()
            .top - n.getBoundingClientRect().top,
      }));
    const press = async (key) => {
      await main.evaluate((n) => {
        window.scrolled = new Promise((done) =>
          n.addEventListener("scrollend", done, { once: true }),
        );
      });
      await page.keyboard.press(key);
      await page.evaluate(() => window.scrolled);
    };
    try {
      // The fake clock also delays frames, which would hide the positions an
      // animated jump really paints. Keep the native ones.
      await page.addInitScript(() => {
        const { requestAnimationFrame, cancelAnimationFrame } = window;
        window.keepFrames = () =>
          Object.assign(window, {
            requestAnimationFrame,
            cancelAnimationFrame,
          });
      });
      await page.clock.install();
      await page.goto("http://" + listen);
      await page.evaluate(() => window.keepFrames());
      await page.fill("#token", "synthetic");
      await button("Connect").click();
      await page.locator(".thread").waitFor();

      // The ordinary project link shows the end of the reply, as does End.
      await arrive("scrolled", { kind: "unread" });
      await navigate("Field notes");
      await row("scrolled").waitFor();
      await unread("project link");
      assert((await place()).left < 2);
      await row("scrolled").getByText("Step 70 ").click();
      await press("Home");
      await unread("heading");
      await press("End");
      assert((await place()).left < 2);
      await unread("jump to the end");

      await press("Home");
      let pages = 1;
      for (; (await place()).left > 700; pages++) {
        await unread("page " + pages);
        await press("PageDown");
      }
      assert(pages > 2);
      await unread("page " + pages);
      // A selection interrupts reading until it is released.
      await page.evaluate(() =>
        getSelection().selectAllChildren(document.querySelector("header")),
      );
      await press("End");
      await unread("selected text");
      await page.evaluate(() => getSelection().removeAllRanges());
      await read("scrolled", "read through");

      // Search shows the same message without visiting the inbox.
      await arrive("listed", { kind: "unread" });
      await page.keyboard.press("Control+k");
      await page.locator("dialog[open] input").fill("step 70");
      await page.locator("dialog[open] .summary").click();
      await page.locator("dialog").waitFor({ state: "detached" });
      await unread("search result");
      await navigate("Console");
      lose = true;
      await navigate("Unread · Field notes");
      await row("listed").waitFor();
      const { heading, left } = await place();
      assert(heading >= 0 && heading < 100, width + " heading " + heading);
      assert(left > 700);
      const [, first] = await read("listed", "opened from the unread list");
      // The lost response waits for another display and keeps its identity.
      await button("Actions").click();
      await page.keyboard.press("Escape");
      await page.locator("dialog").waitFor({ state: "detached" });
      lose = false;
      const [, second] = await read("listed", "retry");
      assert.equal(second, first);

      // A short failure is fully visible. Only its inbox entry reads it.
      await arrive("failure", { kind: "review", text: "Stopped" }, "Stopped");
      await navigate("Field notes");
      await row("failure").waitFor();
      await unread("visible failure");
      await navigate(/^Inbox/);
      await main.getByRole("button", { name: "Field notes" }).first().click();
      await row("failure").waitFor();
      await read("failure", "opened failure");
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
}
