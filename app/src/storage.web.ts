import { decodeSaved, encodeSaved, type Saved } from "../../client/saved.js";
import type { Area } from "./storage";

// A saved address, only for the app's own setup in a browser. The sign-in of
// a page keeps its credentials in access.web.ts.
const key = "aeolus.connections";
export async function load() {
  return decodeSaved(sessionStorage.getItem(key));
}
export async function save(connection: Saved) {
  sessionStorage.setItem(key, encodeSaved(connection));
}
export async function forget() {
  sessionStorage.removeItem(key);
}

const over = (area: Storage, prefix: string): Area => ({
  get: (key) => area.getItem(prefix + key),
  set: (key, value) => area.setItem(prefix + key, value),
  remove: (key) => area.removeItem(prefix + key),
  keys: () =>
    Object.keys(area)
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length)),
});
export const device = over(localStorage, "");
// Drafts last as long as the tab. A page belongs to one daemon and keeps the
// names that earlier versions of it used.
export const scoped = (origin: string) =>
  over(
    sessionStorage,
    process.env.EXPO_PUBLIC_AEOLUS_ADDRESS === "1" ? origin + " " : "",
  );
