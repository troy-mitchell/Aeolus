import type { Issue } from "../../contracts/environment.ts";
import { filesDigest } from "../../core/web-client.ts";

/** The bytes of a client by public name, such as "/" or "/page.css". */
export type ClientFiles = ReadonlyMap<string, Buffer>;

/** The files that a page of the browser client loads from its own listener. */
export function pageFiles(page: Buffer) {
  const names = String(page).matchAll(/\b(?:src|href)="(\/[^"/][^"\s]*)"/g);
  return [...new Set(Array.from(names, ([, name]) => name))];
}

/** What web/build.json says about its sources and about its files. */
export function buildRecord(body: Buffer | undefined) {
  const digest = (value: unknown) =>
    typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
      ? value
      : undefined;
  try {
    const { inputs, outputs } = JSON.parse(String(body));
    return { inputs: digest(inputs), outputs: digest(outputs) };
  } catch {
    return {}; // An unreadable record says nothing.
  }
}

// The names of web-files.ts, which also marks the page of a trusted listener.
function original(files: ClientFiles) {
  return Array.from(files, ([name, body]): [string, Buffer] =>
    name === "/"
      ? [
          "index.html",
          Buffer.from(String(body).replace("<html data-tailnet ", "<html ")),
        ]
      : [decodeURI(name.slice(1)), body],
  );
}

/**
 * Judge a client by its bytes, either those a daemon loaded or those its
 * listener sent. `inputs` identifies the sources that it has to match. Without
 * a `complete` list of files only those that the page names can be checked.
 */
export function servedIssue(
  files: ClientFiles,
  inputs: string | undefined,
  complete = true,
): Extract<Issue, "missing" | "damaged" | "outdated"> | undefined {
  const page = files.get("/");
  if (!page) return "missing";
  const named = pageFiles(page);
  const record = buildRecord(files.get("/build.json"));
  if (
    !named.some((name) => name.endsWith(".js")) ||
    named.some((name) => !files.get(name)?.length) ||
    (complete &&
      record.outputs &&
      record.outputs !== filesDigest(original(files)))
  )
    return "damaged";
  return record.outputs && record.inputs && record.inputs === inputs
    ? undefined
    : "outdated";
}
