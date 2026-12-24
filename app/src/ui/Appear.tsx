import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, type StyleProp, type ViewStyle } from "react-native";
import { Icon } from "./Icon";
import { move, stands } from "./motion";
import type { Tone } from "./theme";

/**
 * Fades in once, when it mounts: a row that arrives, an answer to a press or
 * what unfolds. `from` is how far below its place it starts. With `still` it
 * is simply there, for example what a screen shows from the beginning. It
 * fades in anew whenever `again` changes, and its children stay mounted.
 */
export function Appear(props: {
  id?: string;
  from?: number;
  still?: boolean;
  again?: string;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
}) {
  const { from = 6 } = props;
  const mounted = useRef(false);
  const { rest, at } = useMemo(() => {
    const rest = (!mounted.current && props.still) || stands();
    return { rest, at: new Animated.Value(rest ? 1 : 0) };
  }, [props.again]);
  useEffect(() => {
    mounted.current = true;
    if (!rest) move(at, 1, "appear");
  }, [at, rest]);
  return (
    <Animated.View
      testID={props.id}
      style={[
        props.style,
        !rest && {
          opacity: at,
          transform: [
            {
              translateY: at.interpolate({
                inputRange: [0, 1],
                outputRange: [from, 0],
              }),
            },
          ],
        },
      ]}
    >
      {props.children}
    </Animated.View>
  );
}

/**
 * Whether the calling component was drawn before, so that only what it shows
 * later moves: `<Appear still={!drawn}>`. A drawer that opens starts anew.
 */
export function useDrawn() {
  const drawn = useRef(false);
  useEffect(() => {
    // After what changed while a drawer was closed.
    const frame = requestAnimationFrame(() => (drawn.current = true));
    return () => {
      cancelAnimationFrame(frame);
      drawn.current = false;
    };
  }, []);
  return drawn.current;
}

/**
 * Fades its children in and out. They stay mounted until they are gone and
 * take no press on the way.
 */
export function Presence(props: {
  shown: boolean;
  /** How far below its place it starts and ends. */
  from?: number;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const { shown, from = 6 } = props;
  const [mounted, setMounted] = useState(shown);
  if (shown && !mounted) setMounted(true);
  const at = useRef(new Animated.Value(shown ? 1 : 0)).current;
  // What it showed last, while it leaves.
  const last = useRef(props.children);
  if (shown) last.current = props.children;
  useEffect(() => {
    if (mounted)
      move(at, shown ? 1 : 0, "appear", () => {
        if (!shown) setMounted(false);
      });
  }, [at, mounted, shown]);
  if (!mounted) return null;
  return (
    <Animated.View
      pointerEvents={shown ? "box-none" : "none"}
      aria-hidden={!shown}
      style={[
        props.style,
        {
          opacity: at,
          transform: [
            {
              translateY: at.interpolate({
                inputRange: [0, 1],
                outputRange: [from, 0],
              }),
            },
          ],
        },
      ]}
    >
      {last.current}
    </Animated.View>
  );
}

/** Points to the right, and down while what it belongs to is `open`. */
export function Chevron(props: { open: boolean; size?: number; tone?: Tone }) {
  const { open, size = 16, tone = "muted" } = props;
  const at = useRef(new Animated.Value(open ? 1 : 0)).current;
  useEffect(() => move(at, open ? 1 : 0, "settle"), [at, open]);
  return (
    <Animated.View
      style={{
        transform: [
          {
            rotate: at.interpolate({
              inputRange: [0, 1],
              outputRange: ["0deg", "90deg"],
            }),
          },
        ],
      }}
    >
      <Icon name="right" size={size} tone={tone} />
    </Animated.View>
  );
}
