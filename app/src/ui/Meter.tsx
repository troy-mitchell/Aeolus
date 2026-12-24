import { useEffect, useRef } from "react";
import { Animated, View } from "react-native";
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
          <Bar ratio={Math.max(0, Math.min(1, ratio))} low={props.low} />
        </View>
      )}
      {!!props.note && <Text kind="small">{props.note}</Text>}
    </View>
  );
}

/** It has its new width at once and is scaled from the last one to it. */
function Bar({ ratio, low }: { ratio: number; low?: boolean }) {
  const styles = useStyles();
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
        styles.bar,
        low && styles.low,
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
    backgroundColor: c.ink,
    transformOrigin: "left",
  },
  low: { backgroundColor: c.amber },
}));
