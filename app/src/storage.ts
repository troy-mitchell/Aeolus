import * as SecureStore from "expo-secure-store";
import { Storage } from "expo-sqlite/kv-store";
import { decodeSaved, encodeSaved, type Saved } from "../../client/saved.js";

const key = "aeolus.connections";
// Keep the token on this device: no iCloud Keychain and no device transfer.
const options = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export async function load() {
  return decodeSaved(await SecureStore.getItemAsync(key, options));
}
export async function save(connection: Saved) {
  await SecureStore.setItemAsync(key, encodeSaved(connection), options);
}
export async function forget() {
  await SecureStore.deleteItemAsync(key, options);
}

/** Ordinary values. They never hold the token. */
export type Store = {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
};
/** Drafts and unconfirmed sends. The tabs of a browser can share them. */
export type Drafts = Store & {
  /** Calls back when another tab changes a value that this one only shows. */
  watch(key: string, change: () => void): () => void;
};
/** What client/stored.js needs below it. */
export type Area = Drafts & {
  keys(): string[];
  /** Remove a value for all tabs, also one that another tab wrote. */
  drop(key: string): void;
};

/** Preferences of this device. They stay after signing out. */
export const device: Store = {
  get: (key) => Storage.getItemSync(key),
  set: (key, value) => Storage.setItemSync(key, value),
  remove: (key) => void Storage.removeItemSync(key),
};

/** What the app keeps for one daemon, also after a restart. */
export const scoped = (origin: string): Area => ({
  get: (key) => device.get(origin + " " + key),
  set: (key, value) => device.set(origin + " " + key, value),
  remove: (key) => device.remove(origin + " " + key),
  drop: (key) => device.remove(origin + " " + key),
  keys: () =>
    Storage.getAllKeysSync()
      .filter((key) => key.startsWith(origin + " "))
      .map((key) => key.slice(origin.length + 1)),
  // Nothing else writes here.
  watch: () => () => {},
});
