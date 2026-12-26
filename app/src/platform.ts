import { useEffect } from "react";
import { uuid } from "expo";
import { NavigationBar } from "expo-navigation-bar";
import { Appearance, AppState, Platform, StatusBar } from "react-native";
import type { Theme } from "./ui";

type Needs = Parameters<
  typeof import("../../client/connection.js").connection
>[0];

// Everything client/ needs from the device.
export function platform(origin: string): Needs {
  return {
    origin,
    // The token is the only credential. Keep both platforms' cookie stores
    // out of these requests.
    fetch: (url, init) => fetch(url, { ...init, credentials: "omit" }),
    // React Native accepts handshake headers as a third argument. The DOM
    // types do not describe it.
    WebSocket: WebSocket as unknown as Needs["WebSocket"],
    AbortController,
    timers: globalThis,
    visibility(listener) {
      // Untested on iOS, which reports "inactive" for the app switcher and
      // incoming calls. The app keeps running until it reports "background".
      const events = AppState.addEventListener("change", (state) => {
        if (state !== "inactive") listener(state === "active");
      });
      return () => events.remove();
    },
  };
}

export const newRequestId = () => uuid.v4();

/** Color the icons of the system bars, and the keyboard and menus. */
export function useSystemTheme(theme: Theme, dark: boolean) {
  useEffect(() => {
    Appearance.setColorScheme(theme === "system" ? "auto" : theme);
  }, [theme]);
  useEffect(() => {
    StatusBar.setBarStyle(dark ? "light-content" : "dark-content");
    if (Platform.OS === "android")
      NavigationBar.setStyle(dark ? "light" : "dark");
  }, [dark]);
}
/** The system needs no hint. Only a page names its language. */
export function useSystemLanguage(_language: string) {}

// The system sizes the native window and the keyboard moves its content.
export function useWindowFrame() {}

/** Android bundles the display face and its notice. iOS is untested. */
export const fonts: { name: string; path: string }[] =
  Platform.OS === "android"
    ? [{ name: "Instrument Sans", path: "/instrument-license.txt" }]
    : [];
