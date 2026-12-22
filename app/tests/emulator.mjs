// Drive the release APK in a running emulator against a disposable daemon.
// Usage from the checkout root, with the daemon's dependencies installed:
//   ANDROID_SERIAL=emulator-5580 node app/tests/emulator.mjs APK SCREENSHOTS
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { connect, createServer } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import { freeAddress } from "../../tests/client-fixture.ts";
import { setup } from "../../tests/fixture.ts";
import { router } from "../../tests/router-fixture.ts";

const id = "io.github.troymitchell911.aeolus";
const [apk, screenshots] = process.argv.slice(2);
assert(apk && screenshots, "usage: emulator.mjs APK SCREENSHOTS");
assert.match(process.env.ANDROID_SERIAL ?? "", /^emulator-/);
const adb = (...args) =>
  execFileSync("adb", args, { encoding: "utf8", maxBuffer: 64 << 20 });
const shell = (...args) => adb("shell", ...args);

function nodes() {
  let xml = "";
  // The dump fails while an animation runs.
  try {
    xml = adb("exec-out", "uiautomator", "dump", "/dev/tty");
  } catch {}
  return [...xml.matchAll(/<node ([^>]*)>/g)].map(([, source]) => {
    const node = Object.fromEntries(
      [...source.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, v]),
    );
    const [x1, y1, x2, y2] = (node.bounds ?? "").match(/\d+/g).map(Number);
    return { ...node, x: (x1 + x2) >> 1, y: (y1 + y2) >> 1 };
  });
}
async function find(label, check, seconds = 30) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const node = nodes().find(check);
    if (node) return node;
    await wait(250);
  }
  capture("failure");
  assert.fail("Not on screen: " + label);
}
const field = (name) => find(name, (n) => n["resource-id"] === name);
const text = (value, seconds) => find(value, (n) => n.text === value, seconds);
const status = (value) =>
  find(value, (n) => n["resource-id"] === "status" && n.text === value);
async function tap(name) {
  const { x, y } = await field(name);
  shell("input", "tap", String(x), String(y));
}
async function type(name, value) {
  await tap(name);
  await wait(500);
  shell("input", "keyevent", "123", ...Array(70).fill("67"));
  if (value) shell("input", "text", value.replaceAll(" ", "%s"));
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
let token;
const proxy = createServer((peer) => {
  const upstream = connect(Number(port), "127.0.0.1");
  open.add(peer);
  peer.on("data", (data) => {
    for (const [head, method, path] of data
      .toString("latin1")
      .matchAll(/^(GET|POST) (\S+) HTTP\/1\.1\r\n[\s\S]*?\r\n\r\n/gm)) {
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
const f = await setup({ models: fast.models, web: { enabled: true, listen } });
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
  const classes = new Set(nodes().map((n) => n.class));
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
  assert.equal(heads.filter((h) => h.method === "POST").length, 1);
  step("the daemon recorded one message from one POST");

  shell("am", "force-stop", id);
  assert.equal(shell("pidof", id, "||", "true").trim(), "");
  launch();
  await status("Connected");
  await text("Console response from the app");
  capture("6-relaunched");
  step("a new process connects without setup");

  shell("am", "force-stop", id);
  adb("reverse", "--remove", "tcp:" + port);
  launch();
  await find("connection problem", (n) =>
    n.text?.startsWith("Connection fail"),
  );
  await field("edit");
  capture("7-unreachable");
  adb("reverse", "tcp:" + port, "tcp:" + proxy.address().port);
  await status("Connected");
  step("an unreachable daemon keeps the saved connection and is retried");

  await f.restart(() => {});
  await f.api("mainstage/send", { text: "Local reply after restart" });
  await text("Console response after restart");
  await status("Connected");
  capture("8-daemon-restarted");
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
  capture("9-foreground");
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
