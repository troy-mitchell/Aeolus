import { useEffect, useSyncExternalStore } from "react";
import { Animated, AppState, View } from "react-native";
import { age, duration } from "../../../client/model.js";
import { number } from "../../../client/text.js";
import { spin, startSpin, useReducedMotion } from "./motion";
import { Text, type TextProps } from "./Text";
import { themed, useColors, type Tone } from "./theme";

/** A quiet number beside a heading, or with a `tone` a pill that asks for attention. */
export function Badge(props: { count: number; tone?: Tone }) {
  const styles = useStyles();
  const colors = useColors();
  const count = number(props.count);
  if (!props.tone)
    return (
      <Text kind="small" style={styles.number}>
        {count}
      </Text>
    );
  return (
    <View style={[styles.pill, { backgroundColor: colors[props.tone] }]}>
      <Text kind="small" tone="bg" style={[styles.number, styles.strong]}>
        {count}
      </Text>
    </View>
  );
}

/** A state the eye finds quickly. Say the state in words nearby. */
export function Dot({ tone = "accent" }: { tone?: Tone }) {
  const styles = useStyles();
  const colors = useColors();
  return <View style={[styles.dot, { backgroundColor: colors[tone] }]} />;
}

/**
 * Something is running. It stands still under reduced motion, and with `still`
 * for what has not begun.
 */
export function Spinner(props: {
  size?: number;
  tone?: Tone;
  still?: boolean;
}) {
  const { size = 13, tone = props.still ? "muted" : "green" } = props;
  const color = useColors()[tone];
  const still = useReducedMotion() || !!props.still;
  useEffect(() => (still ? undefined : startSpin()), [still]);
  return (
    <Animated.View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        borderWidth: size > 20 ? 2 : 1.5,
        borderColor: color + "40",
        borderTopColor: color,
        borderRightColor: color,
        // Every spinner shares its turn, so this one may not take part.
        transform: props.still ? undefined : [{ rotate: spin }],
      }}
    />
  );
}

// One timer moves every clock. It rests while none is on the screen.
const clocks = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
function subscribe(clock: () => void) {
  clocks.add(clock);
  timer ??= setInterval(() => {
    if (AppState.currentState !== "background")
      for (const clock of [...clocks]) clock();
  }, 1000);
  return () => {
    clocks.delete(clock);
    if (clocks.size) return;
    clearInterval(timer);
    timer = undefined;
  };
}

/**
 * A running time that repaints only itself. `since` is when the clock
 * started and `elapsed` what earlier intervals add, both in milliseconds.
 * Without `since` it stands still. With `ago` it tells how long that was ago.
 */
export function Elapsed(
  props: { since?: number; elapsed?: number; ago?: boolean } & Pick<
    TextProps,
    "kind" | "tone"
  >,
) {
  const styles = useStyles();
  const { since, elapsed = 0, kind = "small", tone } = props;
  const read = () =>
    (props.ago ? age : duration)(
      elapsed + (since ? Math.max(0, Date.now() - since) : 0),
    );
  return (
    <Text kind={kind} tone={tone} style={styles.clock}>
      {useSyncExternalStore(since ? subscribe : still, read, read)}
    </Text>
  );
}
const still = () => () => {};

const useStyles = themed(() => ({
  number: { fontVariant: ["tabular-nums"] },
  clock: { flexShrink: 0, fontVariant: ["tabular-nums"] },
  strong: { fontWeight: "600" },
  pill: {
    minWidth: 20,
    minHeight: 20,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
    borderRadius: 10,
  },
  dot: { width: 7, height: 7, borderRadius: 4 },
}));
