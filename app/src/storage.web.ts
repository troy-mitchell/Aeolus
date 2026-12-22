import { decodeSaved, encodeSaved, type Saved } from "../../client/saved.js";
import type { Store } from "./storage";

// Like the browser client: a token and drafts last as long as the tab.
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

const over = (area: Storage, prefix: string): Store => ({
  get: (key) => area.getItem(prefix + key),
  set: (key, value) => area.setItem(prefix + key, value),
  remove: (key) => area.removeItem(prefix + key),
});
export const device = over(localStorage, "");
export const scoped = (origin: string) => over(sessionStorage, origin + " ");
