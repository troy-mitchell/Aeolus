import { decodeSaved, encodeSaved, type Saved } from "../../client/saved.js";
import { mirrored } from "../../client/kept.js";
import { placesKey } from "../../client/position.js";
import { keeps, local, tab } from "./browser";
import type { Area, Store } from "./storage";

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

export const device: Store = local;

// The app's own setup can change its address. It keeps everything in the tab.
const under = (prefix: string): Area => ({
  get: (key) => tab.get(prefix + key),
  set: (key, value) => tab.set(prefix + key, value),
  remove: (key) => tab.remove(prefix + key),
  drop: (key) => tab.remove(prefix + key),
  keys: () =>
    tab
      .keys()
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length)),
  watch: () => () => {},
});
// A page belongs to one daemon and keeps the names that earlier versions of it
// used.
const page = mirrored(tab, local, keeps, [placesKey]);

export const scoped = (origin: string): Area =>
  process.env.EXPO_PUBLIC_AEOLUS_ADDRESS === "1"
    ? under(origin + " ")
    : {
        ...page,
        watch(key, change) {
          // Only other tabs cause this event.
          const listen = (event: StorageEvent) => {
            if ((event.key ?? key) === key && page.shows(key)) change();
          };
          window.addEventListener("storage", listen);
          return () => window.removeEventListener("storage", listen);
        },
      };
