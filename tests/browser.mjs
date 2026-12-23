// Offline browser exercise with an installed Chromium executable and the
// client that `pnpm build:web` left in web/. Usage from the checkout root:
//   CHROME_BIN=/usr/bin/chromium node tests/browser.mjs [SCENARIO...]
import { chromium } from "playwright-core";
import { setup } from "./fixture.ts";
import { router } from "./router-fixture.ts";
import { workspaceScenarios } from "./browser-workspace.mjs";
import { conversationScenarios } from "./browser-conversation.mjs";
import { accessScenarios, rememberedScenarios } from "./browser-access.mjs";
import { activityScenarios } from "./browser-progress.mjs";
import { readingScenarios } from "./browser-reading.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { once } from "node:events";
async function settle(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.allSettled(
      document
        .getAnimations()
        .filter((a) => Number.isFinite(a.effect.getTiming().iterations))
        .map((a) => a.finished),
    );
  });
}
async function address() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const listen = "127.0.0.1:" + probe.address().port;
  probe.close();
  await once(probe, "close");
  return listen;
}

// Keep the working Fast fixture separate from tests of unavailable title generation.
async function consoleProgress(browser) {
  const listen = await address();
  const gate = Promise.withResolvers();
  const fast = await router(() => gate.promise);
  let service;
  const clients = [];
  try {
    service = await setup({
      models: fast.models,
      web: { enabled: true, listen },
    });
    const token = readFileSync(service.dir + "/state/web.token", "utf8").trim();
    for (const width of [1360, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 852 } });
      page.setDefaultTimeout(6000);
      await page.goto("http://" + listen);
      if (width === 390)
        await page.evaluate(() => {
          localStorage.setItem("aeolus.language", "zh-CN");
          localStorage.setItem("aeolus.theme", "dark");
        });
      await page.fill("#token", token);
      // The language saved above may already have translated the label.
      await page.locator("#login button").click();
      await page.waitForSelector("#workspace:not([hidden])");
      const label = width === 390 ? "主台 · 处理中…" : "Console · Processing…";
      clients.push({
        page,
        processing: page.locator(".thread").getByText(label, { exact: true }),
      });
    }
    // No send action in either tab can force a local refresh.
    await service.api("mainstage/send", { text: "Local reply shared" });
    for (const { processing } of clients) await processing.waitFor();
    assert.equal((await service.api()).runs.length, 0);
    gate.resolve();
    for (const { page, processing } of clients) {
      await page
        .locator(".thread")
        .getByText("Console response shared", { exact: true })
        .waitFor();
      await processing.waitFor({ state: "detached" });
      await page.close();
    }
  } finally {
    gate.resolve();
    fast.close();
    await service?.close();
  }
}

assert(existsSync("web/index.html"), "run pnpm build:web first");

// Conversations of real workers, through the listener and its stream.
async function projects(browser, f, listen) {
  const errors = [];
  for (const width of [1360, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 852 } });
    page.setDefaultTimeout(6000);
    page.on("pageerror", (e) => {
      console.error(e);
      errors.push(e);
    });
    page.on("console", (m) => {
      if (m.type() === "error") console.error(m.text());
    });
    const button = (name) =>
      page.getByRole("button", { name, exact: true }).first();
    const click = async (name) => {
      if (
        width <= 800 &&
        ["Console", "Inbox", "Usage", "Settings", "设置"].includes(name)
      ) {
        await button(name === "设置" ? "项目" : "Projects").click();
      }
      await button(name).click();
    };
    const check = async (name) => {
      await settle(page);
      assert.ok(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            document.querySelector("#workspace").scrollLeft === 0 &&
            document.querySelector("main").getBoundingClientRect().left >= 0 &&
            document.querySelector("main").getBoundingClientRect().right <=
              innerWidth + 1 &&
            !document.querySelector("main").hidden,
        ),
      );
      if (process.env.AEOLUS_SCREENSHOTS)
        await page.screenshot({
          path: process.env.AEOLUS_SCREENSHOTS + "/" + width + name + ".png",
        });
    };
    await page.goto("http://" + listen);
    // Build the actual card against a synthetic snapshot. No live executor
    // or provider is needed for a specific interruption and usage record.
    const recoveryCard = async (chinese) => {
      const compact = await page.evaluate(async (chinese) => {
        const { language } = await import("/render.js");
        language(chinese ? "zh-CN" : "en");
        document.documentElement.dataset.theme = chinese ? "dark" : "light";
        const { activity } = await import("/panels.js");
        const run = {
          id: "sample",
          attempt: "attempt",
          parent: "parent",
          subject: "project",
          executor: "worker",
          status: "failed",
          text: "Check the remaining files",
          category: "checks",
          complexity: "routine",
          recoveryOf: "12345678-rest",
          executorTarget: { modelId: "sample-model", effort: "high" },
          interruption: {
            cause: "output_limit",
            recovery: { action: "take_over", change: "unchanged" },
          },
          activity: {
            timing: {
              modelMs: 3100,
              toolMs: 200,
              tokens: { context: 145, output: 90, reasoning: 70 },
              lastUsage: { output: 40, reasoning: 40 },
            },
          },
        };
        const ctx = {
          state: { subjects: [] },
          title: () => "Test project",
          current: () => ({ runs: [run] }),
          api: async () => ({ run: run.id, attempt: "attempt", tail: [] }),
        };
        const card = activity(run, ctx);
        card.querySelector("button.activity").click();
        return card.textContent;
      }, chinese);
      assert.match(compact, chinese ? /架构师接手/ : /Architect takeover/);
      assert.match(compact, /high/);
      assert(!compact.includes("12345678-rest"));
      const d = page.locator("dialog[open]").last();
      const last = d.locator(".row").filter({
        hasText: chinese ? "末次响应推理" : "Last response reasoning",
      });
      assert.equal(
        await last.locator("small").innerText(),
        chinese ? "40 令牌" : "40 tokens",
      );
      assert(await d.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      if (process.env.AEOLUS_SCREENSHOTS)
        await page.screenshot({
          path:
            process.env.AEOLUS_SCREENSHOTS +
            "/" +
            width +
            (chinese ? "recovery-dark" : "recovery") +
            ".png",
        });
      await page.keyboard.press("Escape");
      await d.waitFor({ state: "detached" });
    };
    await recoveryCard(false);
    await recoveryCard(true);
    await page.reload();
    await page.fill(
      "#token",
      readFileSync(f.dir + "/state/web.token", "utf8").trim(),
    );
    await click("Connect");
    await page.waitForSelector("#workspace:not([hidden])");
    if (width <= 800) await click("Projects");
    await page
      .locator("#navigator")
      .getByRole("button", { name: "New project" })
      .click();
    await page.getByLabel("Directory").fill(f.cwd);
    await page.getByLabel("Title (optional)").fill("Reader " + width);
    await page.getByLabel("First message").fill("select");
    await click("Create and send");
    await page.waitForSelector(".message .primary");
    // Keep a draft bound to the question another client may resolve.
    await page.fill(".composer textarea", "answer draft");
    await click("Answer");
    await page.getByText("Library", { exact: true }).last().click();
    await page.getByText("Terminal", { exact: true }).last().click();
    await page.locator("dialog .primary").click();
    await page.waitForSelector("dialog", { state: "detached" });
    await f.until((s) => s.runs.at(-1)?.status === "completed");
    await page.waitForSelector(".message .primary", { state: "detached" });
    await page.locator(".composer .primary").click();
    await page
      .getByText("Pending question changed. Clear the draft and try again.", {
        exact: true,
      })
      .waitFor();
    assert.equal(await page.inputValue(".composer textarea"), "answer draft");
    await page.fill(".composer textarea", "");

    await page.fill(
      ".composer textarea",
      '**Review**\n\n<img src="x" onerror="throw 1">\n\n|A|B|\n|---|---|\n|1|2|',
    );
    await page.locator(".composer .primary").click();
    await page.waitForSelector(".message table").catch(async (e) => {
      console.log((await page.locator("body").innerText()).slice(-900));
      throw e;
    });
    assert.equal(await page.locator("img").count(), 0);
    await check("chat");
    await page.fill(".composer textarea", "local draft");
    await f.restart();
    await page.waitForFunction(() => !document.querySelector("header .error"));
    assert.equal(await page.inputValue(".composer textarea"), "local draft");
    const other = await f.api("projects/create", {
      cwd: f.cwd,
      title: "Peer " + width,
      text: "check",
    });
    await page.waitForFunction(
      (name) =>
        document.querySelector("aside .projects").textContent.includes(name),
      "Peer " + width,
    );
    assert.equal(await page.inputValue(".composer textarea"), "local draft");
    await f.until((s) =>
      s.runs.some(
        (r) => r.subject === other.subjectId && r.status === "completed",
      ),
    );
    const snapshot = await f.api();
    const project = snapshot.subjects.find(
      (s) => s.title === "Reader " + width,
    );
    assert(project);
    // The same project rows appear in the console. A folded reply keeps
    // its original notice. Only reading the expanded reply consumes it.
    const entry = (e) => page.locator('[data-entry="' + e.id + '"]');
    const peer = snapshot.entries.filter((e) => e.subject === other.subjectId);
    const reply = peer.at(-1);
    assert(snapshot.inbox.some((i) => i.id === reply.id));
    await click("Console");
    await entry(reply).locator(".excerpt").waitFor();
    assert.equal(await entry(reply).getByText("Mark read").count(), 0);
    const toggle = entry(peer[0]).locator(".fold");
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    await check("timeline");
    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    await entry(reply).scrollIntoViewIfNeeded();
    await f.until((s) => !s.inbox.some((i) => i.id === reply.id));
    await entry(reply).locator(".turn-source").click();
    await page.waitForSelector('.highlight[data-entry="' + reply.id + '"]');
    await click("Console");
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    await toggle.click();
    const first = snapshot.entries.find((e) => e.subject === project.id);
    await entry(first).locator(".turn-source").click();
    assert.equal(await page.inputValue(".composer textarea"), "local draft");
    // Feed the browser through the real worker and snapshot stream so
    // live updates can't be replaced by an unrelated synthetic dialog.
    const gate = "fixture-native-" + width;
    const native = await f.api("subjects/" + project.id + "/send", {
      text: gate,
    });
    const list = page.locator('[data-native-run="' + native.runId + '"]');
    await list.getByText("Subagents 4").waitFor();
    await list.getByText("11,085 tokens").waitFor();
    const newer = await f.api("subjects/" + other.subjectId + "/send", {
      text: "later request",
    });
    const live = await f.until((s) =>
      s.runs.some((r) => r.id === newer.runId && r.status === "completed"),
    );
    const source = live.entries.find(
      (e) => e.run === native.runId && e.role === "You",
    );
    const later = live.entries.find(
      (e) => e.run === newer.runId && e.role === "You",
    );
    await click("Console");
    const progress = page.locator('[data-progress="' + native.runId + '"]');
    await progress.getByRole("button", { name: /Running/ }).waitFor();
    await progress.getByText("Subagents 4 · Running 2").waitFor();
    assert.equal(await progress.count(), 1);
    await entry(later).waitFor();
    assert.equal(
      await progress.evaluate((node) => node.nextElementSibling.dataset.entry),
      later.id,
    );
    assert.equal(await page.locator(".thread > article.job").count(), 0);
    await entry(later).locator(".turn-source").click();
    await page
      .locator(".composer")
      .getByText(/Other active sessions 1/)
      .waitFor();
    await click("Console");
    await entry(source).locator(".fold").click();
    await progress.getByText("Subagents 4").waitFor();
    assert(
      await entry(source).evaluate((e) => {
        const box = e.closest("main").getBoundingClientRect();
        const y = e.getBoundingClientRect().top;
        return y >= box.top - 1 && y <= box.top + box.height / 3 + 1;
      }),
    );
    await check("timeline-expanded");
    await entry(source).locator(".turn-source").click();
    await list.getByText("Subagents 4").waitFor();
    assert.doesNotMatch(
      await list.innerText(),
      /untrusted|private|hidden|Delegating|Workers/,
    );
    await list.locator("..").locator("button.activity").click();
    const dialog = page.locator("dialog[open]").last();
    const rows = dialog.locator(".native-child");
    await rows.nth(3).waitFor();
    assert.equal(await rows.count(), 4);
    assert.match(await rows.nth(0).innerText(), /Reading.*11,085 tokens/s);
    assert.match(await rows.nth(1).innerText(), /Completed.*0 tokens/s);
    assert.match(await rows.nth(2).innerText(), /Failed.*— tokens/s);
    assert.match(
      await rows.nth(3).innerText(),
      /Comparing expected results.*— tokens/s,
    );
    await dialog.getByText("Completed 0 · Failed 0").waitFor();
    await dialog
      .locator(".attempt-history")
      .getByText(/Checking the work order/)
      .waitFor();
    assert.equal(
      await dialog.getByText("Subagent call", { exact: true }).count(),
      4,
    );
    assert.ok(
      await rows.evaluateAll((nodes) =>
        nodes.every(
          (n) => n.scrollWidth <= n.clientWidth && n.offsetHeight <= 32,
        ),
      ),
    );
    assert.ok(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    );
    await check("native");
    await page.emulateMedia({ colorScheme: "dark" });
    await check("native-dark");
    await page.emulateMedia({ colorScheme: "light" });
    writeFileSync(f.dir + "/" + gate, "");
    await dialog.getByText("21,007 tokens").waitFor();
    await rows.nth(3).getByText("Stopped · Check output order").waitFor();
    await dialog
      .locator(".attempt-history")
      .getByText("Subagent #4 · Stopped")
      .waitFor();
    await dialog
      .locator(".attempt-status")
      .filter({ hasText: "Completed" })
      .waitFor();
    await dialog.getByText("Completed 4 · Failed 0").waitFor();
    const done = await f.until((s) =>
      s.runs.some((r) => r.id === native.runId && r.status === "completed"),
    );
    const parent = done.runs.find((r) => r.id === native.runId);
    assert.equal(parent.activity.subagents.items.length, 4);
    assert(!done.runs.some((r) => r.parent === native.runId));
    assert.equal(
      await page.evaluate(async (id) => {
        const { refreshSubagents } = await import("/panels.js");
        refreshSubagents({
          runs: [{ id, attempt: "replacement", status: "running" }],
        });
        return document.querySelectorAll("dialog[open] .native-child").length;
      }, native.runId),
      0,
    );
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal(await page.inputValue(".composer textarea"), "local draft");
    // Exercise the dialog through the live snapshot stream. Child updates
    // can arrive in a different snapshot from the retry timestamp.
    const nativeQuota = async (chinese) => {
      const gate = "native-wait-" + width + (chinese ? "-zh" : "-en");
      const { runId } = await f.api("subjects/" + project.id + "/send", {
        text: gate,
      });
      const card = page.locator("article.job").filter({
        has: page.locator('[data-native-run="' + runId + '"]'),
      });
      await card.locator(".native-retry").waitFor();
      const waiting = await f.until((s) =>
        s.runs.some((r) => r.id === runId && r.nativeQuotaRetryAt > Date.now()),
      );
      const run = waiting.runs.find((r) => r.id === runId);
      assert(
        await page.evaluate(
          async ({ attempt, nativeQuotaRetryAt }) => {
            const { status } = await import("/panels.js");
            const run = { status: "running", attempt, nativeQuotaRetryAt };
            return [
              { nativeQuotaRetryAt: 1 },
              { nativeQuotaRetryAt: "private" },
              { cancel: true },
              { parent: "other" },
              { ended: Date.now() },
              { attempt: null },
              { status: "completed" },
            ].every((fields) => status({ ...run, ...fields }) !== status(run));
          },
          { attempt: run.attempt, nativeQuotaRetryAt: run.nativeQuotaRetryAt },
        ),
      );
      const text = await card.innerText();
      assert.match(text, chinese ? /客户端等待额度/ : /Client quota wait/);
      assert.doesNotMatch(text, /Waiting for model|等待模型/);
      await card.locator("button.activity").click();
      const retry = dialog.locator(".native-retry");
      assert.match(
        await retry.innerText(),
        chinese ? /客户端重试时间/ : /Client retry at/,
      );
      const first = dialog.locator(".native-child").first();
      await first.getByText(chinese ? "200 令牌" : "200 tokens").waitFor();
      assert.match(
        await first.getAttribute("aria-label"),
        chinese ? /已续接/ : /Resumed/,
      );
      assert.match(await first.innerText(), /↻.*200/s);
      assert(
        await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      await check(chinese ? "quota-retry-dark" : "quota-retry");
      writeFileSync(f.dir + "/" + gate, "");
      await dialog
        .locator(".attempt-status")
        .filter({ hasText: chinese ? "已完成" : "Completed" })
        .waitFor();
      assert.equal(await retry.count(), 0);
      assert.equal(await card.locator(".native-retry").count(), 0);
      assert.match(await first.innerText(), chinese ? /已完成/ : /Completed/);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
    };
    await nativeQuota(false);
    const assignment = await f.api("subjects/" + project.id + "/send", {
      text:
        "fixture-graph " +
        JSON.stringify({
          jobs: [
            {
              name: "writer",
              category: "code",
              task: "Prepare synthetic interface",
              resources: ["test-rig"],
            },
            {
              name: "consumer",
              category: "code",
              task: "Check synthetic interface",
              after: ["writer"],
            },
            {
              name: "probe",
              category: "code",
              task: "Run synthetic verification",
              verificationOnly: true,
              resources: ["TEST-RIG"],
            },
          ],
        }),
    });
    const current = await f.until((s) =>
      s.runs.some(
        (j) => j.parent === assignment.runId && j.status === "running",
      ),
    );
    const [writer, consumer, probeJob] = current.runs.filter(
      (j) => j.parent === assignment.runId,
    );
    const workers = page.locator('[data-workers="' + assignment.runId + '"]');
    const waiting = page.locator('[data-job="' + probeJob.id + '"]');
    const checkClaims = async () => {
      await workers.getByText("Workers 1/3").waitFor();
      await workers.getByText("Peak 1").waitFor();
      await workers.getByText("Queued 2").waitFor();
      await waiting
        .getByText(/Verification only.*Waiting for shared resource/)
        .waitFor();
      await waiting
        .getByText("test-rig · writer · " + writer.id.slice(0, 8))
        .waitFor();
    };
    await checkClaims();
    await workers.scrollIntoViewIfNeeded();
    await check("workers");
    await page.emulateMedia({ colorScheme: "dark" });
    await check("workers-dark");
    await page.emulateMedia({ colorScheme: "light" });
    await workers.locator("..").locator(".activity").click();
    await page.locator("dialog").getByText("3/3/1").waitFor();
    await page.keyboard.press("Escape");
    const card = page.locator('[data-job="' + consumer.id + '"]');
    await card
      .getByText("Waiting for prerequisites", { exact: false })
      .waitFor();
    await card.getByRole("button", { name: "Amend job" }).click();
    await page
      .locator("dialog textarea")
      .fill("Cover <script> strictly as text");
    await page
      .locator("dialog")
      .getByRole("button", { name: "Send", exact: true })
      .click();
    await page.waitForSelector("dialog", { state: "detached" });
    await f.until(
      (s) => s.runs.find((j) => j.id === consumer.id)?.member?.revision === 1,
    );
    await card.locator(".activity").click();
    await page
      .locator("dialog .question")
      .filter({ hasText: "Cover <script>" })
      .first()
      .waitFor();
    await page.keyboard.press("Escape");
    await check("batch");
    const second = f.dir + "/peer-" + width;
    mkdirSync(second);
    const solo = await f.follow("develop", "claude", second);
    const held = await f.until((s) =>
      s.runs.some((r) => r.parent === solo.runId && r.slotWait === "account"),
    );
    assert(!held.runs.find((r) => r.parent === solo.runId).attempt);
    // The same directory can have several sessions, including one
    // currently visible only as a notification in the navigation list.
    const choose = async (path, label, chinese = false) => {
      const selector =
        '.projects button[title="' +
        path +
        '"]' +
        (label ? '[aria-label$="' + label + '"]' : "");
      await page
        .locator("#navigator")
        .locator(selector)
        .first()
        .waitFor({ state: "attached" });
      if (width <= 800) await click(chinese ? "项目" : "Projects");
      await page.locator("#navigator").locator(selector).first().click();
    };
    await choose(second);
    await page
      .getByText(/Waiting for account slot/)
      .first()
      .waitFor();
    assert.equal(
      await page
        .locator(".nav-group h2")
        .filter({ hasText: "Running" })
        .locator(".numbers")
        .textContent(),
      "1",
    );
    await page
      .getByText(/Serial ×1.*One outcome/)
      .first()
      .waitFor();
    await check("waiting");

    const cancelling = page.waitForRequest(
      (req) =>
        req.method() === "POST" &&
        req.url().endsWith("/runs/" + solo.runId + "/cancel"),
    );
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "Cancel run" }).first().click();
    const stop = (await cancelling).postDataJSON();
    const displayed = held.runs.find((r) => r.id === solo.runId);
    assert.equal(stop.expectedStatus, displayed.status);
    assert.equal(stop.expectedAttempt, displayed.attempt);
    await f.until(
      (s) => s.runs.find((r) => r.id === solo.runId)?.status === "cancelled",
    );
    await page
      .getByText(/Waiting for account slot/)
      .first()
      .waitFor({ state: "detached" });
    await choose(f.cwd, project.title);
    await f.restart();
    await page.waitForFunction(() => !document.querySelector("header .error"));
    await card.getByText(/Cover <script>/).waitFor();
    await checkClaims();
    page.once("dialog", (d) => d.accept());
    await card.getByRole("button", { name: "Cancel job" }).click();
    const cancelled = await f.until(
      (s) => s.runs.find((j) => j.id === consumer.id)?.status === "cancelled",
    );
    assert.equal(
      cancelled.runs.find((j) => j.id === writer.id).status,
      "running",
    );
    assert.equal(await page.inputValue(".composer textarea"), "local draft");
    await f.api("runs/" + assignment.runId + "/cancel", {});
    await f.until(
      (s) =>
        s.runs.find((r) => r.id === assignment.runId)?.status === "cancelled",
    );
    await click("Inbox");
    await check("inbox");
    await click("Usage");
    await page.waitForSelector(".quota");
    await check("usage");
    await click("Settings");
    const panel = (name) =>
      page.getByRole("tab", { name, exact: true }).click();
    await check("settings");
    await panel("Environment");
    await page.getByText("Local requirements met", { exact: true }).click();
    await page
      .locator(".readiness")
      .getByText("Fast model", { exact: true })
      .waitFor();
    await page
      .locator(".readiness")
      .getByText("Architect · claude", { exact: true })
      .waitFor();
    assert(!(await page.textContent(".readiness")).includes(f.dir));
    await check("environment");
    await page.locator(".readiness summary").click();
    await page.keyboard.press("Escape");
    await panel("About");
    await page.waitForSelector("article a");
    assert(
      await page.evaluate(async () => {
        const { settings, newProject } = await import("/panels.js");
        const state = {
          features: { environment: ["checks", "requiresConsole"] },
          mainstage: false,
        };
        const nodes = settings({
          state,
          preferences: {},
          api: async () => ({
            ready: false,
            checks: [
              {
                id: "fast",
                level: "required",
                issue: "unconfigured",
                action: "aeolus setup console",
              },
            ],
          }),
        });
        await Promise.resolve();
        const details = nodes
          .find((node) => node.matches(".readiness"))
          .querySelector("details");
        const dialog = newProject({ state });
        const ok =
          details.open &&
          details.textContent.includes("aeolus setup console") &&
          dialog.textContent.includes("aeolus setup console") &&
          !dialog.querySelector("textarea");
        dialog.close();
        return ok;
      }),
    );
    await click("Open source license");
    assert.equal(
      await page.textContent(".license"),
      readFileSync("LICENSE", "utf8"),
    );
    await click("Close");
    await panel("General");
    await page.locator(".sample.dark").click();
    await page.getByRole("button", { name: "简体中文" }).click();
    await page.waitForSelector("html[lang=zh-CN][data-theme=dark]");
    await check("dark");
    await panel("运行环境");
    await page.getByText("本机条件已满足", { exact: true }).waitFor();
    const translated = await page.evaluate(async (activityData) => {
      const { activity } = await import("/panels.js");
      const run = {
        id: "sample",
        subject: "project",
        status: "completed",
        activity: activityData,
      };
      const ctx = { state: { subjects: [] } };
      return [
        activity(run, ctx).textContent,
        activity({ ...run, parent: "other" }, ctx).querySelectorAll(
          ".native-child",
        ).length,
      ];
    }, parent.activity);
    assert.match(translated[0], /子代理 4.*已完成.*21,007 令牌/s);
    assert.equal(translated[1], 0);
    await choose(f.cwd, project.title, true);
    await nativeQuota(true);
    await page.reload();
    await page.waitForSelector("html[lang=zh-CN][data-theme=dark]");
    await page.locator('.thread .fold[aria-label="展开此轮"]').last().waitFor();
    await check("timeline-dark");
    await click("设置");
    await click("退出登录");
    await page.waitForSelector("#login:not([hidden])");
    await page.close();
    console.log(width, "passed");
  }
  assert.deepEqual(errors, []);
}

const listen = await address();
const f = await setup({
  web: { enabled: true, listen },
  executors: {
    worker: {
      command: process.execPath,
      args: [
        "-e",
        "process.stdin.resume(); setTimeout(()=>console.log('done'), 40000)",
      ],
    },
  },
  architect: { adapter: "claude", enabled: ["claude"] },
});
writeFileSync(
  f.dir + "/config/delegation.yaml",
  "assignments:\n  code: {scope: Execute fixture, executor: worker}\nconcurrency: {account: 1}\n",
);
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
  const token = readFileSync(f.dir + "/state/web.token", "utf8").trim();
  const scenarios = {
    access: () => accessScenarios(browser, listen, token),
    remembered: () => rememberedScenarios(browser, listen, token),
    workspace: () => workspaceScenarios(browser, listen, settle),
    reading: () => readingScenarios(browser, listen),
    console: () => consoleProgress(browser),
    conversation: async () =>
      conversationScenarios(browser, await address(), settle),
    activity: () => activityScenarios(browser, listen),
    projects: () => projects(browser, f, listen),
  };
  const wanted = process.argv.slice(2);
  for (const name of wanted) assert(scenarios[name], "no scenario " + name);
  for (const name of wanted.length ? wanted : Object.keys(scenarios)) {
    const began = Date.now();
    await scenarios[name]();
    console.log(name, "passed in", Date.now() - began, "ms");
  }
} finally {
  await browser?.close();
  await f.close();
}
