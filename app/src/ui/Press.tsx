import type { ReactNode } from "react";
import {
  Pressable,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { usePress } from "./platform";
import { themed } from "./theme";

/** `hovered` is a mouse above it. The app never reports one. */
export type PressState = { pressed: boolean; hovered: boolean };
/** What a control shows at rest: nothing, a tint or a solid color. */
export type Fill = "none" | "tint" | "solid" | "selected";

/** The answer of a control to a mouse, a finger and a key. */
export function useFeedback(fill: Fill = "none") {
  const styles = useStyles();
  return ({ pressed, hovered }: PressState) => {
    if (fill === "selected") return pressed && styles.faded;
    if (fill === "solid")
      return pressed ? styles.faded : hovered && styles.lighter;
    if (pressed || (hovered && fill === "tint")) return styles.pressed;
    return hovered && styles.hovered;
  };
}

/**
 * Anything that reacts to a press. Every control and every row uses it, so a
 * mouse and a keyboard find the same behavior everywhere. `fill` names what
 * `style` draws at rest. Children given as a function show the feedback
 * themselves, with useFeedback().
 */
export function Press({
  id,
  tip,
  fill,
  style,
  children,
  ...props
}: Omit<PressableProps, "id" | "style" | "children"> & {
  /** testID */
  id?: string;
  /**
   * What a resting mouse shows, for a control without its name in full. A cut
   * Text explains itself.
   */
  tip?: string;
  fill?: Fill;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode | ((state: PressState) => ReactNode);
}) {
  const feedback = useFeedback(fill);
  const drawn = typeof children === "function";
  // React Native's types omit what react-native-web adds to the state.
  const read = (state: { pressed: boolean; hovered?: boolean }) => ({
    pressed: state.pressed,
    hovered: !!state.hovered,
  });
  return (
    <Pressable
      testID={id}
      {...props}
      {...usePress(tip, !!props.disabled)}
      style={(state) => [style, !drawn && feedback(read(state))]}
    >
      {drawn ? (state) => children(read(state)) : children}
    </Pressable>
  );
}

const useStyles = themed((c) => ({
  hovered: { backgroundColor: c.hover },
  pressed: { backgroundColor: c.active },
  lighter: { opacity: 0.88 },
  faded: { opacity: 0.8 },
}));
