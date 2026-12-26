import { createContext, useContext, type ReactNode } from "react";
import { StyleSheet, useColorScheme } from "react-native";
import { dark, light } from "../../../client/theme.js";

export type Colors = typeof light;
/** Colors that a text, an icon or a mark may have. */
export type Tone =
  | "white"
  | "violet"
  | "live"
  | "onPrimary"
  | "brandInk"
  | "ink"
  | "body"
  | "mid"
  | "muted"
  | "green"
  | "accent"
  | "amber"
  | "red"
  | "orange"
  | "bg";
export type Theme = "system" | "light" | "dark";

const Current = createContext<Colors>(light);

export function ThemeProvider(props: { theme: Theme; children: ReactNode }) {
  const system = useColorScheme();
  const name = props.theme === "system" ? system : props.theme;
  return (
    <Current.Provider value={name === "dark" ? dark : light}>
      {props.children}
    </Current.Provider>
  );
}

export const useColors = () => useContext(Current);
export const useDark = () => useColors() === dark;

type Styles = Parameters<typeof StyleSheet.create>[0];

/**
 * Styles that follow the theme: `const useStyles = themed((c) => ({ … }))`.
 * Each theme's sheet is created once.
 */
export function themed<S extends Styles>(
  create: (colors: Colors) => S & Styles,
) {
  const sheets = new Map<Colors, Readonly<S>>();
  return function useStyles() {
    const colors = useColors();
    const sheet = sheets.get(colors) ?? StyleSheet.create<S>(create(colors));
    sheets.set(colors, sheet);
    return sheet;
  };
}
