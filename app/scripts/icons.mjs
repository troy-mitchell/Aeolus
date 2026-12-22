// Draw the app icon and the splash from the shared mark and colors. The PNGs
// are committed. Run this again after a change of either and look at them.
// Usage from the checkout root, with the daemon's dependencies installed:
//   CHROME_BIN=/usr/bin/chromium node app/scripts/icons.mjs
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { icon } from "../../client/icons.js";
import { dark, light } from "../../client/theme.js";

const assets = fileURLToPath(new URL("../assets/", import.meta.url));

/** `size` is the picture and `side` the mark in its middle, both in pixels. */
function picture(size, side, stroke, color, background) {
  const whole = (24 * size) / side;
  const free = (24 - whole) / 2;
  const shapes = icon("wind").map(([tag, attributes]) => {
    const list = Object.entries(attributes).map(([k, v]) => `${k}="${v}"`);
    return `<${tag} ${list.join(" ")}/>`;
  });
  return `<style>body{margin:0}svg{display:block}</style>
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"
  viewBox="${free} ${free} ${whole} ${whole}" fill="none" stroke="${color}"
  stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round"
  style="background:${background ?? "transparent"}">${shapes.join("")}</svg>`;
}

const pictures = {
  // iOS, and Android before 8.0. iOS rounds the corners itself.
  icon: [1024, 640, 1.8, light.bg, light.ink],
  // Android's adaptive layer, 108 points at four pixels. A launcher may cut
  // off everything outside of a circle of 66 points. It draws the themed
  // icon from the same shape.
  "icon-mark": [432, 216, 1.8, light.bg],
  // 288 points at three pixels. Android 12 shows a circle of 192 points.
  "splash-light": [864, 288, 1.6, light.ink],
  "splash-dark": [864, 288, 1.6, dark.ink],
};

const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ?? "/usr/bin/chromium",
});
try {
  for (const [name, args] of Object.entries(pictures)) {
    const [size] = args;
    const page = await browser.newPage({
      viewport: { width: size, height: size },
    });
    await page.setContent(picture(...args));
    const path = assets + name + ".png";
    await page.screenshot({ path, omitBackground: true });
    await page.close();
  }
} finally {
  await browser.close();
}
