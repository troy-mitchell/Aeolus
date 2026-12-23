import { useEffect, type Ref } from "react";
import { BackHandler, Linking, Platform } from "react-native";
import type {
  GestureResponderEvent,
  PressableProps,
  TextProps,
  TextStyle,
  ViewProps,
} from "react-native";

export const nativeDriver = true;

/** The platform's own font. */
export const sans: TextStyle = {};
/** The platform's own monospace font. */
export const mono = Platform.select({ ios: "Menlo", default: "monospace" });

/** Only these keep a code line from wrapping. */
export const unwrapped: TextStyle = {};
/** A cut text does not spend its few lines on line breaks in a browser. */
export const flowing: TextStyle = {};
/** Lets a multi-line field grow. The native ones do so by themselves. */
export const growing: TextStyle = {};
/** Fields show the focus with their border. */
export const field: TextStyle = {};

/** Properties of a text that opens an address in the system browser. */
export const link = (href: string): TextProps => ({
  onPress: () => void Linking.openURL(href).catch(() => {}),
});

/** Whether a finger moved, not a mouse that may be selecting text. */
export const touched = (_event: GestureResponderEvent) => true;

// A mouse and a keyboard need the following only in a browser.

/** Show `text` beside a resting mouse. Spread the result on a View or Text. */
export const useTip = (_text?: string): { ref?: Ref<any> } => ({});
/** The same for a control, which also answers the space bar and keeps focus. */
export const usePress = (
  _tip?: string,
  _disabled?: boolean,
): Omit<PressableProps, "style"> => ({});
/** A Text with fewer lines than its content shows all of it that way. */
export const cut: TextProps = {};
/** Let the arrow keys choose between the tabs or radio buttons in this View. */
export const tabKeys: ViewProps = {};
/** The area around a sheet or a drawer. A press there closes it. */
export const veil: PressableProps = {};
/**
 * Hide what is `covered` from screen readers, and keep the keyboard out of it.
 * The focus moves into a surface that opens `above` others and returns to
 * where it was. Spread the result on the View around each surface.
 */
export const useSurface = (covered: boolean, _above = false): ViewProps => ({
  "aria-hidden": covered,
});

/** Tell a screen reader that a sheet or a question is a dialog. */
export const dialog = (_title: string): ViewProps => ({});

/** Call `back` for the system back action until the component unmounts. */
export function useSystemBack(back: () => boolean) {
  useEffect(() => {
    // Android can mount the app again before the old one unmounts, for
    // example for a new font size. BackHandler keeps a function only once, so
    // the old one would remove it for both.
    const events = BackHandler.addEventListener("hardwareBackPress", () =>
      back(),
    );
    return () => events.remove();
  }, [back]);
}
