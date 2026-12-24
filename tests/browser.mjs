// Offline browser exercise with an installed Chromium executable and the
// client that `pnpm build:web` left in web/. Usage from the checkout root:
//   CHROME_BIN=/usr/bin/chromium node tests/browser.mjs [SCENARIO...]
import { chromium } from "playwright-core";
import { setup } from "./fixture.ts";
import { router } from "./router-fixture.ts";
import { connect } from "./browser-client.mjs";
import { workspaceScenarios } from "./browser-workspace.mjs";
import { conversationScenarios } from "./browser-conversation.mjs";
import { accessScenarios, rememberedScenarios } from "./browser-access.mjs";
import { activityScenarios } from "./browser-progress.mjs";
import { readingScenarios } from "./browser-reading.mjs";
import { projects } from "./browser-projects.mjs";
import { threadScenarios } from "./browser-thread.mjs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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
  const fast = await router(async (text, think) => {
    think("Compare both reports first. ");
    await gate.promise;
  });
  let service;
  const clients = [];
  try {
    service = await setup({
      models: fast.models,
      web: { enabled: true, listen },
      // The console asks for usage. Only the fixture's client may answer.
      architect: { adapter: "claude", enabled: ["claude"] },
    });
    const token = readFileSync(service.dir + "/state/web.token", "utf8").trim();
    for (const width of [1360, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 852 } });
      page.setDefaultTimeout(6000);
      if (width === 390)
        await page.addInitScript(() => {
          localStorage.setItem("aeolus.language", "zh-CN");
          localStorage.setItem("aeolus.theme", "dark");
        });
      await connect(page, listen, token);
      const entries = page.getByTestId("entries");
      clients.push({
        page,
        entries,
        step: width === 390 ? "思考中" : "Thinking",
        block: entries.locator('[data-testid^="work-"]'),
      });
    }
    // No send action in either tab can force a local refresh.
    await service.api("mainstage/send", { text: "Local reply shared" });
    for (const { block, step } of clients) {
      await block.getByText(step, { exact: true }).waitFor();
      await block.getByText("Compare both reports first.").waitFor();
    }
    assert.equal((await service.api()).runs.length, 0);
    gate.resolve();
    for (const { page, entries, block } of clients) {
      await entries
        .getByText("Console response shared", { exact: true })
        .waitFor();
      await block.waitFor({ state: "detached" });
      // The thinking was never part of the answer, nor is it kept.
      assert.equal(await entries.getByText("Compare both").count(), 0);
      await page.close();
    }
  } finally {
    gate.resolve();
    fast.close();
    await service?.close();
  }
}

assert(existsSync("web/index.html"), "run pnpm build:web first");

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
    thread: () => threadScenarios(browser, listen, settle),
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
} catch (error) {
  const open = browser?.contexts().flatMap((context) => context.pages()) ?? [];
  if (process.env.AEOLUS_SCREENSHOTS)
    for (const [i, page] of open.entries())
      await page
        .screenshot({
          path: process.env.AEOLUS_SCREENSHOTS + "/failure" + i + ".png",
        })
        .catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await f.close();
}
