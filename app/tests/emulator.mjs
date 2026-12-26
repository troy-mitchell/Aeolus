// Drive the release APK in a running emulator against a disposable daemon.
// Usage from the checkout root, with the daemon's dependencies installed:
//   ANDROID_SERIAL=emulator-5580 node app/tests/emulator.mjs APK SCREENSHOTS
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { connect, createServer } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import { freeAddress } from "../../tests/client-fixture.ts";
import { setup } from "../../tests/fixture.ts";
import { router } from "../../tests/router-fixture.ts";
import { keyboardKeys, screenNodes, typeText } from "./android-input.mjs";

const id = "io.github.troymitchell.aeolus";
const [apk, screenshots] = process.argv.slice(2);
assert(apk && screenshots, "usage: emulator.mjs APK SCREENSHOTS");
assert.match(process.env.ANDROID_SERIAL ?? "", /^emulator-/);
const adb = (...args) =>
  execFileSync("adb", args, { encoding: "utf8", maxBuffer: 64 << 20 });
const shell = (...args) => adb("shell", ...args);
const run = promisify(execFile);

/** On the screen. "--windows" adds the keyboard. Allow the proxy and the
 * fixture router to answer while the emulator builds the accessibility tree. */
async function nodes(...options) {
  let xml = "";
  // The dump fails while an animation runs.
  try {
    const args = ["exec-out", "uiautomator", "dump", ...options, "/dev/tty"];
    xml = (await run("adb", args, { maxBuffer: 64 << 20 })).stdout;
  } catch {}
  return screenNodes(xml).map((node) => {
    const [x1, y1, x2, y2] = (node.bounds ?? "").match(/\d+/g).map(Number);
    return { ...node, x: (x1 + x2) >> 1, y: (y1 + y2) >> 1, height: y2 - y1 };
  });
}
async function inspect(label, read, seconds = 30, ...options) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const result = read(await nodes(...options));
    if (result) return result;
    await wait(250);
  }
  capture("failure");
  assert.fail("Not on screen: " + label);
}
const find = (label, check, seconds) =>
  inspect(label, (screen) => screen.find(check), seconds);
const field = (name) => find(name, (n) => n["resource-id"] === name);
const text = (value, seconds) => find(value, (n) => n.text === value, seconds);
const status = (value) =>
  find(value, (n) => n["resource-id"] === "status" && n.text === value);
async function tap(name) {
  const { x, y } = await field(name);
  shell("input", "tap", String(x), String(y));
}
async function gone(name, seconds = 10) {
  const is = typeof name === "string" ? (id) => id === name : name;
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const list = await nodes();
    if (list.length && !list.some((n) => is(n["resource-id"] ?? ""))) return;
    await wait(250);
  }
  capture("failure");
  assert.fail("Still on screen: " + name);
}
const back = () => shell("input", "keyevent", "4");
async function type(name, value) {
  await tap(name);
  const here = (n) => n["resource-id"] === name && n.focused === "true";
  await find(name + " focus", here);
  shell("input", "keyevent", "123", ...Array(70).fill("67"));
  if (!value) return;
  // The edit and the next key can race on a busy emulator. Wait for the
  // field again and never report the credential as part of a failure.
  await find(name + " after clearing", here);
  await typeText(value);
  await find(
    name + " input",
    (n) =>
      here(n) &&
      (name === "token" ? n.text.length === value.length : n.text === value),
  );
}
function capture(name) {
  const png = execFileSync("adb", ["exec-out", "screencap", "-p"], {
    maxBuffer: 64 << 20,
  });
  writeFileSync(`${screenshots}/${name}.png`, png);
}
const launch = () => shell("am", "start", "-W", "-n", id + "/.MainActivity");
function step(message) {
  console.log("ok", message);
}

// Record request heads between the app and the unchanged listener. The
// device sees the listener's own address, so Host and Origin stay real.
const listen = await freeAddress();
const port = listen.split(":")[1];
const heads = [],
  open = new Set();
// Android repeats a request on a new connection, with the same ID, when the
// daemon has closed an idle one. That is still one message.
const sends = new Set();
let token;
/** @type {"request" | "answer" | undefined} What gets lost of a send. */
let lose;
const proxy = createServer((peer) => {
  const upstream = connect(Number(port), "127.0.0.1");
  open.add(peer);
  peer.on("data", (data) => {
    if (lose && data.includes("POST /v1/mainstage/send ")) {
      if (lose === "request") return upstream.destroy();
      // The daemon gets the command and the app never hears about it.
      upstream.unpipe(peer);
      upstream.once("data", () => peer.destroy());
    }
    const source = data.toString("latin1");
    const send = /^POST \/v1\/mainstage\/send [^]*"requestId":"([^"]+)/m;
    const sent = send.exec(source)?.[1];
    if (sent) sends.add(sent);
    for (const [head, method, path] of source.matchAll(
      /^(GET|POST) (\S+) HTTP\/1\.1\r\n[\s\S]*?\r\n\r\n/gm,
    )) {
      const header = (name) =>
        new RegExp(`^${name}: (.*)\r$`, "im").exec(head)?.[1];
      heads.push({
        method,
        path: path.replace(/=.*/, "=…"),
        host: header("Host"),
        origin: header("Origin"),
        authorization: header("Authorization")?.replace(token, "<token>"),
        type: header("Content-Type"),
        cookie: header("Cookie"),
      });
    }
  });
  for (const [from, to] of [
    [peer, upstream],
    [upstream, peer],
  ]) {
    from.pipe(to);
    from.on("error", () => to.destroy());
    from.on("close", () => to.destroy());
  }
  peer.on("close", () => open.delete(peer));
});
proxy.listen(0, "127.0.0.1");
await once(proxy, "listening");

const fast = await router();
// The console asks for usage. Only the fixture's client may answer.
const f = await setup({
  models: fast.models,
  web: { enabled: true, listen },
  architect: { adapter: "claude", enabled: ["claude"] },
});
try {
  token = readFileSync(f.dir + "/state/web.token", "utf8").trim();
  const exchanges = async (value) =>
    (await f.api()).exchanges.filter((x) => x.text === value);
  adb("reverse", "tcp:" + port, "tcp:" + proxy.address().port);
  try {
    adb("uninstall", id);
  } catch {}
  adb("install", apk);
  adb("logcat", "-c");
  launch();
  await field("host");
  capture("1-setup");

  await type("host", "192.168.1.5");
  await type("port", port);
  await type("token", "0".repeat(64));
  shell("input", "keyevent", "66");
  await find("address problem", (n) => n.text?.startsWith("Use a loopback"));
  capture("2-address-refused");
  assert.equal(heads.length, 0);
  step(
    "setup explains an address outside the private ranges without a request",
  );

  await type("host", "127.0.0.1");
  await tap("connect");
  await text("Invalid access token");
  capture("3-token-refused");
  step("setup reports a wrong token");

  await type("token", token);
  await tap("connect");
  await status("Connected");
  const classes = new Set((await nodes()).map((n) => n.class));
  assert(classes.has("android.widget.EditText"));
  assert(classes.has("android.widget.TextView"));
  // A web view names itself here even when R8 renamed the class around it.
  assert(!/webview/i.test([...classes].join()), "A web view is in use");
  step("the console uses " + [...classes].sort().join(", "));

  await f.api("mainstage/send", { text: "Local reply from the terminal" });
  await text("Local reply from the terminal");
  await text("Console response from the terminal");
  capture("4-other-client");
  step("a message from another client appears by itself");

  await type("draft", "Local reply from the app");
  await tap("send");
  await text("Console response from the app");
  capture("5-sent");
  assert.equal((await exchanges("Local reply from the app")).length, 1);
  assert.equal(sends.size, 1);
  step("the daemon recorded one message from one request");

  // Android's own back gesture takes the outermost part of the edge.
  const density = Number(shell("wm", "density").match(/\d+/)[0]) / 160;
  const wide = shell("wm", "size").match(/(\d+)x/)[1] / density;
  const swipe = (...points) =>
    shell("input", "swipe", ...points.map((n) => Math.round(n * density)), 200);
  swipe(200, 400, 390, 400);
  await wait(1000);
  await gone("panel-left");
  swipe(50, 400, 300, 400);
  await field("settings-link");
  capture("6-drawer");
  swipe(300, 400, 40, 400);
  await gone("settings-link");
  swipe(wide - 45, 400, 100, 400);
  await field("panel-right");
  swipe(100, 400, wide - 45, 400);
  await gone("panel-right");
  await tap("projects");
  await tap("settings-link");
  await tap("theme-dark");
  await tap("more");
  await field("close");
  capture("7-sheet");
  back();
  await gone("close");
  await field("theme-dark");
  back();
  await gone("theme-dark");
  await field("draft");
  step("back closes a sheet, then leaves the settings for the console");

  await tap("projects");
  await tap("settings-link");
  // Yoga measures some rows differently from a browser and then keeps room
  // for a second line.
  const tab = await field("tab-about");
  const track = await find(
    "tabs",
    (n) => n["content-desc"] === "Settings" && n.height >= tab.height,
  );
  assert(track.height < tab.height * 1.3, "the tabs have one line");
  await tap("tab-about");
  await field("license");
  await tap("back");
  await gone("license");
  await field("draft");
  step("the arrow in the header leads back as well");

  // "input text" goes around the keyboard, so press its keys instead.
  const keyboard = async (shown) => {
    for (let i = 0; i < 80; i++) {
      const state = shell("dumpsys", "input_method");
      if (state.includes("mInputShown=" + shown)) return wait(700);
      await wait(250);
    }
    capture("failure");
    assert.fail("Keyboard shown is not " + shown);
  };
  // Android can report the keyboard before its window arrives. Use the
  // keys of this field on this opening. Never repeat a missed press.
  const keys = (name, word) =>
    inspect(
      "keyboard for " + name,
      (screen) => keyboardKeys(screen, name, word),
      30,
      "--windows",
    );
  const enterLetters = async (name) => {
    await keyboard(true);
    for (const [i, letter] of [..."ok"].entries()) {
      const [{ x, y }] = await keys(name, letter);
      shell("input", "tap", String(x), String(y));
      const typed = "ok".slice(0, i + 1);
      await find(
        "typed text " + typed + " in " + name,
        (n) =>
          n["resource-id"] === name &&
          (name === "search" ? n.text : n.text.toLowerCase()) === typed,
      );
    }
  };
  // The Write control becomes the composer under the first tap. Exercise
  // its actual input connection before using the same keys for search.
  await tap("draft");
  await enterLetters("draft");
  shell("input", "keyevent", "67", "67");
  back();
  await keyboard(false);
  await field("dock-chat");
  step("Write receives native keyboard input and returns to the dock");
  // Once is not enough. With React Native's own autoFocus the field stayed
  // empty in 13 of 20 openings.
  for (let i = 0; i < 5; i++) {
    await tap("more");
    await tap("action-search");
    await enterLetters("search");
    back();
    await keyboard(false);
    back();
    await gone("search");
  }
  step("the search opens the keyboard and receives its keys");

  // The form has almost the height of the screen before the keyboard opens.
  await tap("more");
  await tap("action-new");
  const { y: low } = await field("create");
  await tap("create");
  await keyboard(true);
  await find(
    "the button above the keyboard",
    (n) => n["resource-id"] === "create" && n.height > 0 && n.y < low,
  );
  capture("8-form-keyboard");
  back();
  await keyboard(false);
  step("the buttons of a sheet stay above the keyboard");

  // The field still has the focus, only its keyboard is gone.
  await tap("create");
  await keyboard(true);
  // A sheet used to write the previous value back between native edits.
  // Reading the screen after each tap gives it time to catch up and hides
  // the loss. Type the whole word before reading, then check a clear.
  const word = "aeolus";
  for (let i = 0; i < 4; i++) {
    const row = await keys("project-cwd", word);
    shell(row.map(({ x, y }) => `input tap ${x} ${y}`).join(" && "));
    const typed = await field("project-cwd");
    assert.equal(typed.text, word);
    assert.equal(typed.focused, "true");
    shell("input", "keycombination", "113", "29");
    shell("input", "keyevent", "67");
    await find(
      "empty directory",
      (n) =>
        n["resource-id"] === "project-cwd" &&
        n.focused === "true" &&
        (!n.text || n.text === "~/project"),
    );
  }
  step("continuous typing in a sheet preserves every letter and a clear");
  back();
  await keyboard(false);
  // A burst of injected keys can leave a valid prefix of a missing path.
  // Verify the directory again after the editor changes focus.
  const missing = f.dir + "/missing";
  const beforeProjects = (await f.api()).subjects.length;
  await type("project-cwd", missing);
  await keyboard(true);
  back();
  await keyboard(false);
  await tap("project-text");
  await enterLetters("project-text");
  // The answer comes at any moment of the drawing. On a busy machine the
  // keyboard stayed away in some of the attempts.
  for (let i = 0; i < 5; i++) {
    back();
    await keyboard(false);
    assert.equal((await field("project-cwd")).text, missing);
    await tap("create");
    await text("This directory does not exist");
    await keyboard(true);
  }
  assert.equal((await f.api()).subjects.length, beforeProjects);
  capture("8-form-refused");
  back();
  await keyboard(false);
  back();
  await gone("create");
  step("a field with a problem opens the keyboard again");

  // Android starts the screen again in the same process for a new size.
  await type("draft", "Kept draft");
  // Only the second restart showed an old screen taking the back action away.
  try {
    for (const scale of ["1.3", "2.0"]) {
      shell("settings", "put", "system", "font_scale", scale);
      await wait(2000);
      await find("draft", (n) => n.text === "Kept draft");
      await tap("projects");
      await field("settings-link");
      capture("8-larger-text-" + scale);
      back();
      await gone("settings-link");
      await find("draft", (n) => n.text === "Kept draft");
    }
  } finally {
    shell("settings", "put", "system", "font_scale", "1.0");
  }
  await wait(2000);
  step("a larger font keeps the draft and the back action");

  shell("am", "force-stop", id);
  assert.equal(shell("pidof", id, "||", "true").trim(), "");
  launch();
  await status("Connected");
  await text("Console response from the app");
  await find("draft", (n) => n.text === "Kept draft");
  capture("9-relaunched");
  step("a new process connects without setup and keeps the draft");

  await tap("projects");
  await tap("settings-link");
  await tap("sign-out");
  await tap("confirm");
  await field("token");
  shell("am", "force-stop", id);
  launch();
  await type("host", "127.0.0.1");
  await type("port", port);
  await type("token", token);
  await tap("connect");
  await status("Connected");
  await find("draft", (n) => n.text === "Kept draft");
  step("signing out forgets the token and keeps the daemon's draft");

  const empty = () =>
    find("empty draft", (n) => n.text === "Ask anything across your projects…");
  const settled = () => gone((id) => id.startsWith("entry-pending:"), 30);
  lose = "request";
  await type("draft", "Local reply sent twice");
  await tap("send");
  await empty();
  await text("Not confirmed");
  capture("10-unconfirmed");
  shell("am", "force-stop", id);
  launch();
  await text("Not confirmed");
  await empty();
  await text("Local reply sent twice");
  assert.deepEqual(await exchanges("Local reply sent twice"), []);
  lose = undefined;
  await tap("action-again");
  await settled();
  assert.equal((await exchanges("Local reply sent twice")).length, 1);
  step("a new process still has an unconfirmed message and sends it once");

  lose = "answer";
  const before = sends.size;
  await type("draft", "Local reply without an answer");
  await tap("send");
  await empty();
  await text("Local reply without an answer");
  await settled();
  lose = undefined;
  assert.equal((await exchanges("Local reply without an answer")).length, 1);
  assert.equal(sends.size, before + 1);
  step("the next state confirms a message whose answer was lost");

  shell("am", "force-stop", id);
  adb("reverse", "--remove", "tcp:" + port);
  launch();
  await find("connection problem", (n) =>
    n.text?.startsWith("Connection fail"),
  );
  await field("edit");
  capture("11-unreachable");
  adb("reverse", "tcp:" + port, "tcp:" + proxy.address().port);
  await status("Connected");
  step("an unreachable daemon keeps the saved connection and is retried");

  await f.restart(() => {});
  await f.api("mainstage/send", { text: "Local reply after restart" });
  await text("Console response after restart");
  await status("Connected");
  capture("12-daemon-restarted");
  step("the app recovers after a daemon restart");

  assert(open.size > 0);
  shell("input", "keyevent", "3");
  for (let i = 0; i < 40 && open.size; i++) await wait(250);
  // Idle keep-alive connections can outlive the socket. No request may.
  await wait(3000);
  const quiet = heads.length;
  await f.api("mainstage/send", { text: "Local reply while away" });
  await wait(5000);
  assert.equal(heads.length, quiet);
  step(`the background sends nothing, ${open.size} connections remain`);
  launch();
  await text("Console response while away");
  await status("Connected");
  const paths = heads.slice(quiet).map((h) => h.path);
  assert.match(paths[0], /^\/v1\/snapshot/);
  assert(paths.includes("/events"));
  await f.api("mainstage/send", { text: "Local reply resumed" });
  await text("Console response resumed");
  capture("13-foreground");
  step("the foreground reads the snapshot, then resumes the stream");

  const origin = "http://" + listen;
  for (const h of heads) {
    assert.equal(h.host, listen);
    assert.equal(h.cookie, undefined);
    if (h.path === "/events") {
      assert.equal(h.origin, origin);
      assert.equal(h.authorization, undefined);
    } else assert.match(h.authorization, /^Bearer (<token>|0{64})$/);
    if (h.method === "POST") {
      assert.equal(h.origin, origin);
      assert.equal(h.type, "application/json");
    }
  }
  const kinds = new Map(heads.map((h) => [JSON.stringify(h), h]));
  for (const h of kinds.values()) console.log(JSON.stringify(h));
  const log = adb("logcat", "-d");
  assert(!log.includes(token), "The log contains the token");
  const flags = shell("dumpsys", "package", id).match(/ flags=\[.*\]/)[0];
  assert(!/DEBUGGABLE|ALLOW_BACKUP/.test(flags), flags);
  step("neither the log nor a backup can contain the token");
} finally {
  await f.close();
  fast.close();
  proxy.close();
  for (const peer of open) peer.destroy();
  try {
    adb("reverse", "--remove", "tcp:" + port);
  } catch {}
}
