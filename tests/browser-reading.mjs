import assert from "node:assert/strict";
import {
  connect,
  enter,
  navigate,
  openDrawer,
  settled,
} from "./browser-client.mjs";

// Read real layouts with native scrolling and frames. Deadlines, snapshots
// and receipts are controlled. A reply stays pending after its write.
const text = Array.from(
  { length: 70 },
  (_, i) => "Step " + (i + 1) + " checks the exported field notes.",
).join("\n\n");

export async function readingScenarios(browser, listen) {
  for (const width of [700, 1360]) {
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
    const main = page.getByTestId("entries");
    const row = (id) => page.getByTestId("entry-" + id);
    // Leave the reader where it is for much longer than any pause.
    const frames = () =>
      page.evaluate(async () => {
        for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
      });
    // A pause begins with a painted frame, which a busy machine paints late.
    // Between the steps of the clock it can still begin and end.
    const rest = async () => {
      for (let i = 0; i < 3; i++) {
        await frames();
        await page.clock.runFor(500);
      }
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
      await navigate(page, "main-link");
      const reply = { id, subject: "notes", run: "run", text: body };
      state.entries = [
        { ...reply, id: "ask", role: "You", text: "Check the notes" },
        { ...reply, role: "Architect" },
      ];
      state.inbox = [{ ...notice, id, subject: "notes", source: "run" }];
      await Promise.all([
        page.waitForResponse((r) => r.url().includes("/v1/snapshot")),
        stream.send(String(++state.throughSeq)),
      ]);
      await frames();
    };
    const place = () =>
      main.evaluate((n) => ({
        top: n.scrollTop,
        left: n.scrollHeight - n.clientHeight - n.scrollTop,
        heading:
          [...n.querySelectorAll('[data-testid^="entry-"]')]
            .at(-1)
            .getBoundingClientRect().top - n.getBoundingClientRect().top,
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
      page.once("load", () => page.evaluate(() => window.keepFrames()));
      await connect(page, listen, "synthetic");

      // The first visit begins at the heading of the unread reply. The next
      // one returns to the end that End has shown.
      await arrive("scrolled", { kind: "unread" });
      await navigate(page, "subject-notes");
      await row("scrolled").waitFor();
      await unread("project link");
      const start = await place();
      assert(Math.abs(start.heading) <= 1, width + " at " + start.heading);
      assert(start.left > 700);
      await main.focus();
      await press("End");
      assert((await place()).left < 2);
      await unread("jump to the end of a first visit");
      await navigate(page, "main-link");
      await navigate(page, "subject-notes");
      await row("scrolled").waitFor();
      await unread("next visit");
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
        getSelection().selectAllChildren(
          document.querySelector('[data-testid="title"]').parentElement,
        ),
      );
      await press("End");
      await unread("selected text");
      await page.evaluate(() => getSelection().removeAllRanges());
      await read("scrolled", "read through");

      // Search shows the same message without visiting the inbox.
      await arrive("listed", { kind: "unread" });
      await page.getByTestId("more").click();
      await page.getByTestId("action-search").click();
      await page.getByTestId("search").fill("step 70");
      await page.getByTestId("result-notes-listed").click();
      await page.getByTestId("search").waitFor({ state: "detached" });
      await enter(page);
      await unread("search result");
      await navigate(page, "main-link");
      lose = true;
      await openDrawer(page);
      await page.getByTestId("notice-listed").click();
      const float = page.getByTestId("float");
      await float.getByTestId("entry-listed").waitFor();
      // A lost response goes again after a while on screen, and then after
      // another display, always under its identity.
      for (let i = 0; writes.length < 2 && i < 20; i++) await rest();
      const [[path, first], [, again]] = writes.splice(0);
      assert.deepEqual([path, again], ["listed/read", first], String(width));
      heartbeat();
      lose = false;
      await enter(page);
      await settled(page);
      const { heading, left } = await place();
      assert(heading >= 0 && heading < 100, width + " heading " + heading);
      assert(left > 700);
      const [, second] = await read("listed", "retry");
      assert.equal(second, first);

      // A short failure is fully visible. Only its inbox entry reads it.
      await arrive("failure", { kind: "review", text: "Stopped" }, "Stopped");
      await navigate(page, "subject-notes");
      await row("failure").waitFor();
      await unread("visible failure");
      await navigate(page, "group-inbox");
      await page.getByTestId("item-failure").click();
      await row("failure").waitFor();
      await read("failure", "opened failure");

      if (await float.count()) await page.getByTestId("close").click();
      // A lost write goes again by itself where nothing else happens: no
      // heartbeat, snapshot, scroll or layout change after the loss. The
      // reply arrives while the open conversation stands still.
      await navigate(page, "subject-notes");
      await unread("before a quiet reply");
      lose = true;
      state.entries.push({
        id: "quiet",
        subject: "notes",
        run: "run",
        role: "Architect",
        text: "Quiet reply",
      });
      state.inbox = [
        { kind: "unread", id: "quiet", subject: "notes", source: "run" },
      ];
      await Promise.all([
        page.waitForResponse((r) => r.url().includes("/v1/snapshot")),
        stream.send(String(++state.throughSeq)),
      ]);
      await row("quiet").waitFor();
      const tick = async () => {
        await frames();
        await page.clock.runFor(100);
      };
      for (let i = 0; !writes.length && i < 20; i++) await tick();
      assert.deepEqual(
        writes.map(([path]) => path),
        ["quiet/read"],
        width + " lost write",
      );
      for (let i = 0; writes.length < 2 && i < 30; i++) await tick();
      const [[, lost], [, repeated] = []] = writes.splice(0);
      assert.equal(repeated, lost, width + " sent again on a quiet screen");
      lose = false;

      // An item opened while it is on screen already is read as well.
      await arrive("shown", { kind: "review", text: "Stopped" }, "Stopped");
      await navigate(page, "subject-notes");
      await row("shown").waitFor();
      await unread("failure on screen");
      await openDrawer(page);
      await page.getByTestId("panel-left").getByTestId("notice-shown").click();
      await read("shown", "opened on screen");

      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
}
