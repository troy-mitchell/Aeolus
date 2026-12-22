import * as SecureStore from "expo-secure-store";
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
