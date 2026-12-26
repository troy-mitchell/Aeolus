import { useEffect, useRef, useState } from "react";
import {
  AppState,
  DeviceEventEmitter,
  Platform,
  type PressableProps,
  type ScrollViewInstance,
  type TextInputInstance,
  type TextInputProps,
  type ViewProps,
  type ViewStyle,
} from "react-native";
import { tr } from "../../../client/text.js";
import type { Cursor } from "./ConversationVisits";

/** How far a list is scrolled, if that is known without waiting for an event. */
export const offset = (_list: ScrollViewInstance): number | undefined =>
  undefined;

/**
 * Hold the child at `index` in place while the content of a scroll view
 * changes. React Native does it in the same frame as the change, through
 * maintainVisibleContentPosition.
 */
export const holdChild = (
  _list: ScrollViewInstance,
  _index: number,
  _follows: boolean,
) => {};
/**
 * Hold it also when a row changes by itself, as in a browser when a font
 * arrives after the text. Here a text has its height at once. `changed` has to
 * measure the rows and hold the child at `index`. It learns the height of the
 * list, because the event about that comes later. `taken` reports that the
 * reader scrolls, where the scroll view does not tell a hand from a command.
 * It returns whether the list was moving by itself, which then has to stop.
 */
export const holdAlways =
  (
    _list: ScrollViewInstance,
    _taken: () => boolean,
    _changed: (index: number, height: number) => void,
  ) =>
  () => {};

/** Up to how many rows are mounted wherever the reader is. */
export const complete = 0;
/** Whether a text is selected that has to stay mounted. */
export const selecting = () => false;

/** Calls back before the app can end without another word. */
export function useAway(leaves: () => void) {
  const latest = useRef(leaves);
  latest.current = leaves;
  useEffect(() => {
    const events = AppState.addEventListener("change", (state) => {
      if (state !== "active") latest.current();
    });
    return () => events.remove();
  }, []);
}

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

/** What the keys of the composer do. */
export type Keys = {
  send: () => void;
  /** Whether the button that does the same can be pressed. */
  enabled: boolean;
  /** Use the mode of Ctrl+E or Ctrl+X. False leaves the key its effect. */
  shortcut: (key: string) => boolean;
};
/**
 * Listen to a hardware keyboard while the field has the focus.
 * plugins/keys.js reports Ctrl+Enter and Cmd+Enter on Android. iOS (untested)
 * reports no modifier, so there the keys only make a new line.
 */
export function useKeys(
  { send, enabled }: Keys,
  focused: boolean,
): Pick<TextInputProps, "onKeyPress"> {
  const latest = useRef({ send, enabled });
  latest.current = { send, enabled };
  useEffect(() => {
    if (!focused) return;
    const events = DeviceEventEmitter.addListener("aeolusSend", () => {
      if (latest.current.enabled) latest.current.send();
    });
    return () => events.remove();
  }, [focused]);
  return {};
}
/** Continue writing after a message was sent. The app never left the field. */
export const resume = (_field: TextInputInstance | null) => {};
/** Continue in the field that takes the place of another one, where it was. */
export function carry(
  field: TextInputInstance | null,
  { focused, selection }: Cursor,
) {
  if (!focused) return;
  field?.focus();
  if (selection) field?.setSelection(selection.start, selection.end);
}

/** What the text of a folded message is, which unfolds its turn. */
export const folded = (label: string): PressableProps => ({
  accessibilityRole: "button",
  accessibilityLabel: label,
  accessibilityHint: tr("Expand turn"),
});

// A mouse, a keyboard and a wide window need the following only in a browser.

/**
 * Free room above the first row and below the composer. A `floating`
 * conversation is as narrow as on a phone.
 */
export const useRoom = (_floating?: boolean) => ({ above: 16, below: 10 });
/** The composer's border while something in it has the focus. */
export const useFrame = (): ViewStyle | undefined => undefined;
/**
 * Whether a mouse or the focus is on a row, which then shows its copy action.
 * Undefined where nothing can rest on it. Spread `events` on the row.
 */
export const useNear = (): { near?: boolean; events: ViewProps } => near;
const near = { events: {} };
/**
 * The control that a sheet is about takes the focus. A key that was held
 * down since before presses nothing. Spread the result on a View around it.
 */
export const useFirst = (): ViewProps => near.events;
