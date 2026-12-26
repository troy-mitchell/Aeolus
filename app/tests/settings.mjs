// Operate the phone's setup, connection and settings in Chromium against a
// disposable daemon. Only an export with the address form has them, and
// access.mjs covers the sign-in of a browser. Usage from the checkout root,
// with the daemon's dependencies installed:
//   (cd app && EXPO_PUBLIC_AEOLUS_ADDRESS=1 node_modules/.bin/expo export \
//     --platform web --output-dir EXPORT)
//   CHROME_BIN=/usr/bin/chromium node app/tests/settings.mjs EXPORT SCREENSHOTS
//
// AEOLUS_TEST_TAILNET=100.64.0.1 also checks a listener without sign-in. It
// opens an unprotected daemon on that address of `tailscale0`, so set it only
// in a private network namespace. See docs/development/testing.md.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { chromium } from "playwright-core";
import { leave, reload } from "../../tests/browser-client.mjs";
import { freeAddress } from "../../tests/client-fixture.ts";
import { setup } from "../../tests/fixture.ts";
import { serveExport } from "./serve.mjs";

const [dir, screenshots] = process.argv.slice(2);
assert(dir && screenshots, "usage: settings.mjs EXPORT SCREENSHOTS");
const zh = JSON.parse(readFileSync("ui/zh-CN.json", "utf8"));
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? "/usr/bin/chromium",
});
const problems = [];
const step = (message) => console.log("ok", message);

async function open(origin, name, { width = 390, scheme = "light" } = {}) {
  const phone = width < 800;
  const context = await browser.newContext({
    viewport: { width, height: 844 },
    colorScheme: scheme,
    locale: "en-US",
    deviceScaleFactor: phone ? 2 : 1,
    hasTouch: phone,
    reducedMotion: "reduce",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("console", (message) => {
    const text = message.text();
    // Chromium reports each request that this scenario lets fail.
    if (/^Failed to load resource|^WebSocket connection to/.test(text)) return;
    if (["error", "warning"].includes(message.type()))
      problems.push(`${name}: ${text}`);
  });
  page.on("pageerror", (error) => problems.push(`${name}: ${error}`));
  const requests = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/v1/")) requests.push(r);
  });
  const item = (id) => page.getByTestId(id);
  const text = (value) => page.getByText(value, { exact: true });
  return {
    context,
    page,
    requests,
    item,
    text,
    capture: (part) =>
      page.screenshot({ path: `${screenshots}/${name}-${part}.png` }),
    gone: (locator) => locator.waitFor({ state: "detached" }),
    /** Answer one path until the returned function is called. */
    async route(path, handler) {
      const match = (url) => url.pathname === path;
      await page.route(match, handler);
      return () => page.unroute(match, handler);
    },
    async connect(address, token) {
      await page.goto(origin);
      await item("host").fill(address);
      await item("token").fill(token);
      await item("connect").click();
      await item("draft").waitFor();
    },
    async settings() {
      if (phone) await item("projects").click();
      await item("settings-link").click();
      await item("settings").waitFor();
    },
  };
}
/** Check that a message is right below its field. */
async function besideField(page, id, message) {
  const field = await page.getByTestId(id).boundingBox();
  const note = await page.getByText(message, { exact: true }).boundingBox();
  const distance = note.y - (field.y + field.height);
  assert(distance >= 0 && distance < 30, `${message}: ${distance}`);
}
const refused =
  "Use a loopback address (127.0.0.1) or a Tailscale address (100.64.0.0/10).";

async function setupScreen(served, token) {
  const origin = "http://" + served.listen;
  const [host, port] = served.listen.split(":");
  const s = await open(origin, "setup");
  const { page, item, text, requests } = s;
  const value = (id) => item(id).inputValue();
  await page.goto(origin);
  await item("connect").waitFor();
  assert.deepEqual([await value("host"), await value("port")], ["", "8769"]);
  assert.equal(await item("cancel").count(), 0);
  await s.capture("empty");

  await item("host").fill("192.168.1.5");
  await item("connect").click();
  await text(refused).waitFor();
  await besideField(page, "host", refused);
  await s.capture("address");
  await item("host").fill(host);
  await item("port").fill("0");
  await item("connect").click();
  await besideField(page, "port", "Enter a port from 1 to 65535.");
  assert.equal(await text(refused).count(), 0);
  assert.deepEqual(requests, []);
  step("a wrong address or port is explained at its field without a request");

  await item("port").fill("8769");
  for (const address of [`${origin}/`, served.listen]) {
    await item("port").fill("8769");
    await item("host").fill("");
    await item("host").pressSequentially(address);
    // A port is complete when the field is left.
    assert.deepEqual(
      [await value("host"), await value("port")],
      [address, "8769"],
    );
    await item("token").focus();
    assert.deepEqual([await value("host"), await value("port")], [host, port]);
  }
  // Return in the address leaves it too.
  await item("port").fill("8769");
  await item("host").fill(`Listener: ${origin}`);
  await item("host").press("Enter");
  assert.deepEqual([await value("host"), await value("port")], [host, port]);
  step("a URL and a host:port in the address fill both fields");

  await item("connect").click();
  await text("Enter the access token.").waitFor();
  await besideField(page, "token", "Enter the access token.");
  assert.equal(requests.length, 1);
  assert.equal(await requests[0].headerValue("authorization"), null);
  step("the listener decides whether it needs a token");

  await item("token").fill("0".repeat(64));
  await item("token").press("Enter");
  await text("Invalid access token").waitFor();
  await besideField(page, "token", "Invalid access token");
  assert.equal(await value("token"), "0".repeat(64));
  assert.equal(await item("token").getAttribute("type"), "password");
  await page.getByRole("button", { name: "Show token" }).click();
  assert.notEqual(await item("token").getAttribute("type"), "password");
  await s.capture("token");
  await page.getByRole("button", { name: "Hide token" }).click();
  assert.equal(await item("token").getAttribute("type"), "password");
  step("a refused token stays, and can be shown and hidden");

  await item("token").fill(token);
  for (const [handler, message, place] of [
    [(r) => r.abort(), "Connection failed. Check the daemon and your network."],
    [
      (r) => r.fulfill({ status: 403 }),
      "The daemon refused this address. Enter its web listener exactly.",
      "host",
    ],
    [
      (r) => r.fulfill({ body: "<!doctype html>" }),
      "No Aeolus daemon answered here. Check the address and the port.",
      "host",
    ],
  ]) {
    const restore = await s.route("/v1/snapshot", handler);
    await item("connect").click();
    await text(message).waitFor();
    if (place) await besideField(page, place, message);
    assert.equal(await value("token"), token);
    assert.equal(await item("connect").isEnabled(), true);
    await restore();
  }
  step("each other failure keeps the entries and says what to check");

  // The answer to a check that was given up must not open the console.
  const answer = Promise.withResolvers();
  const arrived = Promise.withResolvers();
  let restore = await s.route("/v1/snapshot", async (route) => {
    const response = await route.fetch({ maxRetries: 2 });
    arrived.resolve();
    await answer.promise;
    await route.fulfill({ response }).catch(() => {});
  });
  await item("connect").click();
  await text("Connecting…").waitFor();
  await arrived.promise;
  assert.equal(await item("connect").isDisabled(), true);
  assert.equal(await item("host").isEditable(), false);
  await s.capture("connecting");
  await item("cancel").click();
  await text("Connect").waitFor();
  answer.resolve();
  await page.waitForTimeout(300);
  assert.equal(await item("draft").count(), 0);
  assert.equal(await page.evaluate(() => sessionStorage.length), 0);
  assert.equal(await value("token"), token);
  await restore();
  step("a check shows its progress and can be given up");

  await item("token").fill("");
  await page.evaluate((t) => navigator.clipboard.writeText(t), token + "\n");
  await item("token").focus();
  await page.keyboard.press("Control+V");
  await page.keyboard.press("Enter");
  await item("draft").waitFor();
  assert(!page.url().includes(token));
  assert(requests.every((r) => !r.url().includes(token)));
  step("a pasted token connects");

  // The next start finds the saved connection.
  restore = await s.route("/v1/snapshot", (r) => r.abort());
  await reload(page);
  await item("edit").click();
  assert.deepEqual([await value("host"), await value("port")], [host, port]);
  assert.equal(await value("token"), "");
  await s.capture("saved");
  await item("cancel").click();
  await item("edit").waitFor();
  await restore();
  await item("draft").waitFor();
  step("the setup leads back to a saved connection");

  restore = await s.route("/v1/snapshot", (r) => r.fulfill({ status: 401 }));
  await reload(page);
  await text("Invalid access token").waitFor();
  assert.deepEqual([await value("host"), await value("port")], [host, port]);
  assert.equal(await item("cancel").count(), 0);
  await restore();
  step("a refused saved token opens the setup with its address");
  await s.context.close();
}

async function connection(served, token, f) {
  const origin = "http://" + served.listen;
  const s = await open(origin, "connection");
  const { page, item, text } = s;
  const saved = () =>
    page.evaluate(() => sessionStorage.getItem("aeolus.connections"));
  await s.connect(served.listen, token);
  await item("draft").fill("Kept draft");
  await s.settings();
  await text(served.listen).waitFor();
  assert.equal(await item("connection-state").innerText(), "Connected");
  const before = await saved();

  await item("edit-connection").click();
  await item("token").scrollIntoViewIfNeeded();
  await s.capture("edit");
  await item("token").fill("1".repeat(64));
  // Another tab of the settings does not throw the entries away.
  await item("tab-about").click();
  await item("token").waitFor({ state: "hidden" });
  await item("tab-general").click();
  assert.equal(await item("token").inputValue(), "1".repeat(64));
  await item("connect").click();
  await text("Invalid access token").waitFor();
  await text("The saved connection stays in use.").waitFor();
  await item("connect").scrollIntoViewIfNeeded();
  await s.capture("refused");
  assert.equal(await saved(), before);
  assert.equal(await item("connection-state").innerText(), "Connected");
  await item("cancel").click();
  await s.gone(item("token"));

  // Leaving during a check ends it, and the working connection goes on.
  const answer = Promise.withResolvers();
  const restore = await s.route("/v1/snapshot", async (route) => {
    const response = await route.fetch({ maxRetries: 2 });
    await answer.promise;
    await route.fulfill({ response }).catch(() => {});
  });
  await item("edit-connection").click();
  await item("token").fill(token);
  await item("connect").click();
  await text("Connecting…").waitFor();
  await item("back").click();
  await item("draft").waitFor();
  await s.settings();
  answer.resolve();
  await page.waitForTimeout(300);
  await restore();
  assert.equal(await item("settings").count(), 1);
  await f.api("mainstage/send", { text: "Still connected" });
  await item("back").click();
  await text("Still connected").waitFor();
  step("a failed or abandoned edit keeps the working connection");

  await s.settings();
  await item("edit-connection").click();
  await item("token").fill(token);
  await item("connect").click();
  await item("draft").waitFor();
  assert.equal(await item("draft").inputValue(), "Kept draft");
  step("a confirmed edit opens the console with its drafts");

  await s.settings();
  await item("sign-out").click();
  await s.capture("sign-out");
  await item("dismiss").click();
  await s.gone(item("confirm"));
  assert.equal(await saved(), before);
  await item("sign-out").click();
  await item("confirm").click();
  await item("host").waitFor();
  assert.equal(await saved(), null);
  assert.equal(await item("cancel").count(), 0);
  await s.connect(served.listen, token);
  assert.equal(await item("draft").inputValue(), "Kept draft");
  step("signing out asks first, forgets the token and keeps drafts");
  await s.context.close();
}

async function settings(served, listen, token, f, names) {
  const { name, width, scheme, chinese } = names;
  const origin = "http://" + served.listen;
  const s = await open(origin, name, { width, scheme });
  const { page, item, text, requests } = s;
  const tr = (key) => (chinese ? zh[key] : key);
  // Another browser that stays signed in.
  const remember = await fetch(`http://${listen}/v1/web/devices`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      Origin: "http://" + listen,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ action: "remember" }),
  });
  const device = (await remember.json()).proof.split(".")[1];
  const devices = async () => {
    const answer = await fetch(`http://${listen}/v1/web/devices`, {
      headers: { Authorization: "Bearer " + token },
    });
    return (await answer.json()).devices.map((d) => d.id);
  };
  let report = await s.route("/v1/environment", (r) => r.abort());
  await s.connect(served.listen, token);
  await s.settings();

  const checked = (id) => item(id).getAttribute("aria-checked");
  assert.equal(await checked("theme-system"), "true");
  await item(chinese ? "language-zh-CN" : "language-en").click();
  await text(tr("Appearance")).waitFor();
  await item("manage-devices").waitFor();
  await s.capture("general");
  // Three equal pictures beside each other, each with its name on one line.
  const themes = ["theme-light", "theme-dark", "theme-system"];
  const pictures = await Promise.all(
    themes.map(async (id) => {
      const { x, y, width } = await item(id).boundingBox();
      const { height } = await item(id).locator("[dir=auto]").boundingBox();
      return { x, y, width, height };
    }),
  );
  const near = (a, b) => assert(Math.abs(a - b) < 1, `${a} and ${b}`);
  for (const [i, { x, y, width, height }] of pictures.entries()) {
    near(y, pictures[0].y);
    near(width, pictures[0].width);
    near(height, 21);
    if (i) assert(x > pictures[i - 1].x + width);
  }
  // Signing out looks different and is not beside what is pressed more often.
  const [edit, out] = await Promise.all(
    ["edit-connection", "sign-out"].map((id) => item(id).boundingBox()),
  );
  near(edit.x, out.x);
  near(edit.width, out.width);
  assert(out.y >= edit.y + edit.height && out.height >= 44);
  assert(edit.height >= 44);
  assert.equal(await item("revoke-" + device).count(), 0);
  const ink = (id) =>
    item(id)
      .locator("[dir=auto]")
      .first()
      .evaluate((node) => getComputedStyle(node).color);
  const neutral = await ink("edit-connection");
  assert.notEqual(await ink("sign-out"), neutral);
  const ground = () =>
    page.evaluate(() => {
      const [x, y] = [innerWidth / 2, innerHeight - 2];
      for (let n = document.elementFromPoint(x, y); n; n = n.parentElement) {
        const color = getComputedStyle(n).backgroundColor;
        if (color !== "rgba(0, 0, 0, 0)") return color;
      }
    });
  const [night, day] = ["rgb(3, 3, 5)", "rgb(242, 242, 246)"];
  const chosen = async (id, color) => {
    assert.deepEqual(
      await Promise.all(themes.map(checked)),
      themes.map((theme) => String(theme === id)),
    );
    assert.equal(await item(id).locator("svg").count(), 1);
    // The page hears of the system's change a moment later.
    for (let i = 0; i < 40 && (await ground()) !== color; i++)
      await page.waitForTimeout(25);
    assert.equal(await ground(), color);
  };
  for (const [id, color] of [
    ["theme-dark", night],
    ["theme-light", day],
  ]) {
    await item(id).click();
    await chosen(id, color);
  }
  // They are one group for the keyboard, too.
  await page.keyboard.press("ArrowLeft");
  for (const [colorScheme, color] of [
    ["dark", night],
    ["light", day],
    [scheme, scheme === "dark" ? night : day],
  ]) {
    await page.emulateMedia({ colorScheme });
    await chosen("theme-system", color);
  }
  step(`${name}: appearance and language take effect at once`);

  await item("manage-devices").click();
  await item("revoke-" + device).waitFor();
  assert.notEqual(await ink("revoke-" + device), neutral);
  await item("refresh-devices").click();
  await s.capture("devices");
  await item("close").click();
  await s.gone(item("close"));
  assert.equal(await item("manage-devices").count(), 1);
  await item("manage-devices").click();

  // The answer to the first revocation is lost after the daemon acted.
  const lost = await s.route("/v1/web/devices", async (route) => {
    if (route.request().method() === "GET") return route.continue();
    await route.fetch({ maxRetries: 2 });
    await route.abort();
  });
  const revokes = () =>
    requests.filter((r) => r.method() === "POST").map((r) => r.postDataJSON());
  await item("revoke-" + device).click();
  await text(tr("Revoke access for this device?")).waitFor();
  await s.capture("revoke");
  await item("dismiss").click();
  await s.gone(item("confirm"));
  assert.deepEqual(revokes(), []);
  await item("revoke-" + device).click();
  await item("confirm").click();
  await text(tr("Retry")).waitFor();
  await text(tr("Not confirmed. This device may still have access.")).waitFor();
  await item("revoke-" + device).scrollIntoViewIfNeeded();
  await s.capture("unconfirmed");
  await lost();
  await item("revoke-" + device).click();
  await item("confirm").click();
  await s.gone(item("device-" + device));
  assert.equal(await text(tr("Remembered devices")).count(), 0);
  assert.deepEqual(revokes(), Array(2).fill({ action: "revoke", id: device }));
  assert(!(await devices()).includes(device));
  step(`${name}: a device is revoked after a question, also on a retry`);

  await item("tab-environment").click();
  await text(tr("Checks unavailable")).waitFor();
  await report();
  let reads = 0;
  report = await s.route("/v1/environment", (route) => {
    reads += 1;
    return route.fulfill({
      json: {
        ready: false,
        checks: [
          { id: "fast", level: "ok" },
          ...(reads > 1 ? [{ id: "architect.verified", level: "ok" }] : []),
          { id: "architect.claude", level: "ok" },
          { id: "architect.codex", level: "warning", issue: "missing" },
          {
            id: "delegation",
            level: "required",
            issue: "invalid",
            action: "Run aeolus setup and choose an executor",
          },
        ],
      },
    });
  });
  // A successful read stays visible, with a warning, if the next one fails.
  await item("refresh-checks").click();
  await text(tr("Setup required")).waitFor();
  await text(tr("Routing and architects")).waitFor();
  await text(tr("Workspace")).waitFor();
  const fail = await s.route("/v1/environment", (r) => r.abort());
  await item("refresh-checks").click();
  await text(tr("Refresh failed · last snapshot")).waitFor();
  await text("Run aeolus setup and choose an executor").waitFor();
  await fail();
  // Every reconnect reads the checks again.
  assert.equal(reads, 1);
  await f.restart(() => {});
  await page.getByText(/ · verified$/).waitFor({ timeout: 20000 });
  assert(reads > 1);
  await text(tr("Setup required")).waitFor({ timeout: 20000 });
  await text("Run aeolus setup and choose an executor").waitFor();
  await page
    .getByRole("tab", {
      name: tr("Environment") + " · " + tr("Setup required"),
    })
    .waitFor();
  await s.gone(text(tr("Refresh failed · last snapshot")));
  await s.capture("environment");
  step(`${name}: the checks return after a reconnect and mark their tab`);

  await item("tab-about").click();
  const { version } = await (
    await fetch(`http://${listen}/v1/health`, {
      headers: { Authorization: "Bearer " + token },
    })
  ).json();
  await text(version).waitFor();
  await s.capture("about");
  const visited = [];
  await s.context.route("https://github.com/**", (route) => {
    visited.push(route.request().url());
    return route.fulfill({ body: "" });
  });
  const popup = s.context.waitForEvent("page");
  await item("source").click();
  await (await popup).waitForLoadState();
  await (await popup).close();
  assert.match(visited[0], /^https:\/\/github\.com\/troy-mitchell\/Aeolus/);

  const files = [];
  s.page.on("request", (request) => {
    if (/license/.test(request.url())) files.push(request.allHeaders());
  });
  const restore = await s.route("/license", (route) =>
    route.fulfill({ status: 404 }),
  );
  await item("license").click();
  await text(tr("unavailable")).waitFor();
  await item("close").click();
  await s.gone(item("close"));
  await restore();
  for (const [id, start] of [
    // The file breaks the line within this sentence.
    ["license", "a free, copyleft license for software and other kinds of"],
    ["icons", "Lucide Icons and Contributors"],
  ]) {
    await item(id).click();
    await item("license-text").waitFor();
    const shown = await item("license-text").innerText();
    assert(shown.includes(start));
    if (id === "license") {
      const words = (value) => value.trim().replace(/\s+/g, " ");
      assert.equal(words(shown), words(readFileSync("LICENSE", "utf8")));
    }
    await s.capture(id);
    await item("close").click();
    await s.gone(item("close"));
  }
  // They are public, so the token stays out.
  assert.equal(files.length, 3);
  for (const headers of await Promise.all(files))
    assert.equal(headers.authorization, undefined);
  step(`${name}: about names the daemon, its source and the licenses`);
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth),
    width,
  );
  await s.context.close();
}

async function withoutToken(host) {
  const others = Object.keys(networkInterfaces()).filter(
    (name) => name !== "lo" && name !== "tailscale0",
  );
  assert.deepEqual(others, [], "Not a private network namespace");
  const listen = host + ":8769";
  const f = await setup(
    {
      web: { enabled: true, listen },
      architect: { adapter: "claude", enabled: ["claude"] },
    },
    { ...process.env, AEOLUS_TRUST_TAILSCALE: listen },
  );
  const served = await serveExport(dir, listen);
  try {
    const s = await open("http://" + served.listen, "tokenless");
    await s.connect(served.listen, "");
    await f.api("mainstage/send", { text: "Through the open stream" });
    await s.text("Through the open stream").waitFor();
    await s.page.reload();
    await s.item("draft").waitFor();
    await s.settings();
    await s.item("tab-about").click();
    await s.text("Git commit").waitFor();
    assert.equal(await s.text("Device list unavailable").count(), 0);
    for (const r of s.requests)
      assert.equal(await r.headerValue("authorization"), null);
    step("a listener without sign-in needs no token, also after a restart");
    await s.context.close();
  } finally {
    served.close();
    await f.close();
  }
}

const listen = await freeAddress();
// The console asks for usage. Only the fixture's client may answer.
const f = await setup({
  web: { enabled: true, listen },
  architect: { adapter: "claude", enabled: ["claude"] },
});
const served = await serveExport(dir, listen);
try {
  const token = readFileSync(f.dir + "/state/web.token", "utf8").trim();
  await setupScreen(served, token);
  await connection(served, token, f);
  for (const names of [
    { name: "phone", width: 390, scheme: "light" },
    { name: "phone-dark", width: 390, scheme: "dark", chinese: true },
    { name: "desktop", width: 1360, scheme: "light" },
  ])
    await settings(served, listen, token, f, names);
  if (process.env.AEOLUS_TEST_TAILNET)
    await withoutToken(process.env.AEOLUS_TEST_TAILNET);
  assert.deepEqual(problems, []);
  console.log("ok no violation, warning or error");
} finally {
  await leave(browser);
  served.close();
  await f.close();
}
