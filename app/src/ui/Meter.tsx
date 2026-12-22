import { View } from "react-native";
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
          <View
            style={[
              styles.bar,
              props.low && styles.low,
              { width: `${Math.max(0, Math.min(1, ratio)) * 100}%` },
            ]}
          />
        </View>
      )}
      {!!props.note && <Text kind="small">{props.note}</Text>}
    </View>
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
  bar: { height: 5, borderRadius: 3, backgroundColor: c.ink },
  low: { backgroundColor: c.amber },
}));
