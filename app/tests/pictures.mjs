// The pictures of the README, from a fixture daemon with invented projects.
// Nothing here comes from a real conversation, account or computer. Keep it
// that way: a picture is public and cannot be taken back.
//
// Usage from the checkout root, with the daemon's dependencies installed:
//   node app/tests/build.mjs EMPTY_DIRECTORY
//   cargo build --locked --manifest-path tui/Cargo.toml
//   CHROME_BIN=/usr/bin/chromium \
//     node app/tests/pictures.mjs EMPTY_DIRECTORY/web PICTURES [serve]
//
// The terminal needs tmux. `serve` keeps the daemon until it is stopped and
// writes PICTURES/serve.json with the port and the token for the Android app.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, request } from "node:http";
import { connect as open } from "node:net";
import { hostname, tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { merge } from "../../client/snapshot.js";
import { timeline } from "../../src/server/timeline.ts";
import { connect, settled } from "../../tests/browser-client.mjs";
import { freeAddress } from "../../tests/client-fixture.ts";
import { setup } from "../../tests/fixture.ts";
import { router } from "../../tests/router-fixture.ts";
import { database } from "./conversation-data.mjs";
import { serveExport } from "./serve.mjs";
import { terminalPicture } from "./terminal-picture.mjs";

const [dir, pictures, mode] = process.argv.slice(2);
assert(dir && pictures, "usage: pictures.mjs EXPORT PICTURES [serve]");
mkdirSync(pictures, { recursive: true });
/** What a client shows instead of the temporary directory. */
const home = "/home/demo/projects";

const listen = await freeAddress();
const fast = await router();
const f = await setup({
  models: fast.models,
  web: { enabled: true, listen },
  ui: { language: "en" },
  architect: { adapter: "claude", enabled: ["claude", "codex"] },
});
const data = database(f);
const min = 60_000;
const start = Date.now();

// Finished work, which the daemon stores.

const projects = {
  shop: ["Duplicate orders", "storefront", "claude", "layers", "azure"],
  pay: ["Payment callbacks", "payments", "claude", "orbit", "grape"],
  gallery: ["Gallery load time", "photo-gallery", "codex", "mountain", "teal"],
  nightly: ["Flaky nightly tests", "pipeline", "claude", "flask", "orange"],
  search: ["Search ranking", "search-lab", "codex", "compass", "mint"],
  notes: ["Release notes 2.4", "handbook", "claude", "notebook", "rose"],
};
/** The terminal shows the first eight characters of a running one. */
const runs = { gallery: "a91f6b38-run", pay: "7d20c4e1-run" };
const models = { claude: "opus", codex: "gpt-5.5" };
for (const [id, [title, folder, adapter, icon, color]] of Object.entries(
  projects,
)) {
  const cwd = join(f.dir, "work", folder);
  mkdirSync(cwd, { recursive: true });
  data.put("subjects", {
    id,
    title,
    cwd,
    key: cwd,
    adapter,
    model: models[adapter],
    session: randomUUID(),
    turns: 0,
    resume: false,
    naming: "manual",
    appearance: { icon, color },
  });
}
const spent = (took, completed) => ({
  operations: 0,
  completed,
  failed: 0,
  timing: { requests: completed, modelMs: took * 0.6, toolMs: took * 0.3 },
});
const finished = (id, run, text, result, at, took) =>
  data.put("runs", {
    id: run,
    subject: id,
    architect: projects[id][2],
    attempt: "one",
    status: "completed",
    text,
    result,
    started: at,
    ended: at + took,
    activity: spent(took, 23),
  });
/** A turn that the user sent in the project itself. */
function direct(id, ago, ask, answer) {
  const at = start - ago * min;
  const run = `${id}-${ago}`;
  const by = { subject: id, run };
  data.entries(
    { ...by, id: "ask-" + run, role: "You", text: ask, at },
    {
      ...by,
      id: "reply-" + run,
      role: "Architect",
      architect: projects[id][2],
      text: answer,
      at: at + 2 * min,
    },
  );
  finished(id, run, ask, answer, at, 2 * min);
}
/** A turn that the console sent there. Without an answer it is still open. */
function dispatched(id, ago, ask, answer, took = 6 * min) {
  const at = start - ago * min;
  const run = runs[id] ?? id + "-run";
  const exchange = id + "-exchange";
  const [title, , architect] = projects[id];
  const ack = `Dispatched · ${title} · Press Enter to view`;
  data.put("exchanges", {
    id: exchange,
    seq: Date.now(),
    text: ask,
    status: "done",
    kind: "dispatch",
    subject: id,
    run,
    answer: ack,
  });
  const main = { subject: "main", run: exchange };
  data.entries(
    { ...main, id: "prompt-" + exchange, role: "You", text: ask, at },
    { id: "ask-" + run, subject: id, run, role: "You", text: ask, at },
    { ...main, id: "ack-" + exchange, role: "Console", text: ack, at: at + 1 },
  );
  if (!answer) return;
  const reply = {
    id: "reply-" + run,
    run,
    architect,
    text: answer,
    at: at + took,
  };
  data.entries(
    { ...reply, subject: id, role: "Architect" },
    { ...reply, subject: "main", role: title },
  );
  finished(id, run, ask, answer, at, took);
}

direct(
  "notes",
  2900,
  "Draft the notes for 2.4 from the merged changes",
  "The draft has 4 features and 11 fixes. Two entries need your wording.",
);
direct(
  "search",
  1500,
  "Compare both rankers on last week's queries",
  "Ranker B wins on **61%** of the queries. The gain comes from short ones.",
);
direct(
  "pay",
  300,
  "List every way into the callback handler",
  "There are three: a payment, a refund and the nightly reconciliation.\n\n" +
    "All of them call `handleNotice()`. None of them records the number of " +
    "the notice, so one that arrives twice runs twice.",
);
dispatched(
  "shop",
  170,
  "In storefront a double click on Pay creates two orders. Fix it and add tests",
  "A double click now creates one order.\n\n" +
    "- The button is disabled while the request is on its way\n" +
    "- The key of an order is made once, when the checkout opens\n" +
    "- The server returns the existing order for a key it knows\n\n" +
    "| Case | Runs | Duplicates |\n| --- | --- | --- |\n" +
    "| Double click | 200 | 0 |\n| Slow answer | 200 | 0 |\n\n" +
    "All **128** tests pass.",
  14 * min,
);
dispatched(
  "nightly",
  95,
  "Some nightly tests in pipeline fail now and then. Find and fix them",
  "Three tests depended on the clock. They now wait for an event.\n\n" +
    "Each one ran 500 times without a failure, and the nightly run is " +
    "40 seconds shorter.",
  21 * min,
);
{
  const id = "status-exchange";
  const at = start - 60 * min;
  const text = "Where do things stand?";
  const answer =
    "Two projects are done and nothing is running.\n\n" +
    "- **Duplicate orders** is fixed, and all 128 tests pass\n" +
    "- **Flaky nightly tests** no longer depend on the clock\n" +
    "- **Release notes 2.4** waits for your wording of two entries";
  data.put("exchanges", {
    id,
    seq: Date.now(),
    text,
    status: "done",
    kind: "status",
    answer,
  });
  const by = { subject: "main", run: id };
  data.entries(
    { ...by, id: "prompt-status", role: "You", text, at },
    { ...by, id: "ack-status", role: "Console", text: answer, at: at + 4000 },
  );
}

// A question comes from the fixture client. Give it a text of its own.

const cache = "Offline cache limit";
const reader = join(f.dir, "work/reader");
mkdirSync(reader, { recursive: true });
const { subjectId } = await f.api("projects/create", {
  cwd: reader,
  title: cache,
  text: "Review with choices",
});
const asked = await f.until((s) =>
  s.inbox.some((i) => i.questionId && i.subject === subjectId),
);
projects[subjectId] = [cache, "reader", "claude"];
{
  const ask = "Give the offline cache of reader a limit of 500 MB";
  const at = start - 30 * min;
  const run = asked.runs.find((r) => r.subject === subjectId).id;
  const words = [
    ["Review with choices", ask],
    [
      "Review complete.\\n\\n" + "All checks passed. ".repeat(24).trim(),
      "The limit and the cleanup work, with 11 new tests. One decision is left.",
    ],
    ["Which target?\\nSelect one.", "The cache is full. What should go first?"],
    ["Library", "What was not opened for the longest time"],
    ["Terminal", "The largest files"],
    ["Worker", "Let the reader choose"],
  ];
  data.write((db) => {
    const mine = "%" + subjectId + "%";
    for (const table of ["entries", "runs", "inbox"])
      for (const [from, to] of words)
        db.prepare(
          `UPDATE ${table} SET body=replace(body,?,?) WHERE body LIKE ?`,
        ).run(from, to, mine);
    db.prepare(
      `UPDATE entries SET body=json_set(body,'$.at',?+rowid)
      WHERE json_extract(body,'$.subject')=?`,
    ).run(at, subjectId);
    db.prepare(
      "UPDATE runs SET body=json_set(body,'$.started',?) WHERE id=?",
    ).run(at, run);
    db.prepare(
      `UPDATE subjects SET body=json_set(body,'$.appearance',
      json('{"icon":"book","color":"amber"}')) WHERE id=?`,
    ).run(subjectId);
  });
  const id = "reader-exchange";
  const answer = `Dispatched · ${cache} · Press Enter to view`;
  data.put("exchanges", {
    id,
    seq: Date.now(),
    text: ask,
    status: "done",
    kind: "dispatch",
    subject: subjectId,
    run,
    answer,
  });
  const by = { subject: "main", run: id };
  data.entries(
    { ...by, id: "prompt-reader", role: "You", text: ask, at },
    { ...by, id: "ack-reader", role: "Console", text: answer, at: at + 1 },
  );
}
dispatched(
  "gallery",
  9,
  "photo-gallery takes four seconds to open. Get it below one, in parallel if you can",
);
dispatched(
  "pay",
  5,
  "Check that payments survives a callback that arrives twice or out of order",
);
data.write((db) => {
  const text = "Three tests depended on the clock. They now wait for an event.";
  const id = "reply-nightly-run";
  db.prepare("INSERT INTO inbox VALUES(?,?,?)").run(
    id,
    id,
    JSON.stringify({
      id,
      source: id,
      subject: "nightly",
      kind: "unread",
      text,
      at: start - 74 * min,
    }),
  );
});

// Running work and quotas need a real client. Add them to each snapshot.

const base = { attempt: "one", status: "running", cancel: false };
const working = (now, { completed, tool, label, latest, ...rest }) => ({
  operations: 1,
  completed,
  failed: 0,
  current: { tool, label, at: now - 4000 },
  latest: latest && { seq: 41, kind: "progress", text: latest, at: now - 9000 },
  lastActivityAt: now - 4000,
  lastProgressAt: now - 9000,
  timing: { requests: completed, modelMs: 161_000, toolMs: 78_000 },
  ...rest,
});
function running() {
  const now = Date.now();
  const watch = { attempt: "one", quietThreshold: now + 10 * min };
  const job = (id, name, text, rest) => ({
    ...base,
    id,
    subject: "gallery",
    parent: runs.gallery,
    text,
    member: { name, revision: 0, after: [], resources: [] },
    category: "code",
    executor: "worker",
    complexity: "standard",
    supervision: watch,
    started: start - 7 * min,
    ...rest,
  });
  const jobs = ["gallery-images", "gallery-list", "gallery-check"];
  return [
    {
      ...base,
      id: runs.pay,
      subject: "pay",
      architect: "claude",
      canInterrupt: true,
      started: start - 5 * min,
      text: "Check payments for repeated and late callbacks",
      supervision: watch,
      activity: working(now, {
        completed: 31,
        tool: "bash",
        label: "Running node --test tests/callback.test.ts",
        latest:
          "A **repeated** callback is recorded once. **Next**: one that arrives out of order",
        subagents: {
          items: [
            {
              slot: 1,
              title: "Repeated callbacks",
              status: "running",
              step: "command",
              action: "node --test",
              role: "worker",
              tools: 14,
              tokens: 32_410,
              at: now,
            },
            {
              slot: 2,
              title: "Callbacks out of order",
              status: "running",
              step: "read",
              role: "explore",
              tools: 6,
              tokens: 18_230,
              at: now,
            },
          ],
        },
      }),
    },
    {
      ...base,
      id: runs.gallery,
      subject: "gallery",
      architect: "codex",
      status: "delegated",
      started: start - 9 * min,
      text: "Open the gallery in less than a second",
      group: { jobs, pending: jobs },
      child: jobs[0],
      parallel: {
        limits: { global: 3, project: 3, account: 2 },
        running: 2,
        uncertain: 0,
        queued: 1,
        quota: 0,
        reviews: 0,
        total: 3,
        peak: 2,
        consecutiveSerial: 0,
      },
      activity: {
        ...spent(2 * min, 11),
        latest: {
          seq: 12,
          kind: "progress",
          text: "Two parts run **side by side**, the measurement follows",
          at: now - 7 * min,
        },
        lastActivityAt: now - 7 * min,
      },
    },
    job(jobs[0], "Smaller previews", "Serve previews in the size they need.", {
      activity: working(now, {
        completed: 17,
        tool: "bash",
        label: "Running pnpm test previews",
      }),
    }),
    job(jobs[1], "Shorter first page", "Load the rows as they come in sight.", {
      activity: working(now, {
        completed: 8,
        tool: "edit",
        label: "Editing src/grid.ts",
      }),
    }),
    job(jobs[2], "Measure the result", "Open the gallery 50 times.", {
      status: "queued",
      attempt: undefined,
      started: undefined,
      supervision: undefined,
      category: "tests",
      member: {
        name: "Measure the result",
        revision: 0,
        after: ["Smaller previews", "Shorter first page"],
        resources: [],
        blocked: "dependencies",
      },
      dependencies: [
        { id: jobs[0], name: "Smaller previews" },
        { id: jobs[1], name: "Shorter first page" },
      ],
    }),
  ];
}
function quota() {
  const now = Date.now();
  const used = (minutes, usedPercent) => ({
    minutes,
    usedPercent,
    resetsAt: Math.floor(now / 1000) + minutes * 30,
  });
  const account = (...windows) => ({
    state: "available",
    checkedAt: now,
    windows,
  });
  return {
    claude: account(used(300, 24), used(10_080, 41)),
    codex: account(used(300, 36), used(10_080, 18)),
    executorAccounts: [
      {
        id: "worker",
        checkedAt: now,
        budgets: [
          { name: "Daily budget", unit: "USD", total: 10, remaining: 8.2 },
        ],
      },
    ],
    executorPlatforms: [{ id: "worker", phase: "healthy" }],
  };
}
function complete(state) {
  const rows = running();
  const ids = new Set(rows.map((row) => row.id));
  state.runs = [...state.runs.filter((row) => !ids.has(row.id)), ...rows];
  state.quotaEnabled = true;
  state.timeline = timeline(state);
  return state;
}

// In front of the daemon: a port for the browser and the app, and a socket.

const served = await serveExport(dir, listen);
const [host, port] = served.listen.split(":");
const front = (web) =>
  createServer(async (req, res) => {
    const json = (value) => {
      // No client learns where the fixture really is.
      const body = JSON.stringify(value).replaceAll(f.dir + "/work", home);
      res.writeHead(200, {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body),
      });
      res.end(body);
    };
    const path = new URL(req.url, "http://localhost").pathname;
    if (path === "/v1/quota") return json(quota());
    const snapshot = path === "/v1/snapshot" && req.method === "GET";
    const headers = { ...req.headers, "accept-encoding": "identity" };
    if (snapshot) delete headers["x-aeolus-text-refs"];
    const forward = request(
      {
        ...(web
          ? { host, port }
          : { socketPath: join(f.dir, "state/aeolusd.sock") }),
        path: snapshot ? path : req.url,
        method: req.method,
        headers,
      },
      async (answer) => {
        if (!snapshot || answer.statusCode !== 200) {
          res.writeHead(answer.statusCode, answer.headers);
          res.flushHeaders();
          return answer.pipe(res);
        }
        let raw = "";
        for await (const chunk of answer) raw += chunk;
        const whole = JSON.parse(raw);
        if (!web) return json(complete(whole));
        const { state, revision } = merge(undefined, whole);
        json({ revision, state: complete(state) });
      },
    );
    forward.on("error", () => res.destroy());
    res.on("close", () => forward.destroy());
    req.pipe(forward);
  });
const web = front(true);
web.on("upgrade", (req, socket) => {
  const upstream = open(Number(port), host);
  const lines = [`GET ${req.url} HTTP/1.1`];
  for (let i = 0; i < req.rawHeaders.length; i += 2)
    lines.push(req.rawHeaders[i] + ": " + req.rawHeaders[i + 1]);
  upstream.write(lines.join("\r\n") + "\r\n\r\n");
  upstream.pipe(socket).pipe(upstream);
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
});
web.listen(0, "127.0.0.1");
await once(web, "listening");
const address = "127.0.0.1:" + web.address().port;
const token = readFileSync(f.dir + "/state/web.token", "utf8").trim();
const short = mkdtempSync(join(tmpdir(), "ae-pictures-"));
const local = front(false).listen(short + "/s.sock");
await once(local, "listening");
async function end() {
  for (const server of [web, local]) {
    server.close();
    server.closeAllConnections();
  }
  served.close();
  fast.close();
  await f.close();
  rmSync(short, { recursive: true, force: true });
}

/** Store a PNG as WebP, which is much smaller. Nothing but pixels gets there. */
async function save(name, png, text) {
  for (const word of secrets)
    assert(!text.includes(word), `${name} shows ${word}`);
  writeFileSync(join(pictures, name + ".txt"), text);
  const page = await browser.newPage();
  const data = await page.evaluate(async (base64) => {
    const image = new Image();
    image.src = "data:image/png;base64," + base64;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext("2d").drawImage(image, 0, 0);
    return canvas.toDataURL("image/webp", 0.9).split(",")[1];
  }, png.toString("base64"));
  await page.close();
  writeFileSync(join(pictures, name + ".webp"), data, "base64");
  console.log("ok " + name);
}

/** Words that would tell where or by whom a picture was made. */
const secrets = [hostname(), userInfo().username, f.dir, token, address];
async function take(page, name) {
  await settled(page);
  const text = await page.evaluate(() =>
    [
      document.body.innerText,
      ...[...document.querySelectorAll("[aria-label], [title]")].map(
        (node) => node.ariaLabel + " " + node.title,
      ),
    ].join("\n"),
  );
  await save(name, await page.screenshot(), text);
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? "/usr/bin/chromium",
});
try {
  const client = async (width, height, theme) => {
    const phone = width < 800;
    const context = await browser.newContext({
      viewport: { width, height },
      colorScheme: theme,
      deviceScaleFactor: 2,
      hasTouch: phone,
      isMobile: phone,
      locale: "en-US",
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    await connect(page, address, token);
    await page.getByTestId("entries").first().waitFor();
    return page;
  };
  const terminal = await terminalPicture(browser, {
    binary: resolve("tui/target/debug/aeolus-tui"),
    socket: short + "/s.sock",
    columns: 130,
    rows: 41,
    // Go to the end, then to the draft.
    keys: ["Space", "e", "C-j"],
    shows: "Callbacks out of order",
  });
  await save("terminal", terminal.image, terminal.text);
  for (const theme of ["light", "dark"]) {
    const page = await client(1440, 970, theme);
    const latest = page.getByLabel("Jump to the latest message");
    await latest.click();
    await latest.waitFor({ state: "hidden" });
    await take(page, "browser-" + theme);
  }
  const phone = await client(390, 844, "dark");
  await phone.goto(`http://${address}/#project/shop`);
  await take(phone, "phone");
  if (mode === "serve") {
    const access = join(pictures, "serve.json");
    writeFileSync(access, JSON.stringify({ port: web.address().port, token }));
    console.log("serving");
    await Promise.race([once(process, "SIGTERM"), once(process, "SIGINT")]);
    rmSync(access);
  }
} finally {
  await browser.close();
  await end();
}
