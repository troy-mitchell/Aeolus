import { useInsertionEffect, useLayoutEffect } from "react";
import { useWindowDimensions } from "react-native";
import type { Theme } from "./ui";

type Needs = Parameters<
  typeof import("../../client/connection.js").connection
>[0];

// A keyboard or browser toolbar can shrink and pan the visible area
// without changing the size of the layout viewport. Move the whole app,
// including sheets, together. Let the browser alone handle pinch zoom.
export function useWindowFrame() {
  // Resize the root in the same commit as the panels. Applying the new
  // width directly in the resize event paints the old columns in the new
  // space for one frame. Near the end that can clamp the reader's offset.
  const size = useWindowDimensions();
  // Set the frame's CSS before any child layout effect can measure text.
  useInsertionEffect(() => {
    const root = document.getElementById("root");
    const view = window.visualViewport;
    if (!root || !view) return;
    const fit = () => {
      const { width, height, scale, offsetTop, offsetLeft } = view;
      if (scale !== 1 || !width || !height || Math.round(width) !== size.width)
        return;
      root.style.width = Math.round(width) + "px";
      root.style.height = Math.round(height) + "px";
      root.style.top = Math.max(0, Math.round(offsetTop)) + "px";
      root.style.left = Math.max(0, Math.round(offsetLeft)) + "px";
    };
    fit();
    view.addEventListener("scroll", fit);
    window.addEventListener("pageshow", fit);
    return () => {
      view.removeEventListener("scroll", fit);
      window.removeEventListener("pageshow", fit);
    };
  }, [size]);
  // Retain the last usable frame through zoom and zero-sized reports.
  useLayoutEffect(() => {
    const root = document.getElementById("root");
    if (!root || !window.visualViewport) return;
    return () => {
      for (const key of ["width", "height", "top", "left"])
        root.style.removeProperty(key);
    };
  }, []);
}

// The browser adds the page's origin and the device cookie itself. It ignores
// the Origin header and the handshake options that a native client sends.
export function platform(origin: string): Needs {
  return {
    origin,
    fetch: (url, init) => fetch(url, init),
    WebSocket: WebSocket as unknown as Needs["WebSocket"],
    AbortController,
    timers: globalThis,
    // A hidden tab keeps its stream and stays current. A suspended one can
    // miss changes, so read once on return.
    visibility(_visible, refresh) {
      const resume = () => {
        if (!document.hidden) refresh();
      };
      document.addEventListener("visibilitychange", resume);
      return () => document.removeEventListener("visibilitychange", resume);
    },
  };
}

// Browsers offer randomUUID() only to a secure origin. The listener's address
// in a private network is none.
export const newRequestId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

/** Let the page follow the theme, with its scrollbars and form controls. */
export function useSystemTheme(theme: Theme, _dark: boolean) {
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
}
/** Name the language of the page for fonts and screen readers. */
export function useSystemLanguage(language: string) {
  useLayoutEffect(() => {
    document.documentElement.lang = language;
  }, [language]);
}

/** The fonts of the page, whose license texts the listener serves. */
export const fonts = [
  { name: "Instrument Sans", path: "/instrument-license.txt" },
  { name: "Geist", path: "/geist-license.txt" },
  { name: "Geist Mono", path: "/mono-license.txt" },
];
