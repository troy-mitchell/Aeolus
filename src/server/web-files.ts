import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, relative } from "node:path";

export type WebFile = { type: string; body: Buffer; immutable?: boolean };

const types: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
};

/**
 * Read every public file once. Requests are compared with these names and
 * never become a path. `unbuilt` answers any other page request in a checkout
 * without a browser client.
 */
export function webFiles(
  root: string,
  { trusted = false, language = "en" } = {},
) {
  const files = new Map<string, WebFile>();
  function add(name: string, path: string, type = types[extname(path)]) {
    files.set(name, {
      type: type ?? "application/octet-stream",
      body: readFileSync(join(root, path)),
      // The bundler names these after their content.
      immutable: /^\/_expo\/.+-[0-9a-f]{32}\.\w+$/.test(name),
    });
  }
  const has = (path: string) => existsSync(join(root, path));
  const built = has("web/index.html");
  if (built)
    for (const entry of readdirSync(join(root, "web"), {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!entry.isFile()) continue;
      const path = relative(root, join(entry.parentPath, entry.name));
      const name = encodeURI(path.slice("web".length));
      add(name === "/index.html" ? "/" : name, path);
    }
  // The app can read the bundled notices even without a browser build.
  else
    for (const name of ["lucide", "instrument"]) {
      const file = "/" + name + "-license.txt";
      if (has("app/public" + file)) add(file, "app/public" + file);
    }
  add("/license", "LICENSE", types[".txt"]);
  const page = files.get("/");
  if (page && trusted)
    page.body = Buffer.from(
      page.body.toString().replace("<html ", "<html data-tailnet "),
    );
  return { files, unbuilt: built ? undefined : unbuilt(root, language) };
}

function unbuilt(root: string, language: string): WebFile {
  const labels =
    language === "zh-CN"
      ? JSON.parse(readFileSync(join(root, "ui/zh-CN.json"), "utf8"))
      : {};
  const tr = (key: string) => labels[key] ?? key;
  return {
    type: types[".html"],
    body: Buffer.from(`<!doctype html>
<html lang="${language}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <title>Aeolus</title>
  </head>
  <body>
    <h1>${tr("The browser client is not built")}</h1>
    <p>${tr("Run this command in the Aeolus checkout when the daemon is idle. It builds the client first.")}</p>
    <pre>./bin/aeolus daemon restart</pre>
    <p>${tr("The daemon, the terminal and the mobile app work without it.")}</p>
  </body>
</html>
`),
  };
}
