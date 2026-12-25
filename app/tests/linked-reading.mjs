// Optional three-client check for conversation-emulator.mjs. A private
// tmux socket and an attached control client give the TUI foreground focus.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright-core";
import { PAUSE } from "../../client/reading.js";
import { connect, navigate, settled } from "../../tests/browser-client.mjs";
import { liveReply } from "./conversation-data.mjs";

async function terminal(dir, until, run) {
  const env = {
    HOME: dir,
    PATH: process.env.PATH,
    TERM: "xterm-256color",
    LC_ALL: "C.UTF-8",
    SHELL: "/bin/sh",
    AEOLUS_HOME: dir + "/state",
    AEOLUS_SOCKET: dir + "/state/aeolusd.sock",
    AEOLUS_CONFIG: dir + "/config/config.json",
  };
  const socket = ["-S", dir + "/tui.sock"];
  const tmux = (...args) =>
    execFileSync("tmux", [...socket, ...args], {
      env,
      encoding: "utf8",
      timeout: 4000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  const screen = () => tmux("capture-pane", "-p");
  const visible = (text) =>
    until("terminal " + text, () => screen().includes(text));
  const key = (...keys) => tmux("send-keys", ...keys);
  const open = async () => {
    if (screen().includes("Subjects")) {
      key("Space", "e");
      await until(
        "closed terminal sidebar",
        () => !screen().includes("Subjects"),
      );
    }
    key("Space", "e");
    await until("focused terminal sidebar", () =>
      screen().trimEnd().split("\n").at(-1).includes("Subjects"),
    );
    key("Enter");
  };
  const binary = resolve(
    process.env.CARGO_TARGET_DIR || "tui/target",
    "debug/aeolus-tui",
  );
  tmux(
    "-f",
    "/dev/null",
    "new-session",
    "-d",
    "-x",
    "140",
    "-y",
    "42",
    "env",
    binary,
  );
  const client = spawn(
    "tmux",
    [...socket, "-C", "attach-session", "-f", "ignore-size"],
    { env, stdio: ["pipe", "ignore", "ignore"] },
  );
  try {
    await until(
      "attached terminal",
      () => tmux("display-message", "-p", "#{session_attached}").trim() === "1",
    );
    await visible("Unread 0");
    await run({ visible, open, key });
  } finally {
    try {
      tmux("kill-server");
    } catch {
      /* The last pane has closed. */
    }
    client.stdin.end();
    if (client.exitCode === null) client.kill();
  }
}

export async function linkedReading(f, listen, token, phone) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN,
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 1400, height: 900 },
      reducedMotion: "reduce",
    });
    const writes = [];
    page.on("request", (request) => {
      if (request.method() === "POST")
        writes.push(new URL(request.url()).pathname);
    });
    await connect(page, listen, token);
    await phone.tap("projects");
    await phone.byId("panel-left");
    await terminal(f.dir, phone.until, async (tui) => {
      await liveReply(f, "shared", async () => {
        await tui.visible("Running 1");
        // Leave both folded readers in place for longer than one read.
        await wait(PAUSE * 2);
        assert(!(await f.api()).runs[0].interimReply.read);
        await tui.open();
        await tui.visible("ok fixture-live-reply");
      });
      await tui.visible("Completed");
      await tui.visible("Unread 0");
      tui.key("Escape");
      await tui.visible("To Console");
      await phone.byId("subject-shared");
      await page.getByTestId("subject-shared").waitFor();
      assert.deepEqual(writes, []);
      assert.deepEqual(phone.posts, []);
      phone.ok("only the terminal read the live reply and it stayed read");

      async function arrive(text) {
        const { runId } = await f.api("subjects/shared/send", { text });
        const snapshot = await f.until((s) =>
          s.inbox.some((i) => i.source === runId),
        );
        assert.equal(snapshot.inbox.length, 1);
        const id = snapshot.inbox[0].id;
        await tui.visible("Unread 1");
        await page.getByTestId("notice-" + id).waitFor();
        await phone.byId("notice-" + id);
        return id;
      }
      async function cleared(id) {
        await f.until((s) => s.inbox.length === 0);
        await tui.visible("Unread 0");
        await page.getByTestId("notice-" + id).waitFor({ state: "detached" });
        await phone.gone("phone notice", (n) => n.id === "notice-" + id);
      }
      const first = await arrive("from browser");
      await navigate(page, "notice-" + first);
      await cleared(first);
      assert.deepEqual(writes, ["/v1/inbox/" + first + "/read"]);
      assert.deepEqual(phone.posts, []);
      phone.ok("a browser read reached both peers");
      await navigate(page, "main-link");
      await settled(page);

      const second = await arrive("from phone");
      await phone.tap("notice-" + second);
      await f.until((s) => s.inbox.length === 0);
      await phone.byText("ok from phone");
      await phone.tap("close");
      await phone.tap("projects");
      await phone.byId("panel-left");
      await cleared(second);
      assert.deepEqual(phone.posts, ["inbox/" + second + "/read"]);
      assert.equal(writes.length, 1);
      phone.ok("an Android read reached both peers");
      await phone.tap("main-link");
      await phone.byId("draft");
      await phone.tap("projects");
      await phone.byId("panel-left");

      const third = await arrive("from terminal");
      await tui.open();
      await tui.visible("ok from terminal");
      await cleared(third);
      assert.equal(phone.posts.length, 1);
      assert.equal(writes.length, 1);
      phone.ok("a terminal read reached both peers without duplicate writes");
      await f.restart();
      const after = await f.api();
      assert.equal(after.inbox.length, 0);
      assert.equal(
        after.runs.filter((r) => r.status === "completed").length,
        4,
      );
      phone.ok("all four replies stayed read across restart");
    });
  } finally {
    await browser.close();
  }
}
