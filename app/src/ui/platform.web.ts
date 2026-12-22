import { useEffect } from "react";
import type { GestureResponderEvent, TextProps, TextStyle } from "react-native";

export const nativeDriver = false;

export const mono = "ui-monospace, Menlo, Consolas, monospace";

// react-native-web passes these to the page. React Native's types omit them.
export const unwrapped = { whiteSpace: "pre" } as TextStyle;
export const growing = { fieldSizing: "content" } as TextStyle;
export const field = { outlineStyle: "none" } as unknown as TextStyle;

export const link = (href: string) =>
  ({
    href,
    hrefAttrs: { target: "_blank", rel: "noopener noreferrer" },
  }) as TextProps;

export const touched = (event: GestureResponderEvent) =>
  !(event.nativeEvent as unknown as Event).type.startsWith("mouse");

export function useSystemBack(back: () => boolean) {
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && back())
        event.preventDefault();
    };
    // Fields keep their key events to themselves. Look at them first.
    document.addEventListener("keydown", press, true);
    return () => document.removeEventListener("keydown", press, true);
  }, [back]);
}
