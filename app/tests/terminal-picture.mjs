// A picture of the terminal client, as a plain terminal window.
//
// The client runs in a tmux server of its own that nobody is attached to. It
// therefore marks no reply as read. tmux 3.1 or newer is needed.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { stripVTControlCharacters, promisify } from "node:util";

const run = promisify(execFile);
/** The palette of tui/src/theme.rs, with the 16 colors that belong to it. */
const ink = "#c0caf5";
const paper = "#1a1b26";
const palette = (
  "15161e f7768e 9ece6a e0af68 7aa2f7 bb9af7 7dcfff a9b1d6 " +
  "414868 f7768e 9ece6a e0af68 7aa2f7 bb9af7 7dcfff c0caf5"
).split(" ");
/** One cell in CSS pixels. Both are whole pixels at twice the density. */
const cell = { width: 8.5, height: 17 };
const wide =
  /\p{Emoji_Presentation}|[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/u;

function indexed(n) {
  if (n < 16) return "#" + palette[n];
  if (n > 231) return `rgb(${Array(3).fill(8 + (n - 232) * 10)})`;
  const level = (part) => (part % 6 ? 55 + (part % 6) * 40 : 0);
  return `rgb(${[36, 6, 1].map((size) => level(Math.floor((n - 16) / size)))})`;
}

const on = { 1: "bold", 2: "dim", 3: "italic", 4: "line", 7: "swap", 9: "out" };
const colors = { 38: "fg", 48: "bg", 58: "underline" };

/** The style after one SGR sequence. */
function styled(before, sequence) {
  let style = { ...before };
  const codes = sequence.split(";").map(Number);
  while (codes.length) {
    const n = codes.shift();
    if (n === 0) style = {};
    else if (n === 22) style.bold = style.dim = false;
    else if (on[n]) style[on[n]] = true;
    else if (on[n - 20]) style[on[n - 20]] = false;
    else if (colors[n]) {
      const rgb = codes.shift() === 2;
      const color = rgb ? `rgb(${codes.splice(0, 3)})` : indexed(codes.shift());
      style[colors[n]] = color;
    } else if (n === 39 || n === 49) delete style[colors[n - 1]];
    else if (n >= 90) style[n < 100 ? "fg" : "bg"] = indexed((n % 10) + 8);
    else if (n >= 30) style[n < 40 ? "fg" : "bg"] = indexed(n % 10);
  }
  return style;
}

/** Each character in a box of its own, so that no font moves the next one. */
function box(character, style) {
  let { fg = ink, bg = paper } = style;
  if (style.swap) [fg, bg] = [bg, fg];
  if (style.dim) fg = `color-mix(in srgb, ${fg} 60%, ${bg})`;
  if (bg === paper) bg = "none";
  const names = Object.keys(style).filter((name) => style[name] === true);
  if (wide.test(character)) names.push("wide");
  if (/[\u2500-\u259f]/.test(character)) names.push("frame");
  const text = character.replace(/[&<]/, (c) => `&#${c.charCodeAt()};`);
  return `<i class="${names.join(" ")}" style="color:${fg};background:${bg}">${text}</i>`;
}

function html(screen, columns) {
  const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });
  let style = {};
  let cells = "";
  // Odd parts are SGR sequences. tmux carries a style into the next row.
  screen.split(/\x1b\[([\d;]*)m/).forEach((part, i) => {
    if (i % 2) style = styled(style, part);
    else
      for (const { segment } of graphemes.segment(part))
        cells += segment === "\n" ? "<br>" : box(segment, style);
  });
  return `<!doctype html><meta charset="utf-8"><style>
    body { margin: 0; }
    main { width: ${columns * cell.width}px; padding: 0 10px 10px;
      border: 1px solid #343a55; border-radius: 10px; overflow: hidden;
      background: ${paper}; white-space: pre;
      font: 14.1px/${cell.height}px "DejaVu Sans Mono", monospace; }
    header { display: flex; align-items: center; gap: 8px; height: 30px;
      margin: 0 -10px 8px; padding: 0 12px; background: #15161e; }
    header b { width: 11px; height: 11px; border-radius: 50%; background: #3b4261; }
    header span { flex: 1; margin-right: 49px; text-align: center;
      color: #737aa2; font-size: 12.5px; }
    i { float: left; width: ${cell.width}px; height: ${cell.height}px; font-style: normal; }
    br { clear: left; }
    .wide { width: ${2 * cell.width}px; }
    /* These glyphs end a little before the cell does. */
    .frame { scale: 1.06; }
    .bold { font-weight: bold; } .italic { font-style: italic; }
    .line { text-decoration: underline; } .out { text-decoration: line-through; }
    </style><main><header><b></b><b></b><b></b><span>aeolus</span></header>${cells}</main>`;
}

/**
 * Start `binary` on the daemon behind `socket`, press `keys` (names of tmux
 * send-keys) and return the picture with its text. `shows` is a text that the
 * client displays from the start to the end. Every key has to change the
 * screen, or the picture fails.
 */
export async function terminalPicture(
  browser,
  { binary, socket, columns, rows, keys = [], shows },
) {
  const dir = mkdtempSync(join(tmpdir(), "ae-term-"));
  // The client keeps drafts next to its socket. Give it a place of its own.
  symlinkSync(socket, join(dir, "s.sock"));
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    SHELL: "/bin/sh",
    LC_ALL: "C.UTF-8",
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    AEOLUS_HOME: join(dir, "home"),
    AEOLUS_SOCKET: join(dir, "s.sock"),
  };
  // Never block this process. It can be the one that answers the client.
  const tmux = async (...args) =>
    (await run("tmux", ["-S", join(dir, "tmux"), ...args], { env })).stdout;
  /** Wait for two equal screens in a row that differ from the one before. */
  async function settled(before, step) {
    const end = Date.now() + 10_000;
    for (let last; ; await sleep(150)) {
      const screen = await tmux("capture-pane", "-p", "-e", "-N");
      const text = stripVTControlCharacters(screen);
      // Running clocks change no more than numbers and the space after them.
      const still = screen
        .replace(/(\x1b\[[\d;]*m)|\d+/g, (_, style) => style ?? "0")
        .replace(/ +/g, " ");
      if (still === last && still !== before && text.includes(shows))
        return { screen, text, still };
      assert(Date.now() < end, `the terminal is not ready ${step}:\n${text}`);
      last = still;
    }
  }
  let shown;
  try {
    // What the client says before it fails stays on the screen.
    const start =
      "-f /dev/null start-server ; set -g status off ; " +
      `set -g remain-on-exit on ; new-session -d -x ${columns} -y ${rows} env`;
    await tmux(...start.split(" "), binary);
    shown = await settled(undefined, "after the start");
    for (const key of keys) {
      await tmux("send-keys", key);
      shown = await settled(shown.still, "after " + key);
    }
  } finally {
    await tmux("kill-server").catch(() => {});
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
  const page = await browser.newPage({
    viewport: { width: 1600, height: 1200 },
    deviceScaleFactor: 2,
  });
  try {
    await page.setContent(html(shown.screen, columns));
    const image = await page.locator("main").screenshot({
      omitBackground: true,
    });
    return { image, text: shown.text.replace(/ +$/gm, "") };
  } finally {
    await page.close();
  }
}
