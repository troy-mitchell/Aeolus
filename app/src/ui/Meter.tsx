import { useEffect, useRef } from "react";
import {
  Animated,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { move, stands } from "./motion";
import { Text } from "./Text";
import { themed } from "./theme";

/**
 * A share of a limit. `value` is the share in words. Without a known
 * `ratio` from 0 to 1 it draws no bar.
 */
export function Meter(props: {
  label: string;
  value: string;
  note?: string;
  ratio?: number | null;
  low?: boolean;
}) {
  const styles = useStyles();
  const { ratio } = props;
  return (
    <View
      accessible
      accessibilityLabel={[props.label, props.value, props.note]
        .filter(Boolean)
        .join(" · ")}
      style={styles.meter}
    >
      <View style={styles.line}>
        <Text style={styles.label}>{props.label}</Text>
        <Text kind="label" style={styles.value}>
          {props.value}
        </Text>
      </View>
      {typeof ratio === "number" && (
        <View style={styles.track}>
          <Bar
            ratio={Math.max(0, Math.min(1, ratio))}
            style={[styles.bar, props.low && styles.low]}
          />
        </View>
      )}
      {!!props.note && <Text kind="small">{props.note}</Text>}
    </View>
  );
}

/** A share of one of several limits. */
export type Share = {
  key: string;
  /** What is left, from 0 to 1. Nothing is known without it. */
  ratio?: number;
  low?: boolean;
  /** The number is an old one. */
  dim?: boolean;
};
/**
 * Shares beside each other, a segment for each of them. One without anything
 * left is an empty red frame, and an unknown one a dashed line around nothing.
 * Say the numbers in words nearby.
 */
export function Shares({ shares }: { shares: Share[] }) {
  const styles = useStyles();
  const segments = shares.length ? shares : [{ key: "none" } as Share];
  return (
    <View style={[styles.segments, segments.length > 6 && styles.dense]}>
      {segments.map(({ key, ratio, low, dim }) => (
        <View key={key} style={[styles.segment, dim && styles.dim]}>
          {/* A frame of its own, because a border would make it wider. */}
          <View
            style={[
              StyleSheet.absoluteFill,
              styles.frame,
              ratio === undefined
                ? styles.open
                : ratio <= 0
                  ? styles.empty
                  : styles.rest,
            ]}
          />
          {!!ratio && (
            <Bar
              ratio={Math.min(1, ratio)}
              style={[styles.share, low && styles.low]}
            />
          )}
        </View>
      ))}
    </View>
  );
}

/** It has its new width at once and is scaled from the last one to it. */
function Bar(props: { ratio: number; style: StyleProp<ViewStyle> }) {
  const { ratio } = props;
  const last = useRef({ ratio, from: 1, at: new Animated.Value(1) });
  if (last.current.ratio !== ratio)
    last.current = {
      ratio,
      from: last.current.ratio / (ratio || 1),
      at: new Animated.Value(stands() ? 1 : 0),
    };
  const { from, at } = last.current;
  useEffect(() => move(at, 1, "settle"), [at]);
  return (
    <Animated.View
      style={[
        props.style,
        {
          width: `${ratio * 100}%`,
          transform: [
            {
              scaleX: at.interpolate({
                inputRange: [0, 1],
                outputRange: [from, 1],
              }),
            },
          ],
        },
      ]}
    />
  );
}

const useStyles = themed((c) => ({
  meter: { gap: 5 },
  line: { flexDirection: "row", alignItems: "baseline", gap: 10 },
  label: { flex: 1 },
  value: { fontVariant: ["tabular-nums"] },
  track: {
    height: 5,
    overflow: "hidden",
    borderRadius: 3,
    backgroundColor: c.active,
  },
  bar: {
    height: 5,
    borderRadius: 3,
    backgroundColor: c.live,
    transformOrigin: "left",
  },
  low: { backgroundColor: c.amber },
  segments: { flexDirection: "row", gap: 2 },
  dense: { gap: 1 },
  segment: { flex: 1, height: 6, overflow: "hidden", borderRadius: 2 },
  frame: { borderRadius: 2 },
  rest: { backgroundColor: c.edge },
  empty: {
    borderWidth: 1,
    borderColor: c.red,
    backgroundColor: c.red + "1a",
  },
  open: { borderWidth: 1, borderStyle: "dashed", borderColor: c.muted },
  dim: { opacity: 0.45 },
  // Little is left, not nothing.
  share: {
    height: "100%",
    minWidth: 2,
    borderRadius: 2,
    backgroundColor: c.muted,
    transformOrigin: "left",
  },
}));
