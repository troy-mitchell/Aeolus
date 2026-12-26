import {
  StyleSheet,
  Text as NativeText,
  type TextProps as NativeProps,
} from "react-native";
import { cut, display, flowing, sans } from "./platform";
import { type } from "./sizes";
import { useColors, type Tone } from "./theme";

export type TextProps = NativeProps & {
  /** See `type` in sizes.ts. */
  kind?: keyof typeof type;
  tone?: Tone;
  /** Cut off with an ellipsis after this many lines. */
  lines?: number;
};

/** `heading`, `title` and `hero` are announced as headings. */
export function Text({
  kind = "body",
  tone,
  lines,
  style,
  ...props
}: TextProps) {
  const colors = useColors();
  const heading = kind === "heading" || kind === "title" || kind === "hero";
  return (
    <NativeText
      accessibilityRole={heading ? "header" : undefined}
      numberOfLines={lines}
      {...(lines && cut)}
      {...props}
      style={[
        styles.text,
        kind === "hero" || kind === "title" ? display : sans,
        type[kind],
        { color: colors[tone ?? (kind === "small" ? "muted" : "ink")] },
        !!lines && lines > 1 && flowing,
        style,
      ]}
    />
  );
}

/** A part of a Text. It has the size and color around it unless `style` says otherwise. */
export const Span = NativeText;

const styles = StyleSheet.create({
  // Android otherwise adds room above the line, and text looks too low.
  text: { includeFontPadding: false },
});
