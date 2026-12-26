// Operate the activity, run details, history and usage of the exported app
// against a fixture daemon. No provider is involved: the daemon finds only
// the fixture's client on its PATH, and usage is answered here.
// Usage from the checkout root, with the daemon's dependencies installed:
//   (cd app && node_modules/.bin/expo export --platform web --output-dir DIR)
//   CHROME_BIN=/usr/bin/chromium node app/tests/activity.mjs DIR SCREENSHOTS
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { chromium } from "playwright-core";
import { encodeSaved } from "../../client/saved.js";
import { enter, leave } from "../../tests/browser-client.mjs";
import { freeAddress } from "../../tests/client-fixture.ts";
import { setup } from "../../tests/fixture.ts";
import { serveExport } from "./serve.mjs";

const [dir, screenshots] = process.argv.slice(2);
assert(dir && screenshots, "usage: activity.mjs EXPORT SCREENSHOTS");
const chinese = JSON.parse(readFileSync("ui/zh-CN.json", "utf8"));

const bin = mkdtempSync("/tmp/aeolus-bin-");
symlinkSync(process.execPath, bin + "/node");
const listen = await freeAddress();
const f = await setup(
  {
    web: { enabled: true, listen },
    executors: {
      worker: {
        command: process.execPath,
        args: ["-e", "process.stdin.resume(); setTimeout(() => {}, 120000)"],
      },
    },
    architect: { adapter: "claude", enabled: ["claude"] },
  },
  { PATH: bin + ":/usr/bin:/bin" },
);
writeFileSync(
  f.dir + "/config/delegation.yaml",
  "assignments:\n  code: {scope: Execute fixture, executor: worker}\nconcurrency: {account: 1}\n",
);
const token = readFileSync(f.dir + "/state/web.token", "utf8").trim();
const served = await serveExport(dir, listen);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? "/usr/bin/chromium",
});
const problems = [];

/**
 * A signed-in app in a page of its own. `usage` answers each request for
 * usage, and with `clock` the scenario can move the time.
 */
async function open(name, options = {}) {
  const { width = 390, dark = false, motion = false, change } = options;
  const { usage = () => ({ json: quota(Date.now()) }), clock } = options;
  const page = await browser.newPage({
    viewport: { width, height: 844 },
    colorScheme: dark ? "dark" : "light",
    deviceScaleFactor: width < 800 ? 2 : 1,
    hasTouch: width < 800,
    reducedMotion: motion ? "no-preference" : "reduce",
  });
  page.setDefaultTimeout(8000);
  if (clock) await page.clock.install();
  // Requests that this scenario breaks. Chromium reports each of them.
  const broken = new Set();
  page.on("console", (message) => {
    const { url } = message.location();
    if (["error", "warning"].includes(message.type()) && !broken.has(url))
      problems.push(`${name}: ${message.text()} ${url}`);
  });
  page.on("pageerror", (error) => problems.push(`${name}: ${error}`));
  const [host, port] = served.listen.split(":");
  await page.addInitScript(
    ([token, saved, language]) => {
      sessionStorage.setItem("aeolus.token", token);
      // An export with the address form signs in with what that form saves.
      sessionStorage.setItem("aeolus.connections", saved);
      localStorage.setItem("aeolus.language", language);
    },
    [
      token,
      encodeSaved({ host, port: Number(port), token }),
      dark ? "zh-CN" : "en",
    ],
  );
  const t = (key) => (dark ? chinese[key] : key);
  // The conversation behind a sheet can show the same run and text.
  const front = (found) =>
    found.and(page.locator(':not([aria-hidden="true"] *, [inert] *)'));
  const app = {
    page,
    t,
    item: (id) => front(page.getByTestId(id)),
    text: (value, exact = true) => front(page.getByText(value, { exact })),
    button: (label) =>
      front(page.getByRole("button", { name: label, exact: true })),
    /** In a sheet with another one above it. */
    below: (id) => page.getByTestId(id).last(),
    labelled: (label) => front(page.getByLabel(label)),
    /** The state at the top of the details. */
    state: (label) =>
      front(page.getByTestId("attempt").filter({ hasText: label })).waitFor(),
    broken: (path) => broken.add(`http://${served.listen}/v1/${path}`),
    capture: async (part) => {
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        width,
        part + " is wider than the screen",
      );
      await page.screenshot({ path: `${screenshots}/${name}-${part}.png` });
    },
    async closeSheet() {
      const sheets = await page.getByTestId("close").count();
      await page.getByTestId("close").last().click();
      await page.waitForFunction(
        (n) => document.querySelectorAll("[data-testid=close]").length < n,
        sheets,
      );
    },
    async history() {
      await page.getByTestId("more").click();
      const entry = app.text(t("Activity history"));
      await entry.filter({ visible: true }).click();
      await app.item("close").waitFor();
    },
  };
  const writes = [];
  page.on("request", (request) => {
    if (request.method() === "POST")
      writes.push({
        path: new URL(request.url()).pathname.slice("/v1/".length),
        body: request.postDataJSON(),
      });
  });
  Object.assign(app, { writes, snapshots: 0, unreachable: false });
  // The console asks for usage by itself. No request reaches the daemon.
  await page.route("**/v1/quota*", async (route) => {
    const path = route.request().url().split("/v1/")[1];
    await route.fulfill(await usage(page, path));
  });
  // The daemon's stream and snapshots pass through here.
  let stream, sequence;
  let streaming = false;
  await page.routeWebSocket("**/events", (ws) => {
    if (app.unreachable) return ws.close();
    stream = ws;
    streaming = false;
    const daemon = ws.connectToServer();
    // The app says who it is as soon as the stream is open.
    ws.onMessage((message) => {
      streaming = true;
      daemon.send(message);
    });
  });
  await page.route("**/v1/snapshot*", async (route) => {
    // Without an answer, as from a host that is gone.
    if (app.unreachable) return;
    app.snapshots++;
    if (!change) return route.continue();
    const url = new URL(route.request().url());
    url.search = "";
    const data = await (
      await route.fetch({ url: url.href, maxRetries: 2 })
    ).json();
    change(data.state);
    sequence = data.state.throughSeq;
    await route.fulfill({ json: data });
  });
  // Another sequence than the last one, so the app reads a snapshot.
  app.publish = () => stream.send("-1");
  // A hidden tab keeps its stream.
  app.visible = (visible) =>
    page.evaluate(
      (state) => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => state,
        });
        document.dispatchEvent(new Event("visibilitychange"));
      },
      visible ? "visible" : "hidden",
    );
  /**
   * Move a `clock` on. It runs a timer once at most in one step. The daemon's
   * stream is not on this clock and would seem dead after half a minute, so
   * the last sequence says again that the daemon is there. The clock stands
   * still between the steps: a tick of its own that ends after a step would
   * set it back to where it was before.
   */
  app.pass = async (seconds) => {
    const { unreachable } = app;
    if (!unreachable) await eventually(() => streaming, "an open stream");
    const time = () => page.evaluate(() => Date.now());
    const start = await time();
    const end = start + seconds * 1000;
    await page.clock.pauseAt(start + Math.min(5, seconds) * 1000);
    for (let left; (left = end - (await time())) > 0;) {
      await page.clock.fastForward(Math.min(10_000, left));
      if (!unreachable) stream.send(String(sequence));
    }
    await page.clock.resume();
  };
  app.disconnect = () => stream.close();
  app.close = async () => {
    // A snapshot can still be on its way through the route above.
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.close();
  };
  const reads = new Set();
  page.on("request", (request) => {
    if (request.url().includes("/v1/snapshot")) reads.add(request);
  });
  for (const end of ["requestfinished", "requestfailed"])
    page.on(end, (request) => reads.delete(request));
  /** Any later answer would connect the app again. */
  app.sever = async () => {
    await eventually(() => !reads.size, "the last snapshot");
    app.unreachable = true;
    stream.close();
  };
  await page.goto("http://" + served.listen);
  await app.item("status").getByText(t("Connected")).waitFor();
  return app;
}

// Runs that no fixture client produces. They join the daemon's snapshot on
// its way to the app, and `publish` announces a change of them.
function example(now) {
  const architect = {
    subject: "atlas",
    architect: "claude",
    attempt: "one",
    status: "running",
    started: now - 222000,
    text: "Check duplicate submissions and retries.",
  };
  const job = {
    ...architect,
    subject: "queue",
    architect: undefined,
    parent: "batch",
    executor: "Neon",
    category: "code",
    started: now - 61000,
  };
  return [
    {
      ...architect,
      id: "done",
      status: "completed",
      ended: now - 100000,
      result: "All **18** tests pass.\n\n- Retries reuse one key",
      activity: {
        completed: 7,
        failed: 1,
        timing: { modelMs: 61000, toolMs: 9000 },
      },
    },
    {
      ...architect,
      id: "stuck",
      subject: "board",
      status: "uncertain",
      issue: "lost",
      result: "The daemon stopped while this run was active.",
    },
    {
      ...architect,
      id: "batch",
      subject: "queue",
      architect: "codex",
      status: "delegated",
      group: { jobs: ["writer", "failed"] },
      parallel: {
        limits: { global: 3, project: 3, account: 1 },
        running: 1,
        peak: 2,
        queued: 1,
        consecutiveSerial: 1,
        serialReason: "single_outcome",
      },
    },
    {
      ...job,
      id: "writer",
      text: "Implement the retry backoff with jitter, keep the public API and cover every boundary of the schedule with a test.",
      member: { name: "Retry backoff", revision: 0, resources: ["test-rig"] },
      executorTarget: { modelId: "sample-model", effort: "high" },
      complexity: "standard",
      isolation: {
        state: "ready",
        branch: "aeolus/job-1",
        base: "0123456789ab",
      },
      canDirectJob: true,
      externalWait: {
        attempt: "one",
        reason: "Waiting for the board to boot",
        deadline: now + 600000,
      },
    },
    {
      ...job,
      id: "failed",
      status: "failed",
      ended: now - 1000,
      text: "Check the remaining files",
      recoveryOf: "12345678-rest",
      member: {
        name: "Recovery",
        review: "accepted",
        evidence: "Read the diff and ran the suite.",
      },
      interruption: {
        cause: "output_limit",
        unknownEffects: true,
        recovery: { action: "take_over", change: "unchanged" },
      },
    },
    {
      ...architect,
      id: "live",
      interimReply: {
        attempt: "one",
        text: "I found a race in `submitOrder()`.\n\n1. Disable the button\n2. Reuse the order key",
      },
      supervision: { attempt: "one", quietThreshold: now + 4000 },
      activity: {
        completed: 3,
        failed: 0,
        latest: {
          seq: 1,
          kind: "progress",
          text: "**“重复提交”**和重试已验证。 **Next**: web/app.js and __init__.py",
          at: now,
        },
        current: { tool: "Bash", label: "Running node --test" },
        lastActivityAt: now - 5000,
        lastProgressAt: now - 5000,
        timing: { modelMs: 61000, toolMs: 9000 },
        subagents: {
          items: [
            {
              slot: 1,
              title: "Double-click tests",
              status: "running",
              step: "command",
              action: "cargo test",
              role: "worker",
              tools: 4,
              tokens: 12400,
              // It holds for two minutes.
              summary: {
                text: "Checking concurrent submissions",
                at: now - 116000,
              },
            },
            {
              slot: 2,
              title: "Network retries",
              status: "failed",
              role: "explore",
              tokens: 8100,
            },
            {
              slot: 3,
              title: "Check earlier changes",
              status: "unknown",
              previousSession: true,
            },
          ],
        },
      },
    },
  ];
}

const step = (message) => console.log("ok", message);
/** Poll something other than the page, for example a list of requests. */
async function eventually(check, label) {
  for (let i = 0; i < 160; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail("Never happened: " + label);
}

/** Follow a run of the fixture's client from the panel to its end. */
async function followed(project) {
  const app = await open("run");
  const { runId } = await f.api("subjects/" + project.id + "/send", {
    text: "fixture-native-1",
  });
  await app.item("activity").click();
  const work = app.item("work-" + runId);
  await work.getByText("Subagents 4").waitFor();
  assert.equal(await work.getByTestId(/^step-/).count(), 4);
  await app.capture("panel");
  await work.getByRole("button").first().click();
  await app.item("panel-right").waitFor({ state: "hidden" });
  // The panel leads to the conversation, and its card there to the details.
  await app.item("open-" + runId).click();
  await app.state("Claude · Running");
  await app
    .labelled(/^#1 · Reading · Explore · Tools 3 · 11,085 tokens$/)
    .waitFor();
  await app.labelled(/^#3 · Failed .*— tokens$/).waitFor();
  await app
    .labelled(/Subagent call · Started$/)
    .nth(3)
    .waitFor();
  await app.text("Completed 0 · Failed 0").waitFor();
  await app.capture("attempt");
  writeFileSync(f.dir + "/fixture-native-1", "");
  await app.state("Claude · Completed");
  await app.labelled(/^#1 · Completed .* · 21,007 tokens$/).waitFor();
  await app.labelled(/ · Subagent #4 · Stopped$/).waitFor();
  await app.text("Completed 4 · Failed 0").waitFor();
  assert.equal(await app.labelled(/Subagent call · Started$/).count(), 0);
  await app.text("Verified").waitFor();
  await app.closeSheet();
  await app.closeSheet();
  await app.item("activity").click();
  await app.item("panel-right").getByText("No active work").waitFor();
  await app.capture("no-work");
  await app.item("activity-history").click();
  await app
    .item("run-" + runId)
    .getByRole("button", { name: "Claude · Completed" })
    .waitFor();
  // Its reply can be read where it floats. Nothing else was sent.
  assert.deepEqual(
    app.writes.filter(({ path }) => !/^inbox\/.+\/read$/.test(path)),
    [],
  );
  await app.close();
  step("the panel and the details follow one attempt to its result");
}

/** Change and cancel the jobs of a real batch, also when an answer is lost. */
async function batch(project) {
  const app = await open("batch");
  const { runId } = await f.api("subjects/" + project.id + "/send", {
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
  const started = await f.until((s) =>
    s.runs.some((r) => r.parent === runId && r.status === "running"),
  );
  const [writer, consumer, probe] = started.runs.filter(
    (r) => r.parent === runId,
  );
  const job = async (id) => (await f.api()).runs.find((r) => r.id === id);
  await app.history();
  // From the turn to its jobs, one sheet above the other.
  const parent = app.item("run-" + runId);
  await parent.getByRole("button").click();
  await app.text("Workers 1/3 · Peak 1 · Queued 2").waitFor();
  const line = (id) => app.item("job-" + id);
  await line(probe.id)
    .getByText(/Waiting for shared resource$/)
    .waitFor();
  await line(probe.id).click();
  await app.text("test-rig · writer · " + writer.id.slice(0, 8)).waitFor();
  await app.closeSheet();
  await line(consumer.id).click();
  await app.state("Waiting for prerequisites");
  const request = app.item("request");

  // Closing the sheet by accident and a refusal both keep the message.
  const amend = app.item("amend-" + consumer.id);
  const field = app.item("job-text");
  await amend.click();
  const recipient = app.item("job-recipient");
  await recipient.getByText("consumer", { exact: true }).waitFor();
  await recipient.getByText("Queued", { exact: true }).waitFor();
  await app.text("Selected task").waitFor();
  assert(await app.item("job-send").isDisabled());
  await field.fill("Cover <b>every</b> boundary");
  await app.page.keyboard.press("Escape");
  await field.waitFor({ state: "detached" });
  await amend.click();
  assert.equal(await field.inputValue(), "Cover <b>every</b> boundary");
  await f.api(`runs/${consumer.id}/amend`, {
    text: "From another client",
    expectedParent: runId,
    expectedStatus: "queued",
    expectedAttempt: null,
    expectedRevision: 0,
  });
  // Now below the sheet with the message.
  await app
    .below("request")
    .getByText(/From another client/)
    .waitFor();
  app.broken(`runs/${consumer.id}/amend`);
  await app.item("job-send").click();
  await app.text(/changed/i).waitFor();
  assert.equal(await field.inputValue(), "Cover <b>every</b> boundary");
  assert.equal((await job(consumer.id)).member.revision, 1);
  await app.capture("refused");
  await app.closeSheet();
  await amend.click();
  await app.item("job-send").click();
  await field.waitFor({ state: "detached" });
  await request.getByText(/Cover <b>every<\/b> boundary/).waitFor();
  assert.equal((await job(consumer.id)).member.revision, 2);
  await amend.click();
  assert.equal(await field.inputValue(), "");
  await app.closeSheet();
  step("an amendment survives a closed sheet and a refusal, and is sent once");

  const path = `runs/${consumer.id}/cancel`;
  const cancel = app.item("cancel-" + consumer.id);
  const sent = () => app.writes.filter((w) => w.path === path);
  await cancel.click();
  await app.text("Stop job “consumer”?").waitFor();
  assert.equal(await app.item("dismiss").innerText(), "Back");
  await app.item("dismiss").click();
  await app.item("dismiss").waitFor({ state: "detached" });
  assert.equal(sent().length, 0);
  // The request does not reach the daemon and the app cannot know.
  app.broken(path);
  await app.page.route("**/v1/" + path, (route) => route.abort(), { times: 1 });
  await cancel.click();
  await app.item("confirm").click();
  await app.text("Response not confirmed").waitFor();
  assert.equal((await job(consumer.id)).status, "queued");
  await cancel.click();
  await app.item("confirm").last().click();
  await app.state("Cancelled");
  assert.equal(sent().length, 2);
  assert.deepEqual(sent()[0], sent()[1]);
  assert.equal((await job(writer.id)).status, "running");
  assert.equal(await cancel.count(), 0);
  await app.closeSheet();
  // The details offer to stop the turn until there is nothing left to stop.
  await app.state(/^Claude · /);
  const stop = app.item("cancel-" + runId);
  await stop.click();
  await app.text(/^Stop task “.+”\?$/).waitFor();
  const { status, attempt } = await job(runId);
  await app.item("confirm").last().click();
  await app.state("Claude · Cancelled");
  await stop.waitFor({ state: "detached" });
  const { path: stopped, body } = app.writes.at(-1);
  assert.equal(stopped, `runs/${runId}/cancel`);
  assert.deepEqual(
    [body.expectedStatus, body.expectedAttempt],
    [status, attempt],
  );
  await app.closeSheet();
  await parent.getByRole("button", { name: "Claude · Cancelled" }).waitFor();
  await app.close();
  step("a job and its task are stopped after a question, and only once");
}

/** Every part of a card, from runs that the daemon does not have. */
async function synthetic() {
  let runs = [];
  const asked = [];
  const app = await open("cards", { change: (state) => join(state, runs) });
  let answer = () => ({ json: {} });
  await app.page.route("**/v1/runs/*/activity", async (route) => {
    const id = route.request().url().split("/").at(-2);
    asked.push(id);
    await route.fulfill(await answer(id));
  });

  // A caption expires and a line appears without news from the daemon.
  await app.item("activity").click();
  runs = example(Date.now());
  app.publish();
  const step1 = app.item("step-live-1");
  await step1.getByText("Checking concurrent submissions").waitFor();
  const { snapshots } = app;
  const clock = app.item("work-live").getByText(/^3m \d+s$/);
  const before = await clock.innerText();
  await step1.getByText("cargo test").waitFor();
  assert.notEqual(await clock.innerText(), before);
  assert.equal(app.snapshots, snapshots);
  await app.item("step-writer").click();
  await app.state("Neon · Waiting externally");
  await app.capture("job-details");
  // The danger stands at the other end.
  const [redirect, cancel, sheet] = await Promise.all(
    ["redirect-writer", "cancel-writer", "request"].map((id) =>
      app.item(id).boundingBox(),
    ),
  );
  assert.equal(redirect.x, sheet.x);
  assert(cancel.x - redirect.x - redirect.width > 40);
  // From the console the job leads to its conversation, and no further.
  await app.item("open-conversation").click();
  await enter(app.page, "Queue backoff");
  await app.item("title").filter({ hasText: "Queue backoff" }).waitFor();
  await app.item("activity").click();
  await app.item("step-writer").click();
  await app.item("attempt").waitFor();
  assert.equal(await app.item("open-conversation").count(), 0);
  await app.closeSheet();
  // A card shows what the architect has published before its turn ends.
  await app.item("back").click();
  await app.item("projects").click();
  await app.item("subject-atlas").click();
  await app
    .item("run-live")
    .getByText("submitOrder()", { exact: true })
    .waitFor();
  await app.capture("card");
  await app.closeSheet();
  // The history is one press away while something runs.
  await app.item("activity").click();
  await app.item("activity-history").click();
  await app.capture("history");
  step("details offer what can be done and lead to the conversation");
  await app.item("run-live").getByRole("button").click();
  await app.state("Claude · Running");
  runs = example(Date.now());
  app.publish();
  const live = app.page.getByRole("dialog").last();
  await app.labelled(/^#1 · Checking concurrent submissions/).waitFor();
  assert.equal(await live.getByText("Beyond idle limit").count(), 0);
  await live.getByText("Beyond idle limit").waitFor();
  await app.labelled(/^#1 · Double-click tests · cargo test/).waitFor();
  await app.closeSheet();
  const failed = app.item("run-failed");
  // The history has one line for a run, which opens the rest.
  assert.equal(await failed.getByRole("button").count(), 1);
  await failed.getByRole("button").click();
  for (const text of [
    "Output limit · unknown effects",
    "Architect takeover · No workspace change",
    "Accepted",
  ])
    await app.text(text).waitFor();
  await app.closeSheet();
  step("captions expire, lines appear and clocks run without a snapshot");

  // The daemon knows none of these runs, so it refuses both commands.
  app.broken("runs/stuck/resolve");
  await app.item("run-stuck").getByRole("button").click();
  await app.item("resolve-stuck").click();
  await app.text(/^Confirm only after|\nConfirm only after/).waitFor();
  await app.capture("question");
  await app.item("confirm").click();
  await eventually(() => app.writes.length === 1, "a resolved run");
  assert.deepEqual(
    { ...app.writes[0].body, requestId: undefined },
    {
      confirmStopped: true,
      expectedAttempt: "one",
      expectedIssue: "lost",
      requestId: undefined,
    },
  );
  await app.closeSheet();
  app.broken("subjects/queue/send");
  await app.item("run-writer").getByRole("button").click();
  await app.item("redirect-writer").click();
  await app
    .item("job-recipient")
    .getByText(/Queue backoff · Neon/)
    .waitFor();
  await app
    .item("job-recipient")
    .getByText("Running", { exact: true })
    .waitFor();
  const send = await app.item("job-send").boundingBox();
  assert(send.width >= app.page.viewportSize().width - 60 && send.height >= 48);
  await app.capture("instructions");
  // The run ends below the sheet. It stays with its text.
  await app.item("job-text").fill("Keep the current schedule");
  const batch = runs.find((r) => r.id === "batch");
  batch.cancel = true;
  app.publish();
  await app.below("run-batch").getByText("Cancelling").waitFor();
  assert.equal(await app.page.getByTestId("redirect-writer").count(), 0);
  await app.item("job-send").click();
  await eventually(() => app.writes.length === 2, "a redirected job");
  const { mode, text, expectedRun, expectedJob } = app.writes[1].body;
  assert.deepEqual(
    [mode, text, expectedRun, expectedJob],
    ["redirect", "Keep the current schedule", "batch", "writer"],
  );
  assert.equal(
    await app.item("job-text").inputValue(),
    "Keep the current schedule",
  );
  for (let i = 0; i < 3; i++) await app.closeSheet();
  step("the details send the attempt they show, and a refusal keeps the text");

  // One request at a time, and none for counters of subagents.
  const now = Date.now();
  const tail = (count, label) =>
    Array.from({ length: count }, (_, i) => ({
      seq: i + 2,
      kind: "tool.ended",
      label: `${label} ${i}`,
      at: now + i * 1000,
      outcome: "succeeded",
    }));
  const reply = (tail) => ({ json: { run: "live", attempt: "one", tail } });
  let release;
  answer = () => new Promise((resolve) => (release = resolve));
  runs = example(now);
  app.publish();
  await app.item("activity").click();
  asked.length = 0;
  await app.item("work-live").getByRole("button").first().click();
  await app.item("open-live").click();
  await app.state("Claude · Running");
  await eventually(() => release, "a request");
  const run = runs.find((r) => r.id === "live");
  const metrics = app.item("run-measurements");
  await metrics.getByText("3", { exact: true }).waitFor();
  assert.equal(await metrics.getByText("Output tokens").count(), 0);
  run.activity.completed = 4;
  run.activity.timing.tokens = { context: 8112, output: 1240 };
  app.publish();
  await metrics.getByText("1,240", { exact: true }).waitFor();
  await metrics.getByText("4", { exact: true }).waitFor();
  await app.capture("measurements");
  await app.text("Completed 4 · Failed 0").waitFor();
  assert.deepEqual(asked, ["live"]);
  answer = () => reply(tail(30, "Reading file"));
  release(reply(tail(1, "Stale file")));
  await app.labelled(/Reading file 29 · Completed$/).waitFor();
  assert.equal(await app.labelled(/Stale file/).count(), 0);
  assert.deepEqual(asked, ["live", "live"]);
  const [helper] = run.activity.subagents.items;
  helper.tokens = 20000;
  helper.summary.at = Date.now() - 117000;
  app.publish();
  await app.labelled(/^#1 · Checking concurrent .* 20,000 tokens$/).waitFor();
  await app
    .labelled(/^#1 · Double-click tests · cargo test .* tokens$/)
    .waitFor();
  assert.equal(asked.length, 2);

  // What the reader looks at stays in place while lines come and go above.
  const row = app.labelled(/Reading file 12 · Completed$/);
  await row.evaluate((node) => node.scrollIntoView({ block: "center" }));
  const { y } = await row.boundingBox();
  delete run.activity.lastProgressAt;
  delete run.activity.current;
  run.activity.latest.text = "Done";
  run.activity.completed = 5;
  answer = () => reply(tail(31, "Reading file"));
  app.publish();
  await app.labelled(/Reading file 30 · Completed$/).waitFor();
  assert(Math.abs((await row.boundingBox()).y - y) < 2, "the row moved");
  await app.capture("scrolled");
  run.attempt = "two";
  app.publish();
  await app.text("Activity no longer matches this attempt").waitFor();
  assert.equal(await row.count(), 0);
  assert.equal(await app.item("attempt").count(), 0);
  assert.equal(await metrics.count(), 0);
  assert.equal(asked.length, 3);
  await app.closeSheet();
  await app.closeSheet();
  step("the details discard late answers and end with their attempt");

  // Unavailable until the connection is back.
  app.broken("runs/done/activity");
  answer = () => ({ status: 404, json: { error: "not found" } });
  await app.history();
  await app.item("run-done").getByRole("button").click();
  await app.text("Activity details unavailable").waitFor();
  await app.text("Retries reuse one key").waitFor();
  assert.equal(asked.filter((id) => id === "done").length, 1);
  answer = () => ({
    json: { run: "done", attempt: "one", tail: tail(1, "Reading file") },
  });
  app.disconnect();
  await app.labelled(/Reading file 0 · Completed$/).waitFor();
  assert.equal(asked.filter((id) => id === "done").length, 2);
  await app.closeSheet();
  await app.closeSheet();
  step("an unavailable history is read again after a reconnect");

  // Twenty at a time. A new run pushes none of them out.
  const past = (i) => ({
    ...runs[0],
    id: "past" + i,
    text: "Archive run " + i,
  });
  runs = Array.from({ length: 45 }, (_, i) => past(i));
  app.publish();
  await app.history();
  const shown = app.item(/^run-/);
  await app.item("run-past44").waitFor();
  assert.equal(await shown.count(), 20);
  await app.item("history-search").click();
  const query = app.item("history-query");
  await query.fill("archivE run 0");
  await app.item("run-past0").waitFor();
  assert.equal(await shown.count(), 1);
  assert.equal(await app.item("earlier").count(), 0);
  await query.fill("not among these tasks");
  await app.text("No matching runs").waitFor();
  await app.item("history-search").click();
  await app.item("run-past44").waitFor();
  assert.equal(await shown.count(), 20);
  runs.push(past(45));
  app.publish();
  await app.item("run-past45").waitFor();
  assert.equal(await shown.count(), 21);
  await app.item("run-past25").waitFor();
  await app.item("earlier").click();
  await app.item("run-past5").waitFor();
  await app.item("earlier").click();
  // The daemon has runs of its own.
  await app.item("run-past0").waitFor();
  assert.equal(await app.item("earlier").count(), 0);
  await app.close();
  step("the history opens page by page");
}
function join(state, runs) {
  state.quotaEnabled = true;
  state.profiles = ["claude", "codex", "agy"].map((adapter) => ({
    adapter,
    levels: [],
  }));
  state.features = { ...state.features, jobs: ["amend", "redirect", "cancel"] };
  for (const [id, title, adapter] of [
    ["atlas", "Checkout retries", "claude"],
    ["queue", "Queue backoff", "codex"],
    ["board", "Board support", "agy"],
  ])
    state.subjects.push({ id, title, adapter, model: "Sample 5" });
  state.runs.push(...runs);
}

function quota(now) {
  const window = (minutes, usedPercent, change) => ({
    minutes,
    usedPercent,
    resetsAt: Math.floor(now / 1000) + minutes * 30,
    ...change,
  });
  const sample = (windows, change) => ({
    state: "available",
    checkedAt: now,
    windows,
    ...change,
  });
  const budget = (total, remaining, change) => ({
    name: "Daily budget",
    unit: "USD",
    total,
    remaining,
    ...change,
  });
  return {
    claude: sample(
      [
        window(300, undefined, { limited: true }),
        window(10080, 31, { cached: true }),
      ],
      {
        state: "exhausted",
        usageCredits: { state: "available" },
        creditLimits: [{ model: "Sample 5", resetsAt: now / 1000 + 7200 }],
      },
    ),
    codex: sample([window(300, 47.6), window(10080, 37)]),
    agy: {
      groups: [
        { name: "Gemini", ...sample([window(300, 14)]) },
        {
          name: "Claude / GPT",
          ...sample([window(300, 82), window(10080, 74)]),
        },
      ],
    },
    executorAccounts: [
      {
        id: "Copilot",
        billing: "Subscription",
        checkedAt: now,
        budgets: [budget(10, 6.2, { used: 3.8, reserved: 0.4 })],
        items: [
          { name: "Requests", unlimited: true },
          { name: "Balance", remaining: 12.5, unit: "USD" },
        ],
      },
      {
        id: "GLM",
        failed: true,
        checkedAt: now,
        budgets: [budget(20, 2.6, { emergencyRemaining: 5 })],
      },
      { id: "Neon", checkedAt: now, budgets: [budget(50, 41)] },
    ],
    executorPlatforms: [
      {
        id: "neon",
        phase: "healthy",
        models: [{ id: "sample-model", blocked: "quota" }],
      },
      { id: "glm", phase: "healthy" },
    ],
  };
}

async function openUsage(app) {
  if (app.page.viewportSize().width < 800) await app.item("projects").click();
  await app.button(app.t("Usage")).click();
  await app.item("usage").waitFor();
}

/** The sample as of the time in the page, which `clock` can move. */
const sample = async (page) => ({
  json: quota(await page.evaluate(() => Date.now())),
});

/** Where each part of the header is in every frame while `change` runs. */
async function places(page, change) {
  await page.evaluate(() => {
    const at = (id) => document.querySelector(`[data-testid="${id}"]`);
    const strip = at("usage-strip");
    let header = strip;
    while (!header.contains(at("title"))) header = header.parentElement;
    const spot = (node) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return [node.dataset.testid, x, y, width, height].join(" ");
    };
    const seen = (window.seen_ = []);
    (function next() {
      if (window.seen_ !== seen) return;
      const parts = [
        header,
        ...header.querySelectorAll("[data-testid], [data-testid^=usage-] > *"),
        at("entries"),
        at("draft"),
      ];
      seen.push([parts.map(spot).join("\n"), strip.ariaLabel]);
      requestAnimationFrame(next);
    })();
  });
  await change();
  await page.waitForTimeout(400);
  return page.evaluate(() => {
    const seen = window.seen_;
    window.seen_ = undefined;
    return seen;
  });
}

/** The bars in the header have their room before the first answer. */
async function strip() {
  for (const [name, width, dark] of [
    ["strip-narrow", 320],
    ["strip-threshold", 360],
    ["strip", 390],
    ["strip-middle", 640],
    ["strip-dark", 390, true],
    ["strip-wide", 1360],
  ]) {
    let release;
    const first = new Promise((resolve) => (release = resolve));
    const app = await open(name, {
      width,
      dark,
      change: (state) => join(state, []),
      usage: async (page) => (await first, sample(page)),
    });
    const { page, item, t } = app;
    const strip = item("usage-strip");
    await strip.waitFor();
    const words = () => strip.getAttribute("aria-label");
    const nothing = t("no current data");
    assert.equal((await words()).split(nothing).length, 3, await words());
    await app.capture("before");
    const seen = await places(page, async () => {
      release();
      const answered = (id) =>
        item(id)
          .locator(`xpath=..`)
          .and(page.getByLabel(/23%[^]*72%/));
      await answered("usage-architects").waitFor();
    });
    assert(new Set(seen.map(([, label]) => label)).size > 1, "one answer");
    assert.deepEqual([...new Set(seen.map(([at]) => at))], [seen[0][0]]);
    if (!dark)
      assert.match(
        await words(),
        /^Usage\. Architects 23% left: Claude 0% · 5h · resets in 2h \d+m; Codex 52% · 5h; AGY · Claude \/ GPT 18% · 5h · resets in 2h \d+m\. Executors 72% left: Copilot 62% · Daily budget; GLM Refresh failed; Neon 82% · Daily budget\.$/,
      );
    else assert.match(await words(), /^用量。.*23%.*。.*72%.*。$/);
    // The tip adds the key where there is a keyboard. The narrow ones are
    // touch screens.
    assert.equal(
      await strip.getAttribute("title"),
      (await words()) + (width < 800 ? "" : " (u)"),
    );
    // Numbers only where there is room for them, and a reset only if one of
    // the sources is low.
    const shown = (await strip.innerText()).match(/\S+/g) ?? [];
    const numbers = width < 360 ? [] : ["23%", "72%"];
    if (width > 800) numbers.splice(1, 0, "reset");
    assert.deepEqual(
      shown.map((text) => text.replace(/^[23]h$/, "reset")),
      numbers,
    );
    // The name beside it is complete, and a finger finds the strip.
    async function fits() {
      for (const id of ["title", "status"])
        assert(
          await item(id).evaluate((node) =>
            [node, ...node.querySelectorAll("*")].every(
              (n) => n.scrollWidth <= n.clientWidth || !n.clientWidth,
            ),
          ),
          `${width}: ${id} is cut`,
        );
    }
    await fits();
    const box = await strip.boundingBox();
    assert(box.height >= 44 && box.width >= 44, JSON.stringify(box));
    // A compact strip still distinguishes the two roles when the numbers
    // disappear. Neither mark may move outside the button.
    for (const id of ["usage-architects", "usage-executors"]) {
      const icon = await item(id).locator("svg").first().boundingBox();
      assert(icon && icon.width >= 14 && icon.height >= 14, id);
      assert(icon.x >= box.x && icon.x + icon.width <= box.x + box.width, id);
      assert(icon.y >= box.y && icon.y + icon.height <= box.y + box.height, id);
    }
    await app.capture("after");

    const place = () => page.evaluate(() => location.href);
    const before = await place();
    await strip.click();
    await item("usage").waitFor();
    assert.equal(await place(), before);
    await page.goBack();
    await page.getByTestId("usage").waitFor({ state: "detached" });
    assert.equal(await place(), before);
    await strip.waitFor();

    if (width < 600) {
      // The buttons that flank the dock now share the header with usage.
      await item("draft").tap();
      await item("composer-actions").waitFor();
      await fits();
      await app.capture("writing");
      await item("composer-actions").tap();
      await item("dock-chat").waitFor();
    }
    // It costs the header no height, and only the console has it.
    const height = () =>
      page.evaluate(() => {
        const at = (id) => document.querySelector(`[data-testid="${id}"]`);
        const button = at("search-projects");
        let header = at("title");
        while (!header.contains(button)) header = header.parentElement;
        return header.getBoundingClientRect().height;
      });
    const high = await height();
    if (width < 800) await item("projects").click();
    await item("subject-atlas").click();
    await enter(page);
    await page.getByTestId("usage-strip").waitFor({ state: "detached" });
    assert.equal(await height(), high);
    await app.close();
  }
  step("the bars of the header move nothing and open the usage");
}

/** The check that the app makes by itself. */
const check = "quota?poll=1";
/** The next while brings these requests and no other. */
const during = (app, asked) => async (seconds, expected, label) => {
  await app.pass(seconds);
  // A busy page asks a moment later.
  await eventually(() => asked.length >= expected.length, "a check");
  await app.page.waitForTimeout(100);
  assert.deepEqual(asked.splice(0), expected, label);
};

/**
 * A role without a source has no bar. The checks go on without any bar, but
 * not if the daemon reads no usage.
 */
async function bars() {
  for (const [name, change, usage] of [
    ["architects", (state) => (state.delegationAvailable = false), sample],
    ["nothing", () => {}, () => ({ json: {} })],
    ["disabled", (state) => (state.quotaEnabled = false), sample],
  ]) {
    const asked = [];
    let answer = usage;
    const app = await open("bars-" + name, {
      clock: true,
      change: (state) => (join(state, []), change(state)),
      usage: (page, path) => (asked.push(path), answer(page)),
    });
    const { page, item } = app;
    const strip = page.getByTestId("usage-strip");
    const share = page.getByLabel(/Architects 23% left/);
    const requests = during(app, asked);
    if (name === "architects") await share.waitFor();
    if (name === "nothing") await eventually(() => asked.length, "a check");
    await page.getByTestId("usage-executors").waitFor({ state: "detached" });
    await app.capture("header");
    if (name === "architects") {
      assert.equal(await page.getByTestId("usage-architects").count(), 1);
    } else {
      await strip.waitFor({ state: "detached" });
      const first = name === "nothing" ? [check] : [];
      assert.deepEqual(asked.splice(0), first);
      await requests(300, [...first, ...first]);
      await item("status").getByText("Connected").waitFor();
      assert.equal(await strip.count(), 0);
    }
    if (name === "nothing") {
      // An architect is back. Nobody has to press anything for its bar.
      answer = sample;
      await requests(100, [check]);
      await share.waitFor();
    }
    if (name === "disabled") {
      await item("projects").click();
      await item("settings-link").waitFor();
      assert.equal(await item("usage-link").count(), 0);
    }
    await app.close();
  }
  step("a role without a source has no bar and gets one with its next source");
}

/** When usage is asked for without a press. */
async function polls() {
  const asked = [];
  let answer = sample;
  const app = await open("polls", {
    clock: true,
    change: (state) => join(state, []),
    usage: (page, path) => (asked.push(path), answer(page)),
  });
  const { page, item } = app;
  const requests = during(app, asked);

  await page.getByLabel(/Architects 23% left/).waitFor();
  assert.deepEqual(asked.splice(0), [check]);
  await requests(100, []);
  await requests(30, [check]);
  await requests(240, [check, check]);

  // Nobody sees the bars from another page or in the background.
  for (const [leave, enter] of [
    [
      async () => {
        await item("projects").click();
        await item("settings-link").click();
        await item("settings").waitFor();
      },
      () => item("back").click(),
    ],
    [() => app.visible(false), () => app.visible(true)],
  ]) {
    await leave();
    await requests(300, []);
    await enter();
    await requests(5, [check]);
    await leave();
    await enter();
    await requests(5, [], "the last answer is recent");
  }

  // A check that failed by itself keeps the numbers and says nothing.
  app.broken(check);
  answer = () => ({ status: 503, json: { error: "unavailable" } });
  await requests(130, [check]);
  assert.equal(await app.text("Refresh failed").count(), 0);
  await page.getByLabel(/Architects 23% left/).waitFor();
  answer = sample;
  await requests(160, [check]);

  // The sheet asks more often, with the same timer. The last answer is older
  // than its pause, so it starts with a check.
  await item("usage-strip").click();
  await item("usage").waitFor();
  await requests(20, [check]);
  await requests(15, [check]);
  await requests(20, []);
  await app.visible(false);
  await requests(300, []);
  await app.visible(true);
  await requests(5, [check]);

  await app.sever();
  await item("usage-age").getByText("Offline").waitFor();
  await item("refresh-all").click();
  await app.text("Offline. Try again after reconnecting.").waitFor();
  await requests(300, []);
  await app.close();
  step("usage is only asked for while somebody can see it");
}

/** One row for each source, which unfolds what is known about it. */
async function usage() {
  const asked = [];
  let release;
  const hold = () => new Promise((resolve) => (release = resolve));
  let answer = hold;
  const app = await open("usage", {
    clock: true,
    change: (state) => join(state, []),
    usage: (page, path) => (asked.push(path), answer(page)),
  });
  const refresh = (target) => app.item("refresh-" + target);
  const card = (id) => app.item(id);

  // The sheet waits for the request of the header.
  await openUsage(app);
  assert(await refresh("all").isDisabled());
  await app.item("source-claude").getByText("no current data").waitFor();
  await app.item("source-claude").click();
  await refresh("architect=claude").getByText("Refreshing").waitFor();
  await card("architect=claude:0").getByText("no current data").waitFor();
  assert.equal(await app.item("usage-focus").count(), 0);
  // The request outlives the sheet.
  await app.closeSheet();
  await openUsage(app);
  assert(await refresh("all").isDisabled());
  release(await sample(app.page));
  await refresh("all").and(app.page.locator(":enabled")).waitFor();
  assert.deepEqual(asked, ["quota?poll=1"]);
  step("usage asks once, even if its sheet closes before the answer");

  // The ring describes a single known window. Empty draws the track
  // alone. A scope or layout switch spends no additional request.
  const focus = app.item("usage-focus");
  await focus.getByText("0%", { exact: true }).waitFor();
  assert.equal(await focus.locator("circle[stroke-dasharray]").count(), 0);
  await app.item("usage-scope-architects").click();
  await card("source-claude").waitFor();
  assert.equal(await app.item("usage-focus").count(), 0);
  assert.equal(await card("source-Copilot").count(), 0);
  assert.equal(await card("platforms").count(), 0);
  await app.item("usage-scope-executors").click();
  await card("source-Copilot").waitFor();
  assert.equal(await card("source-claude").count(), 0);
  await app.item("usage-layout").click();
  await card("source-claude").waitFor();
  assert.deepEqual(asked, ["quota?poll=1"]);
  // The compact list fits a phone: one line per role and one row per source.
  const rows = app.page.locator("[data-testid^=source-]");
  assert.deepEqual(
    await rows.evaluateAll((all) =>
      all.map((n) => n.dataset.testid.slice("source-".length)),
    ),
    ["claude", "codex", "agy", "Copilot", "GLM", "Neon"],
  );
  for (const [id, ...texts] of [
    ["role-architects", "Architects 23% left", "2 of 3 can start"],
    ["role-executors", "Executors 72% left", "2 of 3 can start"],
    ["source-claude", "Claude", "0%", /^5h · resets in 2h \d+m$/],
    ["source-codex", "Codex", "52%", /^5h · resets in 2h \d+m$/],
    ["source-agy", "AGY · Claude / GPT", "18%", /^5h · resets in 2h \d+m$/],
    ["source-Copilot", "62%", "Daily budget"],
    ["source-GLM", "–", "Refresh failed"],
    ["source-Neon", "82%", "Daily budget"],
    ["platforms", "neon · sample-model", "Out of quota"],
  ])
    for (const text of texts)
      await card(id).getByText(text, { exact: true }).waitFor();
  assert.match(
    await app.item("source-claude").getAttribute("aria-label"),
    /^Claude · 0% left · 5h · Reset .*\d:\d\d/,
  );
  // A platform that works needs no line.
  assert.equal(await card("platforms").getByText("glm").count(), 0);
  for (const row of await rows.all())
    assert.equal((await row.boundingBox()).height, 48);
  const top = (await app.item("close").boundingBox()).y;
  assert(844 - top <= 600, "the sheet is " + (844 - top) + " high");
  assert.equal(await app.page.getByTestId(/^\w+=\w+(:\d)?$/).count(), 0);
  await app.capture("rows");
  for (const row of await rows.all()) {
    assert.equal(await row.getAttribute("aria-expanded"), "false");
    await row.click();
    assert.equal(await row.getAttribute("aria-expanded"), "true");
  }
  for (const [id, ...texts] of [
    ["architect=claude:0", "exhausted", "0% left", "7d (cached)", "69% left"],
    ["architect=claude:0", "Usage credits", "available"],
    ["architect=codex:0", "52.4% left", "63% left"],
    ["architect=agy:0", "AGY · Gemini", "86% left"],
    ["architect=agy:1", "AGY · Claude / GPT", "18% left", "26% left"],
    ["account=Copilot", "Subscription", "62% left", "6.2 / 10 USD", "3.8"],
    ["account=Copilot", "Unlimited", "12.5 USD"],
    ["account=GLM", "Refresh failed", "13% left", "Emergency up to"],
  ])
    for (const text of texts)
      await card(id).getByText(text, { exact: true }).waitFor();
  // Amounts without a limit are lines of one list.
  const lines = await Promise.all(
    ["used", "held", "Requests", "Balance"].map(async (label) => {
      const line = card("account=Copilot").getByText(label, { exact: true });
      return Math.round((await line.boundingBox()).y);
    }),
  );
  assert.deepEqual(
    lines.map((y) => y - lines[0]),
    [0, 30, 60, 90],
  );
  step("a row unfolds every number of its source");

  // One request blocks the others. A failure keeps the numbers.
  asked.length = 0;
  answer = hold;
  await refresh("architect=codex").click();
  await refresh("architect=codex").getByText("Refreshing").waitFor();
  for (const target of ["all", "architect=claude", "account=GLM"])
    assert(await refresh(target).first().isDisabled(), target);
  assert.equal(await app.text("Refreshing").count(), 1);
  app.broken("quota?architect=codex");
  const failures = await app.text("Refresh failed").count();
  release({ status: 503, json: { error: "unavailable" } });
  await app.text("Refresh failed").nth(failures).waitFor();
  await card("architect=codex:0").getByText("52.4% left").waitFor();
  answer = sample;
  for (const target of ["all", "account=GLM"]) {
    const count = asked.length;
    await refresh(target).click();
    await eventually(() => asked.length > count, "a request");
    await refresh(target).and(app.page.locator(":enabled")).waitFor();
  }
  assert.deepEqual(asked, [
    "quota?architect=codex",
    "quota",
    "quota?account=GLM",
  ]);
  await app.close();
  step("a press reads its own target, one at a time");
}

/**
 * How much of the first element that matches is visible in each frame while
 * `change` runs, from 0 to 1. A frame without the element has null. It ends
 * with the visibility `end`, however long a busy page needs for that.
 */
async function visibility(page, selector, change, end) {
  await page.evaluate((selector) => {
    const seen = (window.seen_ = []);
    (function next() {
      if (window.seen_ !== seen) return;
      let opacity = null;
      for (let n = document.querySelector(selector); n; n = n.parentElement)
        opacity = (opacity ?? 1) * getComputedStyle(n).opacity;
      seen.push(opacity);
      requestAnimationFrame(next);
    })();
  }, selector);
  await change();
  if (end === undefined) await page.waitForTimeout(500);
  else await page.waitForFunction((end) => window.seen_.at(-1) === end, end);
  return page.evaluate(() => {
    const seen = window.seen_;
    window.seen_ = undefined;
    return seen;
  });
}

/** Work that starts or ends fades. What was there before does not. */
async function movement() {
  const [, , , , , live] = example(Date.now());
  const other = { ...live, id: "other", subject: "board" };
  let runs = [other];
  const app = await open("movement", {
    width: 1360,
    motion: true,
    change: (state) => join(state, runs),
  });
  const show = (...shown) => {
    runs = shown;
    app.publish();
  };
  await app.item("work-other").waitFor();
  await app.page.waitForTimeout(500);
  const watch = (id, change, end) =>
    visibility(app.page, `[data-testid="work-${id}"]`, change, end);
  const fades = (values) => values.some((v) => v > 0.05 && v < 0.95);
  const came = await watch("live", () => show(other, live), 1);
  assert(fades(came), "it fades in: " + came);
  const left = await watch("live", () => show(other), null);
  assert(fades(left), "it fades out: " + left);
  // The other card was there all the time, and also in its conversation.
  show(other, live);
  await app.item("work-live").waitFor();
  const kept = await watch("other", async () => {
    await app
      .item("panel-left")
      .getByText("Board support", { exact: true })
      .first()
      .click();
    await app.item("work-live").waitFor({ state: "detached" });
  });
  assert(!fades(kept), "it stays: " + kept);
  await app.close();
  step("work fades in and out of the panel");
}

/** The same screens in dark Chinese and beside docked panels. */
async function looks(name, options) {
  const runs = example(Date.now());
  const app = await open(name, {
    ...options,
    change: (state) => join(state, runs),
  });
  const { t } = app;
  const phone = !options.width;
  await app.page.route("**/v1/runs/*/activity", (route) =>
    route.fulfill({
      json: {
        run: "live",
        attempt: "one",
        notes: [{ ...runs.at(-1).activity.latest, seq: 1 }],
        tail: ["succeeded", "failed"].map((outcome, i) => ({
          seq: 2 + i,
          kind: "tool.ended",
          label: "node --test",
          at: Date.now(),
          outcome,
        })),
      },
    }),
  );
  if (phone) await app.item("activity").click();
  const work = app.item("work-live");
  await work.getByText(t("Subagents") + " 2").waitFor();
  // An update has emphasis instead of markers, and a name keeps its underscores.
  await work.getByText(/“重复提交”和.* Next: .*__init__\.py$/).waitFor();
  for (const text of ["“重复提交”", "Next"])
    assert.equal(
      await work
        .getByText(text, { exact: true })
        .evaluate((node) => getComputedStyle(node).fontWeight),
      "600",
    );
  // Only a drawer covers the conversation.
  assert.equal(await app.item("status").count(), phone ? 0 : 1);
  await app.capture("panel");
  await work.getByRole("button").first().click();
  await app.item("open-live").click();
  await app.labelled(new RegExp(t("Failed") + "$")).waitFor();
  // The role of a subagent needs a wide row. It is always announced.
  await app.labelled(new RegExp("#2 .*" + t("Explore"))).waitFor();
  if (phone) assert.equal(await app.text(t("Explore")).count(), 0);
  else await app.text(t("Explore")).waitFor();
  await app.capture("attempt");
  await app.closeSheet();
  await app.closeSheet();
  await app.history();
  await app.item("run-batch").scrollIntoViewIfNeeded();
  await app.capture("history");
  await app.item("run-writer").getByRole("button").click();
  await app.capture("job");
  await app.item("redirect-writer").click();
  await app.text(t("The architect may stop this job.")).waitFor();
  await app.capture("message");
  for (let i = 0; i < 3; i++) await app.closeSheet();
  await openUsage(app);
  await app.item("source-codex").getByText("52%").waitFor();
  await app.capture("usage");
  const [a, b] = await Promise.all(
    ["architects", "executors"].map((id) =>
      app.item("role-" + id).boundingBox(),
    ),
  );
  assert.equal(a.y === b.y, !phone, "columns");
  await app.item("source-Copilot").click();
  await app
    .item("account=Copilot")
    .getByText("6.2 / 10 USD", { exact: true })
    .waitFor();
  await app.capture("usage-open");
  await app.close();
  step(name + " shows every screen");
}

try {
  await f.follow("ready");
  const { subjects } = await f.until((s) =>
    s.runs.some((r) => r.status === "completed"),
  );
  await followed(subjects[0]);
  await batch(subjects[0]);
  await synthetic();
  await movement();
  await strip();
  await bars();
  await polls();
  await usage();
  await looks("dark", { dark: true });
  await looks("desktop", { width: 1360 });
  assert.deepEqual(problems, []);
} catch (error) {
  for (const context of browser.contexts())
    for (const page of context.pages())
      await page.screenshot({ path: `${screenshots}/failure.png` });
  throw error;
} finally {
  await leave(browser);
  served.close();
  await f.close();
  rmSync(bin, { recursive: true, force: true });
}
