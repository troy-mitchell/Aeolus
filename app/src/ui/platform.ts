import { useEffect } from "react";
import { BackHandler, Linking, Platform } from "react-native";
import type { GestureResponderEvent, TextProps, TextStyle } from "react-native";

export const nativeDriver = true;

/** The platform's own monospace font. */
export const mono = Platform.select({ ios: "Menlo", default: "monospace" });

/** Only these keep a code line from wrapping. */
export const unwrapped: TextStyle = {};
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
