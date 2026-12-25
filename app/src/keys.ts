import type { TextInputProps } from "react-native";
import type { Name } from "../../client/keys.js";

// The keys of `client/keys.js` work in a browser only. The app has none of
// them, so everything here does nothing.

/**
 * What a layer of the screen does for each key. A function returns false if it
 * has nothing to do. Then the browser gets the press. `repeat` is a key that is
 * held down, which only the two that move ever hear of.
 */
export type Does = Partial<Record<Name, (repeat: boolean) => boolean>>;

/**
 * Answer the keys while this layer is the topmost one: the screen, what floats
 * above it or a sheet. What covers the layer without being one, such as a
 * drawer, makes it not `active`.
 */
export const useShortcuts = (_does: Does, _active = true) => {};
/**
 * The key of an action for a tip, unless it does not work now. A screen reader
 * says it as well, so there is none without a keyboard.
 */
export const useHint = (_name: Name): string | undefined => undefined;
/** Whether there is a keyboard, or something that comes with one. */
export const useHardware = () => false;

/** Sends the answer in a field. Spread the result on it. */
export const submitKey = (
  _send: () => void,
): Pick<TextInputProps, "onKeyPress"> => ({});

/** Give the focus to the list of projects once nothing covers it. */
export const seek = () => {};
/** Mount in that list. */
export const useSought = (_covered: boolean) => {};
