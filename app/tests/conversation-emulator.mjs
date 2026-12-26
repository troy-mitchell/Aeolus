// Read and write conversations in the release APK in a running emulator. It
// covers what a browser cannot show: the native scroll view, the keyboard,
// the back action, the system's text size and the dark mode.
// Usage from the checkout root, with the daemon's dependencies installed:
//   ANDROID_SERIAL=emulator-5580 \
//     node app/tests/conversation-emulator.mjs APK SCREENSHOTS [case,…]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import { freeAddress } from "../../tests/client-fixture.ts";
import { setup } from "../../tests/fixture.ts";
import { router } from "../../tests/router-fixture.ts";
import { screenNodes, typeText } from "./android-input.mjs";
import {
  database,
  liveReply,
  long,
  reply,
  turn,
} from "./conversation-data.mjs";

const app = "io.github.troymitchell.aeolus";
const [apk, screenshots, only] = process.argv.slice(2);
assert(apk && screenshots, "usage: conversation-emulator.mjs APK SCREENSHOTS");
assert.match(process.env.ANDROID_SERIAL ?? "", /^emulator-/);
// This separate exercise needs the built browser and terminal clients.
const linked = only === "linkedReading";
assert(
  linked || !only?.split(",").includes("linkedReading"),
  "Run linkedReading alone",
);
const adb = (...args) =>
  execFileSync("adb", args, { encoding: "utf8", maxBuffer: 64 << 20 });
const shell = (...args) => adb("shell", ...args.map(String));
const ok = (text) => console.log("ok " + text);
let count = 0;
const fresh = (name) => name + "-" + ++count;

/** What is on screen. `top` and `bottom` end at the edge of a scroll view. */
function nodes(...options) {
  let xml = "";
  // The dump fails while an animation runs.
  try {
    xml = adb("exec-out", "uiautomator", "dump", ...options, "/dev/tty");
  } catch {}
  return screenNodes(xml).map((node) => {
    const [left, top, right, bottom] = node.bounds.match(/\d+/g).map(Number);
    return {
      id: node["resource-id"],
      text: node.text,
      label: node["content-desc"],
      focused: node.focused === "true",
      checked: node.checked === "true",
      enabled: node.enabled === "true",
      sideways: node.class.endsWith("HorizontalScrollView") && node.scrollable,
      left,
      right,
      top,
      bottom,
      x: (left + right) >> 1,
      y: (top + bottom) >> 1,
    };
  });
}
function capture(name) {
  writeFileSync(
    `${screenshots}/${name}.png`,
    execFileSync("adb", ["exec-out", "screencap", "-p"], {
      maxBuffer: 64 << 20,
    }),
  );
}
async function until(label, check, seconds = 20) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const found = await check();
    if (found) return found;
    if (Date.now() > end) {
      capture("failure");
      assert.fail("Timeout: " + label);
    }
    await wait(150);
  }
}
const seen = (check) => nodes().find(check);
const find = (label, check, seconds) =>
  until(label, () => seen(check), seconds);
const byId = (id, seconds) => find(id, (n) => n.id === id, seconds);
const byText = (text, seconds) =>
  find(text, (n) => n.text === text || n.text.startsWith(text), seconds);
const gone = (label, check) =>
  until("no " + label, () => {
    const list = nodes();
    return list.length > 0 && !list.some(check);
  });
const press = ({ x, y }) => shell("input", "tap", x, y);
const tap = async (id) => press(await byId(id));
const back = () => shell("input", "keyevent", 4);
const keyboard = () =>
  /mInputShown=true/.test(shell("dumpsys", "input_method"));
const launch = () => shell("am", "start", "-W", "-n", app + "/.MainActivity");
const draft = async (text) =>
  until("the draft " + text, () =>
    seen((n) => n.id === "draft" && n.text === text),
  );

const density = Number(shell("wm", "density").match(/\d+/)[0]) / 160;
/** Drag the list by `points` without a fling. Down shows earlier text. */
async function drag(points) {
  const { x, y } = await byId("entries");
  const by = Math.round((points * density) / 2);
  shell("input", "swipe", x, y - by, x, y + by, 900);
  await wait(700);
}
/** Move a known button just below its position at the end of the list. */
async function nearEnd(folded) {
  // On a busy machine a finger loses the first part of its way.
  let left, row;
  for (let i = 0; i < 5; i++) {
    row = await byId(folded.id);
    left = (row.top - folded.top) / density;
    if (left > 5 && left < 55) break;
    await drag(30 - left);
  }
  assert(left > 5 && left < 55, "the end is " + left + " further down");
  return row;
}
async function fling() {
  const { x, top, bottom } = seen((n) => n.id === "entries");
  const third = (bottom - top) / 3;
  const from = Math.round(top + third);
  shell("input", "swipe", x, from, x, Math.round(bottom - 40), 60);
  await wait(250);
}
/** A line of text well inside the list, which no edge cuts. */
function reading(from, to) {
  const list = nodes();
  const { top, bottom } = list.find((n) => n.id === "entries");
  const room = (bottom - top) / 4;
  from ??= top + room;
  to ??= bottom - room;
  const line = list.find(
    (n) =>
      n.text &&
      n.top > from &&
      n.bottom > n.top &&
      n.bottom < to &&
      list.filter((other) => other.text === n.text).length === 1,
  );
  assert(line, "No text to follow");
  return line;
}
/** One line of text stays where it is on the glass. */
async function still(label, line, change, time = 1500) {
  await change();
  await wait(time);
  const now = await byText(line.text);
  const moved = now.top - line.top;
  assert(Math.abs(moved) <= 2, `${label}: "${line.text}" moved by ${moved}`);
}

// Count the requests between the app and the unchanged listener.
const listen = await freeAddress();
const port = Number(listen.split(":")[1]);
const posts = [];
// Android repeats a request on a new connection, with the same ID, when the
// daemon has closed an idle one.
const requests = new Set();
const peers = new Set();
/** What the daemon does not get for now. @type {Set<import("node:net").Socket> | undefined} */
let held;
const release = () => {
  for (const upstream of held) upstream.uncork();
  held = undefined;
};
const proxy = createServer((peer) => {
  const upstream = connect(port, "127.0.0.1");
  peers.add(peer);
  peer.on("close", () => peers.delete(peer));
  peer.on("data", (data) => {
    if (held && data.includes("POST /v1/")) {
      upstream.cork();
      held.add(upstream);
    }
    for (const [, path, id] of data
      .toString("latin1")
      .matchAll(/^POST \/v1\/(\S+) HTTP[^]*?"requestId":"([^"]+)/gm))
      if (!requests.has(id)) {
        requests.add(id);
        posts.push(path);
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
});
proxy.listen(0, "127.0.0.1");
await once(proxy, "listening");

const fast = await router();
const f = await setup({
  models: fast.models,
  web: { enabled: true, listen },
  architect: { adapter: "claude", enabled: ["claude"] },
});
const token = readFileSync(f.dir + "/state/web.token", "utf8").trim();
const data = database(f);
if (linked) {
  data.subject("shared", "Shared reply");
} else {
  // The first turn on the console stands far back in its project.
  long(data, "notes", 1000, [
    5,
    ...Array.from({ length: 8 }, (_, i) => 992 + i),
  ]);
  data.subject("reads", "Reading list");
  data.entries(...turn("reads", "old", "An older request", reply("old", 6)));
}
const add = (id, text) => data.entries(turn("notes", id, "", text)[1]);
/** Swipe in from the left. The outermost part is Android's own way back. */
const swipeIn = (y) => {
  const [from, to] = [50, 300].map((n) => Math.round(n * density));
  shell("input", "swipe", from, y, to, y, 200);
};
/** The list of projects. Only the console has a button for it. */
const drawer = async () => {
  const head = await find("header", (n) => /^(projects|back)$/.test(n.id));
  // Code that is wider than the screen keeps a swipe to itself.
  if (head.id === "projects") press(head);
  else swipeIn(head.y);
  await byId("panel-left");
  await wait(500);
};
const choose = async (id) => {
  await drawer();
  press(
    await until("project " + id, async () => {
      // The console renames a new project after a while.
      const { title } = (await f.api()).subjects.find((s) => s.id === id);
      // The screen behind the drawer can have this title as well.
      const list = nodes();
      const from = list.findIndex((n) => n.id === "panel-left");
      return list.find((n, i) => i > from && n.text === title);
    }),
  );
  await gone("drawer", (n) => n.id === "panel-left");
};
/** What floats above the console, which can have the same IDs. */
const floating = () => {
  const list = nodes();
  const from = list.findIndex((n) => n.id === "float");
  return from < 0 ? [] : list.slice(from);
};
/** Show the project that floats in full, if there is one. */
const enter = async () => {
  await wait(500);
  if (!floating().length) return;
  await tap("expand");
  await gone("a floating project", (n) => n.id === "float");
};
/** Go into a project, from the console through the one that floats. */
const project = async (id) => {
  await choose(id);
  await enter();
};
const home = async () => {
  await drawer();
  await tap("main-link");
  await gone("drawer", (n) => n.id === "panel-left");
};
const atEnd = () => gone("button to the end", (n) => n.id === "latest");
/** The button leads to the first new message and from there to the end. */
const toEnd = async () => {
  await wait(800);
  for (let i = 0; i < 3 && seen((n) => n.id === "latest"); i++) {
    await tap("latest");
    await wait(1200);
  }
  await atEnd();
};
// Many paragraphs in the long history repeat. Give each visible line a
// distinct name so the same text can be followed as the keyboard moves.
async function openSample() {
  const name = fresh("record");
  const lines = Array.from(
    { length: 60 },
    (_, i) => `Source ${name}, line ${100 + i}.`,
  );
  add(name, lines.join("\n\n"));
  await project("notes");
  await toEnd();
  await byText(lines.at(-1));
}
/** The heading of a reply is at the upper edge, below at most one line. */
const begins = (name) =>
  until("the heading of " + name, () => {
    const list = nodes();
    const row = list.find((n) => n.id === "entry-reply-" + name);
    // Android clips the bounds of the row, so its top is at the edge even if
    // only its end is visible. Its first line has to be there as well.
    const first = list.find((n) => n.text.startsWith(`Reply ${name} begins`));
    const { top } = list.find((n) => n.id === "entries") ?? {};
    return (
      row &&
      first?.bottom > first?.top &&
      row.top >= top &&
      row.top - top < 40 * density
    );
  });
const setting = (...args) => shell("settings", "put", ...args);

const cases = {
  async scrolling() {
    await project("notes");
    await byText("Reply notes999 ends here.");
    await atEnd();
    capture("end");
    ok("a conversation of 2,000 entries opens at its end");
    const last = fresh("follow");
    add(last, reply(last, 3));
    await byText(`Reply ${last} ends here.`);
    // It is no new message any more once it was seen.
    await wait(1200);
    data.text("reply-" + last, reply(last, 9));
    await wait(1200);
    await byText(`Reply ${last} ends here.`);
    data.text("reply-" + last, reply(last, 2));
    await wait(1200);
    await byText(`Reply ${last} ends here.`);
    await atEnd();
    ok("the end follows text that is added, grows and shrinks");

    await drag(420);
    await drag(420);
    await byId("latest");
    let line = reading();
    const below = fresh("below");
    await still("a new message", line, () => add(below, reply(below, 9)));
    assert.match((await byId("latest")).label, /^New messages: 1\. /);
    capture("new");
    // 14 of these replies stand above the reader, some of them mounted.
    for (const [name, blocks] of [
      ["a longer reply", 25],
      ["a shorter reply", 1],
    ])
      await still(name + " above", line, () => {
        for (const i of [990, 993, 995, 996])
          data.text("reply-notes" + i, reply("notes" + i, blocks));
      });
    await tap("latest");
    await begins(below);
    await tap("latest");
    await byText(`Reply ${below} ends here.`);
    await atEnd();
    ok("other changes leave the visible text in place");

    capture("fling-0");
    for (let i = 0; i < 40; i++) {
      if (seen((n) => n.id === "earlier")) break;
      await fling();
      if (i < 3) capture("fling-" + (i + 1));
    }
    await wait(800);
    await byId("earlier");
    line = reading();
    const earlier = await byId("earlier");
    await still("earlier messages", line, () => press(earlier));
    capture("earlier");
    ok("earlier messages appear above the text");
  },

  async swiping() {
    await project("notes");
    await toEnd();
    const inside = (check) => {
      const list = nodes();
      const { top, bottom } = list.find((n) => n.id === "entries");
      return list.find((n) => check(n) && n.top > top && n.bottom < bottom);
    };
    const visible = (label, check) =>
      until(label, async () => {
        const found = inside(check);
        if (!found) await drag(200);
        return found;
      });
    const row = await visible("a table", (n) => n.text === "Duplicates");
    swipeIn(row.y);
    await byId("panel-left");
    await wait(500);
    back();
    await gone("drawer", (n) => n.id === "panel-left");
    assert(
      inside((n) => n.text === "Duplicates"),
      "The text has moved",
    );
    // Longer lines of code still move.
    const code = await visible("code", (n) => n.text.startsWith("for (const "));
    const box = nodes().findLast(
      (n) => n.sideways && n.top <= code.top && n.bottom >= code.bottom,
    );
    assert.equal(box?.sideways, "true", "The code does not scroll");
    ok("a swipe from the edge opens the projects, also from a table");
  },

  async remembering() {
    await project("notes");
    await toEnd();
    await drag(420);
    await drag(420);
    const line = reading();
    const returns = async (label) => {
      await project("notes");
      await still(label, line, () => {});
    };
    await project("reads");
    await returns("the way back");
    shell("am", "force-stop", app);
    launch();
    await returns("a new process");
    capture("returned");
    await project("reads");
    const news = fresh("news");
    add(news, reply(news, 9));
    await returns("a new message below");
    assert.match((await byId("latest")).label, /^New messages: 1\. /);
    await toEnd();
    await project("reads");
    const next = fresh("next");
    add(next, reply(next, 9));
    await project("notes");
    await byText("New since your last visit");
    await byId("entry-reply-" + next);
    capture("line");
    await toEnd();
    ok("a conversation continues where it was left, also in a new process");
  },

  async turning() {
    const name = (i) => `Paragraph ${i} of the long reply`;
    // Paragraphs of one length, so that the same part is the same one.
    const text = Array.from(
      { length: 80 },
      (_, i) =>
        name(100 + i) +
        " keeps the order of the source and names each record that was left" +
        " out, together with its line and the reason, once in a row.",
    ).join("\n\n");
    data.entries({
      id: "reply-turned",
      subject: "reads",
      role: "Architect",
      architect: "claude",
      text,
    });
    /** The first paragraph that begins on the screen. */
    const first = () => {
      const list = nodes();
      const edge = list.find((n) => n.id === "entries")?.top;
      const found = list.find(
        (n) => n.top > edge && / of the long/.test(n.text),
      );
      return Number(found?.text.match(/^Paragraph (\d+)/)?.[1]);
    };
    const landscape = Math.max(
      ...shell("wm", "size").match(/\d+/g).map(Number),
    );
    const docks = landscape / density >= 800;
    const rotate = async (rotation) => {
      const before = seen((n) => n.id === "entries");
      setting("system", "user_rotation", rotation);
      await until("the other width", () => {
        const now = seen((n) => n.id === "entries");
        return now && Math.abs(now.x - before.x) > 100;
      });
      await wait(1500);
      // The reading column can resize correctly even when the native
      // drawer is still translated off screen. Check its controls too.
      if (rotation && docks) {
        await until("Projects is beside the reader", () => {
          const list = nodes();
          const panel = list.find((n) => n.id === "panel-left");
          const button = list.find((n) => n.id === "new-project");
          const reader = list.find((n) => n.id === "entries");
          return (
            panel &&
            button &&
            reader &&
            panel.left === 0 &&
            panel.right <= reader.left &&
            button.enabled &&
            button.left >= 0 &&
            button.right <= panel.right &&
            button.right > button.left &&
            button.bottom > button.top
          );
        });
      } else {
        await gone("project drawer", (n) => n.id === "panel-left");
      }
    };
    setting("system", "accelerometer_rotation", 0);
    setting("system", "user_rotation", 0);
    try {
      await project("reads");
      await toEnd();
      for (const rotation of [1, 0]) {
        await rotate(rotation);
        if (rotation && docks) {
          await tap("new-project");
          await byId("create");
          back();
          await gone("project form", (n) => n.id === "create");
          ok("the docked project list accepts a press after rotation");
        }
        await atEnd();
        await byText(name(179));
      }
      ok("a reader at the end stays there when the phone turns");

      for (let i = 0; i < 4; i++) {
        await byId("entries");
        await drag(420);
      }
      const start = first();
      assert(start > 105 && start < 170, "in the middle: " + start);
      for (const rotation of [1, 0, 3, 0]) {
        await rotate(rotation);
        const now = first();
        capture(`turned-${rotation}`);
        assert(Math.abs(now - start) <= 1, `${rotation}: ${start}, ${now}`);
        await byId("latest");
      }
      assert.equal(first(), start);
      shell("am", "force-stop", app);
      launch();
      await project("reads");
      await wait(1500);
      assert.equal(first(), start);
      ok("a reader further up stays at the line, also in a new process");
    } finally {
      setting("system", "user_rotation", 0);
    }
  },

  async folding() {
    await home();
    await wait(1000);
    // A source on the console leads to an entry almost 2,000 rows back.
    const first = "fold-ask-notes5";
    for (let i = 0; i < 20 && !seen((n) => n.id === first); i++) await fling();
    await wait(800);
    const { bottom } = await byId(first);
    const source = seen(
      (n) => /Field notes/.test(n.label) && n.bottom <= bottom,
    );
    // The mark stays for four seconds, and reading the screen once can take as
    // long. Open the entry again if the mark was gone by then.
    for (let i = 1; ; i++) {
      press(source);
      await wait(500);
      const opened = await until("the entry of the source", () => {
        const list = floating();
        return list.some((n) => n.text.startsWith("Request 5: check")) && list;
      });
      if (opened.some((n) => n.id === "highlight")) break;
      assert(i < 4, "The opened entry has no mark");
      back();
      await gone("a floating project", (n) => n.id === "float");
    }
    await enter();
    await byText("Request 5: check");
    capture("opened");
    await gone("highlight", (n) => n.id === "highlight");
    const line = reading();
    const later = fresh("later");
    await still("a message after an opened entry", line, () =>
      add(later, reply(later, 4)),
    );
    ok("a source opens its entry far back and stays there");

    await home();
    // The console is where it was left.
    await byId(first);
    await toEnd();
    const folds = () => nodes().filter((n) => n.id.startsWith("fold-"));
    const pressed = async (label, row, act = () => press(row)) => {
      act();
      await wait(1200);
      const now = await byId(row.id);
      assert(Math.abs(now.top - row.top) <= 2, `${label} moved ${row.id}`);
      return now;
    };
    let row = await until("the last turn", () => folds().at(-1));
    await pressed("unfolding at the end", row);
    capture("unfolded");
    await pressed("folding at the end", row);
    await drag(300);
    await drag(300);
    const list = await byId("entries");
    row = await until("a turn in the middle", () =>
      folds().find((n) => n.top > list.top + (list.bottom - list.top) / 4),
    );
    await pressed("unfolding in the middle", row);
    await pressed("folding in the middle", row);
    // So close to the end that the list may follow what comes next.
    const brief = fresh("brief");
    data.entries(...turn("reads", brief, "Check it", "Done."));
    const ended = Date.now();
    data.run({ id: brief, subject: "reads", started: ended - 9000, ended });
    await toEnd();
    const folded = await byId("fold-ask-" + brief);
    await pressed("unfolding a short turn", folded);
    await toEnd();
    row = await nearEnd(folded);
    await pressed("folding close to the end", row);
    ok("the pressed row stays while its turn unfolds and folds");
  },

  /** A project above the console, with the keyboard and the back action. */
  async floating() {
    await home();
    await toEnd();
    // Following the end does not mean the scroll offset is at its limit.
    // Exercise that gap even when running this case on its own.
    await drag(-100);
    const last = await until("a folded turn on the console", () =>
      nodes().findLast((n) => n.id.startsWith("fold-")),
    );
    const row = await nearEnd(last);
    const of = (id) =>
      until(id + " above the console", () =>
        floating().find((n) => n.id === id),
      );
    const written = (text) =>
      until("the draft " + text, () =>
        floating().find((n) => n.id === "draft" && n.text === text),
      );
    const landed = async (label, anchor = row) => {
      await gone("a floating project", (n) => n.id === "float");
      const { top } = await byId(anchor.id);
      assert(
        Math.abs(top - anchor.top) <= 2,
        `${label} moved the console by ${top - anchor.top}`,
      );
      await draft("Ask anything across your projects…");
    };
    const [wide, high] = shell("wm", "size").match(/\d+/g).map(Number);
    /** The heading, the text and the composer all have their room. */
    const fits = async (label, name, lines = 1) => {
      const parts = [
        "expand",
        "close",
        "entries",
        "draft",
        "send",
        "message-composer",
      ];
      const [open, close, entries, field, send, box] = await until(
        label,
        () => {
          const list = floating();
          const all = parts.map((id) => list.find((n) => n.id === id));
          return all.every(Boolean) && all;
        },
      );
      capture(name);
      for (const button of [open, close]) {
        assert(button.top > 40 * density, label + ": the console is visible");
        assert(button.right <= wide, label + ": the heading is too wide");
        assert(button.right - button.left >= 43 * density, label);
      }
      assert(entries.top >= close.bottom - 2, label + ": the heading");
      assert(entries.bottom - entries.top > 60 * density, label + ": the text");
      assert(entries.bottom <= field.top + 2, label + ": the composer");
      const scale = Number(shell("settings", "get", "system", "font_scale"));
      const height = (field.bottom - field.top) / density;
      assert(
        height >= lines * 21 * scale,
        label + ": only " + height + " points for the field",
      );
      assert(
        send.top >= box.top && send.bottom <= box.bottom,
        label + ": button outside the composer",
      );
      return send;
    };
    await choose("reads");
    await of("draft").then(press);
    await until("the keyboard", keyboard);
    // A burst of injected text can overtake the input connection on a
    // busy phone. Press the keyboard itself and verify every character.
    for (const [i, letter] of [..."ok"].entries()) {
      const key = await until("the key " + letter, () =>
        nodes("--windows").find((n) => n.label?.toLowerCase() === letter),
      );
      press(key);
      await until("letter " + letter + " in the floating draft", () =>
        floating().find(
          (n) =>
            n.id === "draft" && n.text.toLowerCase() === "ok".slice(0, i + 1),
        ),
      );
    }
    for (let i = 0; i < 12; i++) shell("input", "keyevent", 66);
    await wait(800);
    const send = await fits("a growing draft", "float-keyboard", 2);
    assert(send.bottom < high * 0.7, "covered by the keyboard");
    // The first press on back belongs to the keyboard and the next one to
    // what floats. The app stays.
    back();
    await until("no keyboard", () => !keyboard());
    await wait(800);
    assert(floating().length, "The keyboard took the project along");
    back();
    await landed("the back action");
    ok("back closes the keyboard, then what floats, and the console stays");

    await choose("reads");
    await of("draft").then(press);
    await until("the keyboard", keyboard);
    // Ctrl+A, then delete.
    shell("input", "keycombination", 113, 29);
    shell("input", "keyevent", 67);
    await written("Message Reading list…");
    back();
    await until("no keyboard", () => !keyboard());
    const { x, y } = await of("float-title");
    shell("input", "swipe", x, y, x, Math.round(y + 400 * density), 200);
    await landed("a swipe down");

    // A full visit records an end position as such. Start it at the limit.
    await drag(-100);
    assert(Math.abs((await byId(last.id)).top - last.top) <= 2);
    await choose("notes");
    await of("entries");
    await wait(800);
    const list = floating();
    const { top, bottom } = list.find((n) => n.id === "entries");
    const line = list.find(
      (n) => n.text && n.top > top + 40 * density && n.bottom < bottom,
    );
    await tap("expand");
    await gone("a floating project", (n) => n.id === "float");
    await byText(line.text);
    await tap("back");
    await landed("the way back", last);
    ok("the full project shows the same text, and the console is where it was");

    try {
      for (const scale of ["1.3", "2.0"]) {
        setting("system", "font_scale", scale);
        await wait(2500);
        await draft("Ask anything across your projects…");
        await choose("reads");
        await of("draft");
        await wait(800);
        await fits("larger text", "float-large-" + scale);
        await of("draft").then(press);
        await until("the keyboard", keyboard);
        await wait(800);
        await fits("larger text and the keyboard", "float-large-keys-" + scale);
        back();
        await until("no keyboard", () => !keyboard());
        back();
        await gone("a floating project", (n) => n.id === "float");
      }
    } finally {
      setting("system", "font_scale", "1.0");
    }
    await draft("Ask anything across your projects…");
    ok("larger text leaves room for the heading, the text and the composer");
  },

  async liveReading() {
    const id = fresh("preview");
    data.subject(id, "Live replies");
    await project(id);
    posts.length = 0;
    await liveReply(f, id, async (address) => {
      await until("a native live read", () =>
        posts.some((p) => p.endsWith("/read")),
      );
      assert.deepEqual(posts, ["inbox/" + address + "/read"]);
    });
    await byText("ok fixture-live-reply");
    await wait(700);
    assert.equal(posts.length, 1);
    ok("one native live read survives settlement");
  },

  async reading() {
    // Only the app's own requests count.
    const arrive = (name, blocks, kind) => {
      data.entries(
        ...turn("reads", name, "Request " + name, reply(name, blocks)),
      );
      data.notice("reply-" + name, "reads", name, kind);
    };
    const receipts = () => posts.filter((path) => path.endsWith("/read"));
    const unread = async (label, time = 1500) => {
      await wait(time);
      assert.deepEqual(receipts(), [], label);
    };
    const reads = async (name, label) => {
      await until(label, () => receipts().length);
      await wait(1000);
      assert.deepEqual(receipts(), [`inbox/reply-${name}/read`], label);
      posts.length = 0;
    };
    // The panel opens an unread reply at its beginning, so be there first.
    await project("reads");
    // Another case can have left it further up.
    await toEnd();
    const tall = fresh("tall");
    posts.length = 0;
    arrive(tall, 14);
    await begins(tall);
    await unread("the beginning of a long reply");
    await tap("latest");
    await byText(`Reply ${tall} ends here.`);
    await unread("its end alone");
    // Its name belongs to it, so go on until the request above is there.
    while (!seen((n) => n.text.startsWith("Request " + tall))) await drag(300);
    await drag(60);
    await unread("its beginning");
    while (!seen((n) => n.text.startsWith(`Reply ${tall} ends`))) {
      await unread("a part of it", 300);
      await drag(-300);
    }
    await drag(-200);
    await reads(tall, "a reply read page by page");
    await drawer();
    const covered = fresh("drawer");
    arrive(covered, 1);
    await unread("behind a drawer", 2500);
    back();
    await reads(covered, "after a drawer");
    await tap("more");
    await byId("close");
    const sheet = fresh("sheet");
    arrive(sheet, 1);
    await unread("behind a sheet", 2500);
    back();
    await reads(sheet, "after a sheet");
    shell("cmd", "statusbar", "expand-notifications");
    // They take more than a second on a busy machine.
    await until("the notifications", () =>
      /mCurrentFocus=.*NotificationShade/.test(shell("dumpsys", "window")),
    );
    await wait(1000);
    const shade = fresh("shade");
    arrive(shade, 1);
    await unread("behind the notifications", 2500);
    shell("cmd", "statusbar", "collapse");
    await reads(shade, "after the notifications");
    shell("input", "keyevent", 3);
    await wait(1500);
    const away = fresh("away");
    arrive(away, 1);
    await unread("in the background", 3000);
    launch();
    await reads(away, "in the foreground");
    const failed = fresh("failed");
    arrive(failed, 1, "review");
    await byText(`Reply ${failed} ends here.`);
    await unread("a failure without a visit", 2500);
    ok("a reply counts once it was visible to its end, a failure does not");
  },

  async writing() {
    await project("reads");
    const last = fresh("last");
    data.entries(...turn("reads", last, "", reply(last, 1)).slice(1));
    const end = `Reply ${last} ends here.`;
    await byText(end);
    posts.length = 0;
    // The empty composer starts in the dock. Write expands the same field.
    await byId("dock-chat");
    await tap("draft");
    await until("the keyboard", keyboard);
    await find("the focused composer", (n) => n.id === "draft" && n.focused);
    await gone("the dock", (n) => n.id === "dock-chat");
    await byText(end);
    await atEnd();
    const { height } = { height: shell("wm", "size").match(/x(\d+)/)[1] };
    assert(
      (await byId("send")).bottom < height * 0.7,
      "covered by the keyboard",
    );
    await typeText("One");
    shell("input", "keyevent", 66);
    await typeText("Two");
    await draft("One\nTwo");
    assert.deepEqual(posts, [], "Enter sent the draft");
    // A draft keeps the expanded field. The room beside Send must still
    // belong to it after the keyboard goes away.
    back();
    await until("no keyboard", () => !keyboard());
    await draft("One\nTwo");
    const { left, y } = await byId("send");
    press({ x: Math.round(left - 60 * density), y });
    await until("the keyboard again", keyboard);
    await draft("One\nTwo");
    for (let i = 0; i < 12; i++) shell("input", "keyevent", 66);
    await wait(500);
    const field = await byId("draft");
    const entries = await byId("entries");
    assert(entries.bottom <= field.top + 2, "The composer covers the text");
    assert(entries.bottom - entries.top > 80 * density, "No room for the text");
    capture("keyboard");
    await byText(end);
    back();
    await until("no keyboard", () => !keyboard());
    await wait(800);
    await byText(end);
    ok("the composer stays above the keyboard and Enter makes a new line");

    await openSample();
    await drag(400);
    await drag(400);
    // Follow a line in the upper half, which the keyboard does not cover.
    let line = reading(165 * density, 330 * density);
    await still("the keyboard", line, async () => {
      await tap("draft");
      await until("the keyboard", keyboard);
    });
    await still("a growing draft", line, () => {
      for (let i = 0; i < 4; i++) shell("input", "keyevent", 66);
    });
    await still("a closing keyboard", line, async () => {
      back();
      await until("no keyboard", () => !keyboard());
    });
    ok("the keyboard moves no text that is being read");

    // Select a part of a text. Its handles take the focus from the list.
    line = reading();
    shell("input", "swipe", line.x, line.y, line.x, line.y, 900);
    await wait(800);
    capture("selection");
    const same = await byText(line.text);
    assert(Math.abs(same.top - line.top) <= 2, "Selecting text scrolled");
    back();
    await wait(500);
    ok("a part of a text can be selected in place");

    await project("reads");
    await tap("draft");
    // Ctrl+A, then delete.
    shell("input", "keycombination", 113, 29);
    shell("input", "keyevent", 67);
    await draft("Message Reading list…");
    await typeText("For the console");
    await draft("For the console");
    await project("notes");
    shell("am", "force-stop", app);
    launch();
    await draft("Ask anything across your projects…");
    await project("reads");
    await draft("For the console");
    ok("the draft of a conversation survives the end of the process");
  },

  async sending() {
    const text = "Check the first limit";
    const created = await f.api("projects/create", {
      cwd: f.cwd,
      title: "Compiler review",
      text: "Check the parser",
    });
    const finished = (runs) =>
      f.until(
        (s) =>
          s.runs.filter(
            (r) => r.subject === created.subjectId && r.status === "completed",
          ).length === runs,
      );
    await finished(1);
    await project(created.subjectId);
    posts.length = 0;
    await tap("draft");
    await until("the keyboard", keyboard);
    await find("the focused composer", (n) => n.id === "draft" && n.focused);
    await typeText(text);
    await draft(text);
    // Ctrl and Enter of a hardware keyboard.
    shell("input", "keycombination", 113, 66);
    await byText("ok " + text);
    await finished(2);
    const empty = () =>
      find(
        "empty focused draft",
        (n) => n.id === "draft" && n.focused && /^Message/.test(n.text),
      );
    await empty();
    assert.deepEqual(
      posts.filter((path) => path.endsWith("/send")),
      [`subjects/${created.subjectId}/send`],
    );
    ok("Ctrl+Enter of a hardware keyboard sends once");

    // The message leaves the field before the daemon has it.
    const later = "Check the second limit";
    await typeText(later);
    await draft(later);
    await until("the keyboard", keyboard);
    held = new Set();
    await tap("send");
    // The live region names the whole card. Only the status beside the
    // architect should draw the words, even with Android's text contrast.
    const marks = await until("the mark", () => {
      const list = nodes();
      if (list.some((n) => n.text === "Sending…")) return list;
    });
    assert.equal(marks.filter((n) => n.label === "Sending…").length, 1);
    assert.equal(marks.filter((n) => n.text === "Sending…").length, 1);
    capture("sending");
    assert(keyboard(), "Sending closed the keyboard");
    await typeText("And the third");
    await draft("And the third");
    await wait(500);
    // Its reply can come at once, and the list follows that. Compare the
    // gap to the previous reply. Android clips bounds at the viewport and
    // can even give a row above it a bottom smaller than its top.
    const above = async () => {
      for (let i = 0; i < 4; i++) {
        const list = nodes();
        const area = list.find((n) => n.id === "entries");
        const [own, ...more] = list.filter((n) => n.text === later);
        const before = list.find((n) => n.text === "ok " + text);
        assert.equal(more.length, 0, "The message is there twice");
        assert(own && own.top > area.top && own.bottom < area.bottom);
        if (before && before.bottom > area.top && before.bottom > before.top)
          return own.top - before.bottom;
        await drag(70);
      }
      assert.fail("Could not see both messages");
    };
    const place = await above();
    release();
    await gone("mark", (n) => /Sending…/.test(n.text + n.label));
    await finished(3);
    await byText("ok " + later);
    assert(Math.abs((await above()) - place) <= 2, "The message moved");
    await draft("And the third");
    assert(keyboard(), "The answer closed the keyboard");
    assert.equal(posts.filter((path) => path.endsWith("/send")).length, 2);
    shell("input", "keycombination", 113, 29);
    shell("input", "keyevent", 67);
    await empty();
    ok("a message leaves the field at once and keeps its place");

    await typeText("Kept in the dark");
    await draft("Kept in the dark");
    back();
    await until("no keyboard", () => !keyboard());
    await draft("Kept in the dark");
    shell("cmd", "uimode", "night", "yes");
    await wait(2500);
    await draft("Kept in the dark");
    // Another font size makes Android create the activity again, so the app
    // begins at the console.
    setting("system", "font_scale", "1.3");
    await draft("Ask anything across your projects…");
    await wait(1500);
    await project(created.subjectId);
    await draft("Kept in the dark");
    await byText("ok " + text);
    capture("large-dark");
    await openSample();
    capture("large-dark-notes");
    await drag(400);
    const line = reading();
    const dark = fresh("dark");
    await still("a new message in large text", line, () =>
      add(dark, reply(dark, 5)),
    );
    // Back to the conversation before, and only then to the console.
    back();
    await draft("Kept in the dark");
    back();
    await draft("Ask anything across your projects…");
    capture("large-dark-console");
    ok("large text, the dark mode and the back action keep everything");
  },

  // Android destroys the screen for a new font size and creates another one
  // in the same process. The app may draw the old one once more in between.
  async restarting() {
    const process = () => {
      try {
        return shell("pidof", app).trim();
      } catch {
        return "none";
      }
    };
    const before = process();
    const late = fresh("late");
    add(late, reply(late, 1));
    for (let i = 0; i < 40; i++) {
      setting("system", "font_scale", i % 2 ? "1.0" : "1.3");
      data.text("reply-" + late, reply(late, 1 + (i % 5)));
      await wait((i * 97) % 700);
      assert.equal(process(), before, `The app ended after ${i + 1} restarts`);
    }
    await draft("Ask anything across your projects…");
    await project("notes");
    await toEnd();
    await byText(`Reply ${late} ends here.`);
    assert.equal(process(), before);
    ok("the app survives screens that are created again while it draws");

    // What was open went with the former screen, whose connection has ended.
    back();
    for (let i = 0; i < 12; i++) {
      await draft("Ask anything across your projects…");
      await choose("reads");
      await until("a floating project", () => floating().length);
      if (i % 3 === 2) {
        await tap("float-title");
        await find("its settings", (n) => n.id === "delete");
      }
      setting("system", "font_scale", i % 2 ? "1.0" : "1.3");
      await wait(1000);
      assert.equal(process(), before, `Round ${i + 1} ended the app`);
      await gone("a floating project", (n) => n.id === "float");
    }
    ok("the app survives a new screen while a project floats");
  },

  /** The native radio groups, the preview and the pinned Save action. */
  async appearance() {
    await project("reads");
    await tap("conversation");
    const saved = async () =>
      (await f.api()).subjects.find((s) => s.id === "reads").appearance;
    const writes = () =>
      posts.filter((path) => path === "subjects/reads/configure").length;
    const selected = (id) =>
      find("selected " + id, (n) => n.id === id && n.checked);
    const closed = () => gone("preview", (n) => n.id === "appearance-save");
    const ready = () =>
      find(
        "Save after reconnecting",
        (n) => n.id === "appearance-save" && n.enabled,
      );
    const save = async (before) => {
      // A lost connection can disable Save while the preview stays open.
      const button = await ready();
      assert.equal(writes(), before);
      press(button);
      await closed();
      assert.equal(writes(), before + 1);
    };
    await tap("appearance");
    await selected("icon-auto");
    assert.equal((await byId("appearance-save")).enabled, false);
    await tap("icon-radio");
    await selected("icon-radio");
    back();
    await closed();
    assert.equal(await saved(), undefined);
    assert.equal(writes(), 0);

    await tap("appearance");
    await selected("icon-auto");
    await tap("icon-radio");
    await tap("color-grape");
    await selected("color-grape");
    await ready();
    capture("appearance");
    await save(0);
    assert.deepEqual(await saved(), { icon: "radio", color: "grape" });

    await tap("appearance");
    await selected("icon-radio");
    await selected("color-grape");
    await tap("icon-auto");
    await tap("color-auto");
    await save(1);
    assert.equal(await saved(), undefined);
    back();
    await gone("settings", (n) => n.id === "appearance");
    ok("a conversation icon and color preview, save and return to automatic");
  },

  async license() {
    await drawer();
    await tap("settings-link");
    await tap("tab-about");
    await tap("license");
    const words = (text) => text.trim().replace(/\s+/g, " ");
    const file = words(readFileSync("LICENSE", "utf8"));
    const first = await byId("license-text");
    assert(words(first.text) === file, "the license text matches the file");
    const height = Number(shell("wm", "size").match(/x(\d+)/)[1]);
    assert(
      first.bottom - first.top > height / 2,
      "the sheet grew beyond the spinner",
    );
    capture("license-start");

    // The tree has the whole file at every position. Its visible bounds
    // stop at the scroll view's edge until the bottom padding comes into
    // view below the final paragraph. The top stays under the heading.
    const inset = Math.round(24 * density);
    await until(
      "end of the license",
      async () => {
        for (let i = 0; i < 3; i++) {
          shell(
            "input",
            "swipe",
            first.x,
            first.bottom - inset,
            first.x,
            first.top + inset,
            90,
          );
          await wait(650);
        }
        await wait(1200);
        return seen(
          (n) =>
            n.id === first.id &&
            Math.abs(n.top - first.top) <= density &&
            n.bottom > first.y &&
            n.bottom < first.bottom - 8 * density,
        );
      },
      120,
    );
    capture("license-end");
    back();
    await gone("license", (n) => n.id === "close");
    await tap("back");
    await byId("draft");
    ok("the first and last paragraphs of the license are reachable");
  },
};

try {
  adb("reverse", "tcp:" + port, "tcp:" + proxy.address().port);
  // Spinners would keep the view hierarchy from being read.
  setting("global", "transition_animation_scale", 0);
  setting("system", "font_scale", "1.0");
  shell("cmd", "uimode", "night", "no");
  try {
    adb("uninstall", app);
  } catch {}
  adb("install", apk);
  adb("logcat", "-c");
  launch();
  for (const [name, value] of [
    ["host", "127.0.0.1"],
    ["port", port],
    ["token", token],
  ]) {
    await tap(name);
    // Let the keyboard finish changing fields before injecting hardware keys.
    const here = (n) => n.id === name && n.focused;
    await find(name + " focus", here);
    if (name === "port") shell("input", "keyevent", 123, ...Array(5).fill(67));
    const text = String(value);
    await typeText(text);
    // Keep the secret masked. Authentication verifies its contents.
    await find(
      name + " input",
      (n) =>
        here(n) &&
        (name === "token" ? n.text.length === text.length : n.text === text),
    );
  }
  back();
  await tap("connect");
  await byId("draft");

  if (linked) {
    const { linkedReading } = await import("./linked-reading.mjs");
    await linkedReading(f, listen, token, {
      tap,
      byId,
      byText,
      gone,
      posts,
      until,
      ok,
    });
  } else {
    for (const [name, run] of Object.entries(cases))
      if (!only || only.split(",").includes(name)) await run();
  }

  const log = adb("logcat", "-d");
  assert(!log.includes(token), "The log contains the token");
  const errors = log
    .split("\n")
    .filter((l) => /ReactNativeJS|AndroidRuntime/.test(l) && / [EF] /.test(l));
  assert.deepEqual(errors, []);
  ok("no error in the log");
} finally {
  await f.close();
  fast.close();
  proxy.close();
  for (const peer of peers) peer.destroy();
  for (const restore of [
    () => setting("system", "font_scale", "1.0"),
    () => setting("global", "transition_animation_scale", 1),
    () => shell("cmd", "uimode", "night", "no"),
    () => adb("reverse", "--remove", "tcp:" + port),
  ])
    try {
      restore();
    } catch {}
}
