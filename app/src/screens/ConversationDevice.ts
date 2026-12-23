import { useEffect, useState } from "react";
import {
  AppState,
  DeviceEventEmitter,
  Platform,
  type ScrollViewInstance,
  type TextInputProps,
} from "react-native";

/** How far a list is scrolled, if that is known without waiting for an event. */
export const offset = (_list: ScrollViewInstance): number | undefined =>
  undefined;

/**
 * Hold the child at `index` in place while the content of a scroll view
 * changes. React Native does it in the same frame as the change, through
 * maintainVisibleContentPosition.
 */
export const holdChild = (_list: ScrollViewInstance, _index: number) => {};
/** Hold it also when a row changes by itself. */
export const holdAlways = (_list: ScrollViewInstance) => () => {};

/** Whether the user can see the app and works with it. */
export function useForeground() {
  const [active, setActive] = useState(AppState.currentState === "active");
  const [focused, setFocused] = useState(true);
  useEffect(() => {
    const events = [
      AppState.addEventListener("change", (state) =>
        setActive(state === "active"),
      ),
      // Android keeps an app active below its notifications.
      ...(Platform.OS === "android"
        ? [
            AppState.addEventListener("blur", () => setFocused(false)),
            AppState.addEventListener("focus", () => setFocused(true)),
          ]
        : []),
    ];
    return () => events.forEach((event) => event.remove());
  }, []);
  return active && focused;
}

/**
 * Call `send` for Ctrl+Enter and Cmd+Enter of a hardware keyboard while the
 * field has the focus. plugins/keys.js reports them on Android. iOS reports
 * no modifier, so there the keys only make a new line.
 */
export function useSendKey(
  send: () => void,
  focused: boolean,
): Pick<TextInputProps, "onKeyPress"> {
  useEffect(() => {
    if (!focused) return;
    const events = DeviceEventEmitter.addListener("aeolusSend", send);
    return () => events.remove();
  }, [send, focused]);
  return {};
}
