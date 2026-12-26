// Sign in to the browser client, stay signed in and sign out, in Chromium
// against a disposable daemon through the app's web export. Usage from the
// checkout root, with the daemon's dependencies installed:
//   (cd app && node_modules/.bin/expo export --platform web --output-dir DIR)
//   CHROME_BIN=/usr/bin/chromium node app/tests/access.mjs DIR SCREENSHOTS
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { enter, leave, reload, settled } from "../../tests/browser-client.mjs";
import { freeAddress } from "../../tests/client-fixture.ts";
import { setup } from "../../tests/fixture.ts";
import { database, long } from "./conversation-data.mjs";
import { serveExport } from "./serve.mjs";

const [dir, screenshots] = process.argv.slice(2);
assert(dir && screenshots, "usage: access.mjs EXPORT SCREENSHOTS");
// An address of a private network. Browsers trust it less than loopback.
const tailnet = "100.64.0.1";
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? "/usr/bin/chromium",
  args: [`--host-resolver-rules=MAP ${tailnet} 127.0.0.1`],
});
const zh = JSON.parse(readFileSync("ui/zh-CN.json", "utf8"));
const problems = [];
const step = (message) => console.log("ok", message);
const unreachable = "Connection failed. Check the daemon and your network.";
const lost = "Device access expired or was revoked. Enter your access token.";
const mine = "aeolus.draft.main";
/** The messages to the console that nobody has confirmed. */
const unsent = async (values) =>
  Object.entries(await values).flatMap(([key, value]) => {
    const [, id] = key.split("aeolus.message.main.");
    return id ? [[id, JSON.parse(value).body.text]] : [];
  });

/** One browser profile. Its tabs share everything but the session storage. */
async function profile(name, options = {}) {
  const { width = 390, scheme = "light", ...rest } = options;
  const context = await browser.newContext({
    viewport: { width, height: 844 },
    colorScheme: scheme,
    locale: "en-US",
    reducedMotion: "reduce",
    ...rest,
  });
  // A form that was on the screen for one frame counts too.
  await context.addInitScript(() => {
    window.showedForm = false;
    const look = () => {
      const field = document.querySelector("[data-testid=token]");
      if (field?.getClientRects().length) window.showedForm = true;
    };
    new MutationObserver(look).observe(document, {
      attributes: true,
      childList: true,
      subtree: true,
    });
  });
  async function tab(served, path = "/") {
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on("console", (message) => {
      const text = message.text();
      // Chromium reports each request that a scenario lets fail.
      if (/^Failed to load resource|^WebSocket connection to/.test(text))
        return;
      if (["error", "warning"].includes(message.type()))
        problems.push(`${name}: ${text}`);
    });
    page.on("pageerror", (error) => problems.push(`${name}: ${error}`));
    const requests = [];
    const sockets = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname.startsWith("/v1/")) requests.push(r);
    });
    page.on("websocket", (ws) => sockets.push(ws));
    const item = (id) => page.getByTestId(id);
    const text = (value) => page.getByText(value, { exact: true });
    const read = (area) => page.evaluate((area) => ({ ...window[area] }), area);
    const t = {
      context,
      page,
      requests,
      sockets,
      item,
      text,
      session: () => read("sessionStorage"),
      /** Without what a tab with the token keeps of its reader. */
      async signedIn() {
        const { "aeolus.places": _, ...rest } = await t.session();
        return rest;
      },
      local: () => read("localStorage"),
      showedForm: () => page.evaluate(() => window.showedForm),
      snapshots: () => requests.filter((r) => /\/snapshot/.test(r.url())),
      /** How many snapshots the page has read when it stops reading. */
      async quiet() {
        for (let before = -1; before !== t.snapshots().length;) {
          before = t.snapshots().length;
          await page.waitForTimeout(600);
        }
        return t.snapshots().length;
      },
      capture: (part) =>
        page.screenshot({ path: `${screenshots}/${name}-${part}.png` }),
      async signIn(token, remember = false) {
        await item("token").fill(token);
        assert.equal(
          await item("remember-device").getAttribute("aria-checked"),
          "false",
        );
        if (remember) await item("remember-device").click();
        await item("connect").click();
      },
      async settings() {
        if (width < 800) await item("projects").click();
        await item("settings-link").click();
        await item("connection-state").waitFor();
      },
      /** The form after an earlier session, ready for typing. */
      async form(message) {
        await item("connect").waitFor();
        if (message) await text(message).waitFor();
        await page.waitForFunction(
          () => document.activeElement?.dataset.testid === "token",
        );
        assert.equal(await item("token").inputValue(), "");
      },
      /** Let the page answer one kind of request until it returns undefined. */
      async route(path, handler) {
        const match = (url) => url.pathname === path;
        await page.route(match, handler);
        return () => page.unroute(match, handler);
      },
    };
    await page.goto(`http://${served.listen}${path}`, { waitUntil: "commit" });
    return t;
  }
  return { context, tab };
}

/** Every step from the first page to a workspace that has gone quiet. */
async function signIn(served, token) {
  const { context, tab } = await profile("access");
  const s = await tab(served);
  const { page, item, text } = s;
  await item("connect").waitFor();
  // What a password manager expects. A user sees the token only.
  assert.deepEqual(
    await page
      .locator("form input")
      .evaluateAll((all) =>
        all.map((i) => [i.type, i.autocomplete, i.checkVisibility()]),
      ),
    [
      ["text", "username", false],
      ["password", "current-password", true],
    ],
  );
  assert.equal(await page.locator("input").count(), 2);
  await item("token").fill("example");
  await item("show-token").click();
  assert.equal(await item("token").evaluate((input) => input.type), "text");
  await item("show-token").click();
  assert.equal(await item("token").getAttribute("type"), "password");
  await item("token").fill("");
  const remember = item("remember-device");
  assert.equal(await remember.getAttribute("role"), "switch");
  for (const checked of ["true", "false"]) {
    await remember.press("Space");
    assert.equal(await remember.getAttribute("aria-checked"), checked);
  }
  await item("connect").click();
  await text("Enter the access token.").waitFor();
  assert.deepEqual(s.requests, []);
  await s.capture("form");
  step("the form asks for the token only, and needs one");

  const arrived = Promise.withResolvers();
  const headers = Promise.withResolvers();
  const body = Promise.withResolvers();
  const release = await s.route("/v1/snapshot", async (route) => {
    arrived.resolve();
    await headers.promise;
    await route.continue();
  });
  served.beforeBody = (url) => /snapshot/.test(url) && body.promise;
  await s.signIn(token);
  await arrived.promise;
  await text("Connecting…").waitFor();
  assert.equal(await item("connect").isDisabled(), true);
  assert.equal(await item("token").inputValue(), "");
  assert.equal(await item("token").isEditable(), false);
  await item("token").press("Enter");
  await s.capture("connecting");
  headers.resolve();
  await text("Loading conversations…").waitFor();
  assert.equal(await item("connect").count(), 0);
  await s.capture("loading");
  assert.deepEqual(await s.session(), {}, "Nothing is saved before it works");
  body.resolve();
  await item("draft").waitFor();
  served.beforeBody = undefined;
  await release();
  // The first heartbeat repeats the known sequence.
  assert.equal(await s.quiet(), 1);
  assert.deepEqual(await s.signedIn(), { "aeolus.token": token });
  assert.deepEqual(await s.local(), {});
  assert.equal(page.url(), `http://${served.listen}/`);
  assert(s.requests.every((r) => !r.url().includes(token)));
  step("one press signs in, says how far it is and reads one snapshot");

  const show = (visible) =>
    page.evaluate((hidden) => {
      Object.defineProperty(document, "hidden", {
        value: hidden,
        configurable: true,
      });
      Object.defineProperty(document, "visibilityState", {
        value: hidden ? "hidden" : "visible",
        configurable: true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    }, !visible);
  await show(false);
  assert.equal(await s.quiet(), 1);
  await f.api("mainstage/send", { text: "Sent while hidden" });
  await text("Sent while hidden").waitFor({ state: "attached" });
  // The fixture has no model for the answer.
  await page
    .getByText(/^Error: /)
    .first()
    .waitFor({ state: "attached" });
  const reads = await s.quiet();
  await show(true);
  assert.equal(await s.quiet(), reads + 1);
  assert.deepEqual(
    s.sockets.map((ws) => ws.isClosed()),
    [false],
  );
  step("a hidden tab stays current and reads once on its return");
  await context.close();
}

/** A tab that was signed in, in front of a daemon that does not answer. */
async function restore(served, token) {
  const { context, tab } = await profile("restore");
  const s = await tab(served);
  const { page, item, text } = s;
  await item("connect").waitFor();
  await s.signIn(token);
  await item("draft").waitFor();
  let answer = (route) => route.fulfill({ status: 503 });
  const release = await s.route("/v1/snapshot", (route) => answer(route));
  await reload(page);
  await item("retry").waitFor();
  await text(unreachable).waitFor();
  await s.capture("failed");
  for (const reply of [
    { status: 302, headers: { location: "/v1/snapshot" } },
    { status: 403 },
    { body: "<!doctype html>" },
    { json: { ok: true } },
  ]) {
    answer = (route) => route.fulfill(reply);
    s.requests.length = 0;
    // A refused redirect has no response.
    const read = page.waitForRequest(/snapshot/);
    await item("retry").click();
    await read;
    await item("retry").waitFor();
    await text(unreachable).waitFor();
    // The connection of an app would try again after two seconds.
    if (reply.json) await page.waitForTimeout(2300);
    assert.equal(s.snapshots().length, 1, JSON.stringify(reply));
  }
  assert.equal(await s.showedForm(), false);
  assert.deepEqual(await s.signedIn(), { "aeolus.token": token });
  step("a daemon that does not answer costs no credential and no form");

  await release();
  await item("retry").click();
  await item("draft").waitFor();
  await reload(page);
  await item("draft").waitFor();
  assert.equal(await s.showedForm(), false);
  await f.restart(async () => {
    await text("Offline").waitFor();
    await item("draft").waitFor();
    await item("offline-banner").waitFor();
    const read = page.waitForRequest((r) => r.url().includes("/v1/snapshot"));
    await item("reconnect").click();
    assert.equal((await read).method(), "GET");
    await item("draft").waitFor();
  });
  await text("Connected").waitFor({ timeout: 20000 });
  await item("offline-banner").waitFor({ state: "detached" });
  assert.equal(await s.showedForm(), false);
  step("a restored tab and a restarted daemon never show the form");

  await page.evaluate(() => sessionStorage.setItem("aeolus.token", "invalid"));
  await page.reload();
  await s.form("Invalid access token");
  assert.deepEqual(await s.session(), {});
  const refusal = page.waitForResponse((r) => r.status() === 401);
  await s.signIn("bad token");
  await refusal;
  await s.form("Invalid access token");
  await s.capture("invalid");
  // The network fails for a token that was only typed.
  const broken = await s.route("/v1/snapshot", (route) => route.abort());
  await s.signIn(token);
  await text(unreachable).waitFor();
  assert.deepEqual(await s.session(), {});
  await broken();
  await item("retry").click();
  await item("draft").waitFor();
  assert.deepEqual(await s.signedIn(), { "aeolus.token": token });
  step("only a refusal asks for the token again");

  await page.clock.install();
  const stalled = await s.route("/v1/snapshot", () => {});
  await reload(page);
  await text("Connecting…").waitFor();
  // The clock also runs by itself. Leave a slow machine two seconds.
  await page.clock.fastForward(14000);
  assert.equal(await item("retry").count(), 0);
  await page.clock.fastForward(2000);
  await text("Connection timed out. Try again.").waitFor();
  await stalled();
  await item("other-token").click();
  await s.form();
  assert.deepEqual(await s.session(), {});
  step("a stalled start ends, and another token replaces the saved one");
  await context.close();
}

/** Keys that the page before this one wrote, as its web/access.js did. */
async function existing(served, token) {
  const remember = async () => {
    const answer = await fetch(`http://${listen}/v1/web/devices`, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        Origin: "http://" + listen,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "remember" }),
    });
    const [name, value] = answer.headers.get("set-cookie").split(/[=;]/);
    return { proof: (await answer.json()).proof, name, value };
  };
  const draft = JSON.stringify({ text: "Unsent before the update" });
  for (const device of [false, true]) {
    const { context, tab } = await profile("existing-" + device, {
      width: 1360,
      scheme: "light",
    });
    const local = { "aeolus.theme": "dark", "aeolus.language": "zh-CN" };
    const session = { "aeolus.draft.main": draft };
    if (device) {
      const { proof, name, value } = await remember();
      local["aeolus.device"] = proof;
      await context.addCookies([
        {
          name,
          value,
          domain: "127.0.0.1",
          path: "/v1",
          httpOnly: true,
          sameSite: "Strict",
        },
      ]);
    } else session["aeolus.token"] = token;
    await context.addInitScript(
      ([local, session]) => {
        Object.assign(localStorage, local);
        if (!sessionStorage.length) Object.assign(sessionStorage, session);
      },
      [local, session],
    );
    const s = await tab(served);
    await s.item("draft").waitFor();
    assert.equal(await s.showedForm(), false);
    assert.equal(
      await s.item("draft").inputValue(),
      "Unsent before the update",
    );
    assert.deepEqual(
      await s.page.evaluate(() => {
        const { lang, dataset } = document.documentElement;
        return [lang, dataset.theme];
      }),
      ["zh-CN", "dark"],
    );
    await s.text(zh["Connected"]).waitFor();
    await s.settings();
    await s.capture("settings");
    assert.equal(
      await s.item("theme-dark").getAttribute("aria-checked"),
      "true",
    );
    await context.close();
  }
  step("a session, a draft and preferences of the earlier page stay in use");
}

/** Remembered browsers, their tabs and everything that ends their access. */
async function devices(served, token) {
  const grants = async () => {
    const answer = await fetch(`http://${listen}/v1/web/devices`, {
      headers: { Authorization: "Bearer " + token },
    });
    return (await answer.json()).devices.map((d) => d.id);
  };
  const before = await grants();
  const added = async () =>
    (await grants()).filter((id) => !before.includes(id));
  let p = await profile("remembered");
  const first = await p.tab(served);
  await first.item("connect").waitFor();
  await first.signIn(token, true);
  await first.item("draft").waitFor();
  assert.deepEqual(await first.session(), {});
  assert.equal(
    await first.page.evaluate(() => document.cookie.includes("aeolus_")),
    false,
  );
  const saved = await p.context.storageState();
  assert.equal(JSON.stringify(saved).includes(token), false);
  const cookie = saved.cookies.find((c) => c.name.startsWith("aeolus_"));
  assert(
    cookie?.httpOnly && cookie.sameSite === "Strict" && cookie.path === "/v1",
  );
  assert.equal((await added()).length, 1);
  await p.context.close();
  step("a remembered browser keeps a device proof and never the token");

  p = await profile("remembered", { storageState: saved });
  const next = await p.tab(served);
  const peer = await p.tab(served);
  for (const s of [next, peer]) {
    await s.item("draft").waitFor();
    assert.equal(await s.showedForm(), false);
  }
  await next.item("draft").fill("Draft of this tab");
  await next.settings();
  await next.text("Remembered").waitFor();
  await next.item("manage-devices").click();
  await next.page.getByText(/^This browser · /).waitFor();
  assert.equal(await next.page.getByTestId(/^revoke-/).count(), 0);
  await next.capture("settings");
  await next.item("close").click();
  await next.item("close").waitFor({ state: "detached" });
  // The other tab asks something. Its question must not cover the form.
  await peer.item("draft").fill("Later");
  await peer.settings();
  await peer.item("sign-out").click();
  await peer.item("confirm").waitFor();
  await next.item("sign-out").click();
  await next.item("confirm").click();
  for (const s of [next, peer]) {
    await s.item("confirm").waitFor({ state: "detached" });
    await s.form();
    assert.deepEqual(await s.session(), {});
    assert.deepEqual(await s.local(), {});
  }
  // A closed browser does not wait for the daemon's answer.
  while ((await added()).length)
    await new Promise((done) => setTimeout(done, 20));
  step("a new tab needs no form, and signing out ends every tab");

  // The answer to the revocation is lost.
  await next.signIn(token, true);
  await next.item("draft").waitFor();
  await peer.page.reload();
  await peer.item("draft").waitFor();
  await next.settings();
  const cut = await next.route("/v1/web/devices", (route) =>
    route.request().method() === "POST" ? route.abort() : route.continue(),
  );
  await next.item("sign-out").click();
  await next.item("confirm").click();
  await next.form(
    "Signed out here. Device revocation was not confirmed. Check Settings after reconnecting.",
  );
  await next.capture("unconfirmed");
  assert.deepEqual(await next.local(), {});
  // The daemon still accepts the device, so only this browser ends the tab.
  await peer.form();
  assert.deepEqual(await peer.session(), {});
  assert.equal((await added()).length, 1);
  await cut();
  step("an unconfirmed revocation is never shown as a success");

  await next.signIn(token, true);
  await next.item("draft").waitFor();
  await peer.page.reload();
  await peer.item("draft").waitFor();
  const master = await (await profile("master", { width: 1360 })).tab(served);
  await master.item("connect").waitFor();
  await master.signIn(token);
  await master.item("draft").waitFor();
  await master.settings();
  await master.text("Signed in until this tab closes").waitFor();
  // Whoever is locked out leaves nothing on the device.
  await peer.item("draft").fill("On a lost device");
  // Another tab sees it a moment later.
  await next.page.waitForFunction((key) => localStorage.getItem(key), mine);
  const current = (await next.local())["aeolus.device"].split(".")[1];
  await master.item("manage-devices").click();
  const revoke = master.item("revoke-" + current);
  await revoke.click();
  await master.item("dismiss").click();
  await master.item("confirm").waitFor({ state: "detached" });
  assert((await added()).includes(current));
  const dropped = await master.route("/v1/web/devices", async (route) => {
    if (route.request().method() === "GET") return route.continue();
    await route.fetch({ maxRetries: 2 });
    await route.abort();
  });
  await revoke.click();
  await master.item("confirm").click();
  await master
    .text("Not confirmed. This device may still have access.")
    .waitFor();
  assert.equal(await revoke.innerText(), "Retry");
  assert.equal(
    await revoke.evaluate((node) => node === document.activeElement),
    true,
  );
  await master.capture("devices");
  await dropped();
  // The tab that notices first says why, and the other signs out with it.
  let told = 0;
  for (const s of [next, peer]) {
    await s.form();
    assert.deepEqual(await s.local(), {});
    told += await s.text(lost).count();
  }
  assert(told > 0);
  await next.capture("revoked");
  await revoke.click();
  await master.item("confirm").click();
  await revoke.waitFor({ state: "detached" });
  assert.equal(await master.item("connection-state").innerText(), "Connected");
  await next.page.reload();
  await next.item("connect").waitFor();
  assert.equal(await next.text(lost).count(), 0);
  step("a revoked device returns to the form, also in its open tabs");

  for (const reply of [{ status: 503 }, { json: { proof: "device.x" } }]) {
    const failed = await next.route("/v1/web/devices", (route) =>
      route.fulfill(reply),
    );
    await next.item("token").fill(token);
    const box = next.item("remember-device");
    if ((await box.getAttribute("aria-checked")) === "false") await box.click();
    await next.item("connect").click();
    await next
      .text(
        "Could not remember this device. Try again or connect without remembering it.",
      )
      .waitFor();
    assert.equal(await box.getAttribute("aria-checked"), "true");
    assert.deepEqual(await next.local(), {});
    assert.deepEqual(await next.session(), {});
    await failed();
  }
  await next.item("token").fill("bad token");
  await next.item("connect").click();
  await next.form("Invalid access token");
  step("a browser that could not be remembered is not signed in");

  // Thirty days later. Only the daemon knows the time that counts.
  await next.signIn(token, true);
  await next.item("draft").waitFor();
  await f.restart(() => {
    const file = f.dir + "/state/web.devices.json";
    const store = JSON.parse(readFileSync(file, "utf8"));
    for (const device of store.devices) device.createdAt -= 31 * 86400000;
    writeFileSync(file, JSON.stringify(store) + "\n");
  });
  await next.form(lost);
  assert.deepEqual(await next.local(), {});
  step("an expired device returns to the form");
  await p.context.close();
  await master.context.close();
}

/** The message at the upper edge of a conversation, and where it begins. */
const place = (s) =>
  s.item("entries").evaluate((list) => {
    const { top } = list.getBoundingClientRect();
    const row = [...list.querySelectorAll('[data-testid^="entry-"]')].find(
      (n) => n.getBoundingClientRect().bottom > top,
    );
    return [row.dataset.testid, row.getBoundingClientRect().top - top];
  });
async function stays(s, [id, top]) {
  await settled(s.page);
  const now = await place(s);
  assert.equal(now[0], id);
  assert(Math.abs(now[1] - top) <= 2, `${id}: ${top} became ${now[1]}`);
}

/** What a remembered browser keeps beyond its tabs, and what ends that. */
async function drafts(served, token) {
  const { context, tab } = await profile("drafts", { width: 1360 });
  const open = async (path) => {
    const s = await tab(served, path);
    await s.item("draft").waitFor();
    return s;
  };
  const shows = (s, text) =>
    s.page.waitForFunction(
      (text) => document.querySelector("[data-testid=draft]")?.value === text,
      text,
    );
  const text = (value) => JSON.stringify({ text: value, address: "" });
  let one = await tab(served);
  await one.item("connect").waitFor();
  // Preferences are no part of a session.
  await one.page.evaluate(() => {
    for (const [name, value] of Object.entries({
      theme: "light",
      language: "en",
      left: "shown",
      right: "shown",
    }))
      localStorage.setItem("aeolus." + name, value);
  });
  const preferences = await one.local();
  await one.signIn(token, true);
  await one.item("draft").fill("Written before the tab closed");
  await one.page.close();
  one = await open();
  await shows(one, "Written before the tab closed");
  assert.equal((await one.session())[mine], undefined, "only shown");
  step("a draft of a remembered browser survives its tab");

  // The second tab only shows what the first one writes.
  await one.item("draft").fill("First");
  const two = await open();
  await shows(two, "First");
  await one.item("draft").fill("First and more");
  await shows(two, "First and more");
  await one.item("draft").fill("");
  await shows(two, "");
  await one.item("draft").fill("Sent by the first");
  await shows(two, "Sent by the first");
  await one.item("send").click();
  await shows(one, "");
  await shows(two, "");
  await two.page.reload();
  await two.item("draft").waitFor();
  await shows(two, "");
  assert.equal((await one.local())[mine], undefined);
  // From here on each has a text of its own.
  await one.item("draft").fill("Of the first");
  await shows(two, "Of the first");
  await two.item("draft").fill("Of the second");
  await one.item("draft").fill("");
  await one.page.waitForTimeout(300);
  await shows(two, "Of the second");
  // The empty field sends nothing, although the browser keeps a text.
  await one.item("draft").press("Control+Enter");
  await one.page.waitForTimeout(300);
  assert.equal(
    one.requests.filter((r) => /send$/.test(r.url())).length,
    1,
    "only the first text was sent",
  );
  await two.page.reload();
  await two.item("draft").waitFor();
  await shows(two, "Of the second");
  await shows(await open(), "Of the second");
  await two.item("draft").fill("");
  step(
    "a draft goes in the tabs that only show it and stays in one that wrote",
  );

  // The tab ends before anyone knows about its message. The daemon has the
  // first of these and not the second one.
  const row = (s, text) => s.item("entries").getByText(text, { exact: true });
  const pending = (s) => s.page.getByTestId(/^entry-pending:/);
  const recorded = async (text) =>
    (await f.api()).entries.filter((e) => e.text === text).length;
  for (const [text, arrives] of [
    ["Recorded once", true],
    ["Never arrived", false],
  ]) {
    const last = await open();
    await last.route("/v1/snapshot", () => {});
    const sent = Promise.withResolvers();
    await last.route("/v1/mainstage/send", async (route) => {
      if (arrives) await route.fetch({ maxRetries: 2 });
      sent.resolve();
      // The end of a page would let a request pass that is only held.
      if (!arrives) await route.abort();
    });
    await last.item("draft").fill(text);
    await last.item("send").click();
    await shows(last, "");
    await sent.promise;
    const [[id, stored]] = await unsent(last.local());
    assert.equal(stored, text);
    await last.page.close();
    // A tab that is open already leaves it alone.
    await two.page.waitForTimeout(400);
    await shows(two, "");
    assert.equal(await pending(two).count(), 0);
    assert.equal(await row(two, text).count(), Number(arrives));
    assert.equal((await unsent(two.local())).length, 1);
    // The next one asks the daemon, and the user if that knows nothing.
    const next = await open();
    await row(next, text).waitFor();
    if (!arrives) {
      const post = next.page.waitForRequest(/mainstage\/send/);
      await next.item("action-again").click();
      assert.equal((await post).postDataJSON().requestId, id);
      await row(two, text).waitFor();
    }
    await pending(next).waitFor({ state: "detached" });
    assert.equal(await row(next, text).count(), 1);
    assert.deepEqual(await unsent(next.local()), []);
    assert.equal(await recorded(text), 1);
    await next.page.close();
  }
  await one.page.close();
  step("a message outlives its tab, keeps its ID and runs once");

  const data = database(f);
  long(data, "history", 60);
  long(data, "passing", 3);
  const address = "/#project/history";
  // Only the tab in front is drawn, and a list at rest needs that.
  await two.page.bringToFront();
  await two.item("subject-history").click();
  await enter(two.page);
  await two.item("entry-reply-history59").waitFor();
  await settled(two.page);
  await two.item("entries").evaluate((list) => list.scrollBy(0, -2345));
  // A closed page need not send pagehide. Check the durable position
  // from a normal pause here. The archive below interrupts a movement.
  await two.page.waitForFunction(
    () =>
      JSON.parse(localStorage.getItem("aeolus.places"))?.history?.end === false,
  );
  const left = await place(two);
  await two.page.close();
  one = await open(address);
  await stays(one, left);
  step("a new tab continues where the last one stopped reading");

  // The archive closes it under its reader, in the middle of a movement.
  await one.item("draft").fill("Kept for later");
  await one.item("entries").evaluate((list) => list.scrollBy(0, -1600));
  const further = await place(one);
  assert.notEqual(further[0], left[0]);
  await f.api("subjects/history/archive", {});
  await one.item("subject-history").waitFor({ state: "detached" });
  await f.api("subjects/history/restore", {});
  await one.item("subject-history").click();
  await enter(one.page);
  const late = await open(address);
  for (const s of [one, late]) {
    await s.page.bringToFront();
    await shows(s, "Kept for later");
    await stays(s, further);
  }
  await late.page.close();
  await one.item("draft").fill("");
  step("an archived conversation returns with its draft and its reading place");

  const three = await open("/#project/passing");
  await one.page.bringToFront();
  await one.item("subject-passing").click();
  await one.item("draft").fill("Of the first");
  await shows(three, "Of the first");
  await three.item("draft").fill("Of the third");
  const kept = "aeolus.draft.passing";
  /** Where the tabs still have something of it, once `one` has its place. */
  const remains = async () => {
    const local = await one.local();
    return [
      JSON.parse((await one.session())[kept] ?? "{}").text,
      JSON.parse((await three.session())[kept] ?? "{}").text,
      JSON.parse(local[kept] ?? "{}").text,
      "passing" in JSON.parse(local["aeolus.places"]),
    ];
  };
  const placed = () =>
    "passing" in JSON.parse(localStorage.getItem("aeolus.places"));
  await one.page.waitForFunction(placed);
  const everything = ["Of the first", "Of the third", "Of the third", true];
  assert.deepEqual(await remains(), everything);
  data.detach("passing");
  for (const s of [one, three])
    await s.item("subject-passing").waitFor({ state: "detached" });
  assert.deepEqual(await remains(), everything);
  data.detach("passing", false);
  await one.item("subject-passing").click();
  await enter(one.page);
  await shows(one, "Of the first");
  step("a detached conversation keeps its drafts and its reading place");

  const { stamp } = await f.api("subjects/passing/deletion");
  await f.api("subjects/passing/delete", { stamp });
  for (const s of [one, three])
    await s.item("subject-passing").waitFor({ state: "detached" });
  assert.deepEqual(await remains(), [undefined, undefined, undefined, false]);
  step("a deleted conversation leaves nothing in any tab");

  // Signing out in one tab ends all of it, also in a tab that has no
  // connection and in one with a text of its own.
  await three.item("draft").fill("Of the third");
  await one.item("draft").fill("Of the first");
  await one.page.evaluate(
    ([key, value]) => {
      for (const area of [localStorage, sessionStorage])
        area.setItem(key, value);
    },
    ["aeolus.answer.item.question", "Yes"],
  );
  const failed = await three.route("/v1/snapshot", (route) =>
    route.fulfill({ status: 503 }),
  );
  await three.page.reload();
  await three.item("retry").waitFor();
  assert((await one.local())["aeolus.places"]);
  await one.settings();
  await one.item("sign-out").click();
  await one.item("confirm").click();
  for (const s of [one, three]) {
    await s.form();
    assert.deepEqual(await s.session(), {});
    assert.deepEqual(await s.local(), preferences);
  }
  await failed();
  step("signing out in one tab erases everything but the preferences");

  // An earlier page signed out and did not know the copies.
  await one.page.evaluate(
    ([key, value]) => localStorage.setItem(key, value),
    [mine, text("Left behind")],
  );
  await one.page.reload();
  await one.item("connect").waitFor();
  assert.deepEqual(await one.local(), preferences);

  // A tab with the token beside a remembered one, in the same browser.
  await one.signIn(token);
  await one.item("draft").fill("Of a tab with the token");
  assert.deepEqual(await one.local(), preferences);
  await three.signIn(token, true);
  await three.item("draft").fill("Of the remembered browser");
  // It stores its reading place once it is drawn, and nothing after that.
  await three.page.bringToFront();
  await three.page.waitForFunction(() => localStorage.getItem("aeolus.places"));
  await one.page.bringToFront();
  await one.page.reload();
  await one.item("draft").waitFor();
  await shows(one, "Of a tab with the token");
  await one.item("draft").fill("");
  await one.page.waitForTimeout(300);
  await shows(one, "");
  const before = await three.local();
  assert.equal(before[mine], text("Of the remembered browser"));
  await one.settings();
  await one.text("Signed in until this tab closes").waitFor();
  await one.item("sign-out").click();
  await one.item("confirm").click();
  await one.form();
  assert.deepEqual(await one.session(), {});
  assert.deepEqual(await three.local(), before);
  assert(!JSON.stringify(before).includes(token));
  await shows(three, "Of the remembered browser");
  step("a tab with the token shares nothing and takes nothing");
  await context.close();
}

/** A browser without room, and one that lets no page store anything. */
async function refusing(token) {
  const served = await serveExport(dir, listen, {
    host: tailnet,
    signedIn: token,
  });
  try {
    for (const blocked of [false, true]) {
      const name = blocked ? "blocked" : "full";
      const { context, tab } = await profile(name, { width: 1360 });
      await context.addInitScript((blocked) => {
        if (blocked)
          for (const area of ["localStorage", "sessionStorage"])
            Object.defineProperty(window, area, {
              get() {
                throw new DOMException("Denied", "SecurityError");
              },
            });
        const { setItem } = Storage.prototype;
        Storage.prototype.setItem = function (key, value) {
          if (window.full) throw new DOMException("Full", "QuotaExceededError");
          setItem.call(this, key, value);
        };
      }, blocked);
      const s = await tab(served);
      const { item, page } = s;
      await item("draft").fill("Old");
      await page.evaluate(() => (window.full = true));
      await item("draft").fill("Typed without room");
      await item("subject-history").click();
      await enter(page);
      await item("entry-reply-history59").waitFor();
      await settled(page);
      await item("entries").evaluate((list) => list.scrollBy(0, -900));
      await page.waitForTimeout(700);
      const left = await place(s);
      await item("main-link").click();
      await page.waitForFunction(
        () =>
          document.querySelector("[data-testid=draft]")?.value ===
          "Typed without room",
      );
      if (!blocked) assert.equal((await s.local())[mine], undefined);
      await item("subject-history").click();
      await enter(page);
      await item(left[0]).waitFor();
      await stays(s, left);
      await item("main-link").click();
      await item("send").click();
      await page
        .getByTestId("entries")
        .getByText("Typed without room")
        .last()
        .waitFor();
      await page.waitForFunction(
        () => !document.querySelector("[data-testid=draft]").value,
      );
      if (!blocked) {
        // It did not come back from an earlier write either.
        await page.reload();
        await item("draft").waitFor();
        assert.equal(await item("draft").inputValue(), "");
      }
      await context.close();
    }
  } finally {
    served.close();
  }
  step("a browser that stores nothing loses nothing before the page ends");
}

/** A listener that signs everyone in, at an address that is no secure origin. */
async function trusted(token) {
  const served = await serveExport(dir, listen, {
    host: tailnet,
    signedIn: token,
  });
  const { context, tab } = await profile("trusted");
  try {
    await context.addInitScript(() =>
      sessionStorage.setItem("aeolus.token", "stale"),
    );
    let answer = (route) => route.abort();
    await context.route("**/v1/snapshot*", (route) => answer(route));
    const s = await tab(served);
    const { page, item, text } = s;
    await text(unreachable).waitFor();
    assert.equal(await page.evaluate(() => isSecureContext), false);
    assert.equal(await item("other-token").count(), 0);
    answer = (route) => route.continue();
    await item("retry").click();
    await item("draft").waitFor();
    assert.equal(await s.showedForm(), false);
    assert.deepEqual(await s.session(), {});
    const note = "Written at a private address";
    await item("draft").fill(note);
    await item("send").click();
    await page.getByTestId("entries").getByText(note).first().waitFor();
    // The field is empty once the daemon has confirmed the message.
    await page.waitForFunction(
      () => !document.querySelector("[data-testid=draft]").value,
    );
    // Nobody signs out here, so a draft stays until it is sent or cleared.
    await item("draft").fill("For another tab");
    const other = await tab(served);
    await other.item("draft").waitFor();
    assert.equal(await other.item("draft").inputValue(), "For another tab");
    await item("draft").fill("");
    await other.page.close();
    assert.equal((await s.local())[mine], undefined);
    const post = s.requests.find((r) => r.method() === "POST").postDataJSON();
    assert.match(post.requestId, /^[0-9a-f]{32}$/);
    await s.settings();
    await text("No sign-in needed").waitFor();
    assert.equal(await item("sign-out").count(), 0);
    await s.capture("settings");
    for (const r of s.requests)
      assert.equal(await r.headerValue("authorization"), null);
    step("a trusted listener needs no sign-in, also without a secure origin");
  } finally {
    await context.close();
    served.close();
  }
}

/** Settings with the keyboard, and what surrounds the sign-in there. */
async function settings(served, token) {
  for (const [width, scheme] of [
    [390, "dark"],
    [1360, "light"],
    [1360, "dark"],
  ]) {
    const name = `${width}-${scheme}`;
    const { context, tab } = await profile(name, { width, scheme });
    const s = await tab(served);
    const { page, item, text } = s;
    await item("connect").waitFor();
    await s.capture("form");
    // The space bar chooses, as it does in any form.
    await item("remember-device").focus();
    await page.keyboard.press("Space");
    assert.equal(
      await item("remember-device").getAttribute("aria-checked"),
      "true",
    );
    await page.keyboard.press("Space");
    await s.signIn(token);
    await item("draft").waitFor();
    await s.settings();
    await s.capture("settings");
    assert.equal(await item("edit-connection").count(), 0);
    await item("tab-general").focus();
    await page.keyboard.press("ArrowLeft");
    await item("about").waitFor();
    assert.equal(
      await page.evaluate(() => document.activeElement.dataset.testid),
      "tab-about",
    );
    await page.keyboard.press("ArrowRight");
    await item("connection-state").waitFor();
    await item("tab-about").click();
    for (const [id, start] of [
      ["icons", "Lucide Icons and Contributors"],
      ["font-Instrument Sans", "SIL Open Font License"],
      ["font-Geist", "SIL Open Font License"],
      ["font-Geist Mono", "SIL Open Font License"],
    ]) {
      await item(id).click();
      await item("license-text").waitFor();
      assert(
        (await item("license-text").innerText())
          .toLowerCase()
          .includes(start.toLowerCase()),
        id,
      );
      await page.keyboard.press("Escape");
      await item("license-text").waitFor({ state: "detached" });
    }
    await s.capture("about");
    await item("tab-general").click();
    await item("sign-out").click();
    await item("dismiss").click();
    await item("confirm").waitFor({ state: "detached" });
    await item("sign-out").click();
    await item("confirm").click();
    await s.form();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      width,
    );
    await context.close();
  }
  step("settings follow the keyboard and name the fonts of the page");
}

/** A workspace that cannot be drawn. */
async function broken(served, token) {
  const { context, tab } = await profile("broken");
  const s = await tab(served);
  await s.item("connect").waitFor();
  const seen = problems.length;
  const release = await s.route("/v1/snapshot", async (route) => {
    const data = await (await route.fetch({ maxRetries: 2 })).json();
    data.state.subjects = [null];
    await route.fulfill({ json: data });
  });
  await s.signIn(token);
  await s.text("Could not load the workspace. Reload this page.").waitFor();
  await s.capture("workspace");
  await release();
  await s.item("reload").click();
  await s.item("draft").waitFor();
  // React reports the error that it caught.
  problems.length = seen;
  step("an error while drawing leaves a way back");
  await context.close();
}

// A normal build leaves out the form of the app.
const scripts = readdirSync(dir, { recursive: true }).filter((file) =>
  file.endsWith(".js"),
);
assert(scripts.length > 0);
for (const file of scripts)
  assert.doesNotMatch(
    readFileSync(`${dir}/${file}`, "utf8"),
    /edit-connection/,
  );

const listen = await freeAddress();
// The console asks for usage. Only the fixture's client may answer.
const f = await setup({
  web: { enabled: true, listen },
  architect: { adapter: "claude", enabled: ["claude"] },
});
const served = await serveExport(dir, listen);
try {
  const token = readFileSync(f.dir + "/state/web.token", "utf8").trim();
  await signIn(served, token);
  await restore(served, token);
  await existing(served, token);
  await devices(served, token);
  await drafts(served, token);
  await refusing(token);
  await trusted(token);
  await settings(served, token);
  await broken(served, token);
  assert.deepEqual(problems, []);
  console.log("ok no violation, warning or error");
} finally {
  await leave(browser);
  served.close();
  await f.close();
}
