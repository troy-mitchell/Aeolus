import { useSyncExternalStore } from "react";
import { Keyboard, Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { store } from "./store";

const keyboard = store(false);
// iOS announces the change before the keyboard moves, Android after it. The
// iOS branch is untested.
const [shown, hidden] =
  Platform.OS === "ios"
    ? (["keyboardWillShow", "keyboardWillHide"] as const)
    : (["keyboardDidShow", "keyboardDidHide"] as const);
Keyboard.addListener(shown, () => keyboard.set(true));
Keyboard.addListener(hidden, () => keyboard.set(false));

export const useKeyboard = () =>
  useSyncExternalStore(keyboard.subscribe, keyboard.get, keyboard.get);

/** Room to keep free at the lower edge. The keyboard covers the system's bar. */
export function useBottom() {
  const { bottom } = useSafeAreaInsets();
  return useKeyboard() ? 0 : bottom;
}
