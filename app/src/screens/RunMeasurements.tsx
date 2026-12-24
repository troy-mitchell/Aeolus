import { View } from "react-native";
import type { Details } from "../../../client/activity.js";
import { tr } from "../../../client/text.js";
import { Elapsed, Text, radius, themed } from "../ui";

/** Keep clocks local to the value. Large figures or type can wrap the row. */
export function RunMeasurements({ readings }: Pick<Details, "readings">) {
  const styles = useStyles();
  const { clock, calls, tokens } = readings;
  if (!clock && !calls && !tokens) return null;
  return (
    <View testID="run-measurements" style={styles.strip}>
      {clock && (
        <View style={styles.fact}>
          <Elapsed
            kind="heading"
            tone="ink"
            since={clock.since}
            elapsed={clock.ms}
          />
          <Text kind="small" style={styles.caption}>
            {tr("Elapsed")}
          </Text>
        </View>
      )}
      {calls && (
        <View style={styles.fact}>
          <Text kind="heading" style={styles.figure}>
            {calls}
          </Text>
          <Text kind="small" style={styles.caption}>
            {tr("Tools finished")}
          </Text>
        </View>
      )}
      {tokens && (
        <View style={styles.fact}>
          <Text kind="heading" style={styles.figure}>
            {tokens}
          </Text>
          <Text kind="small" style={styles.caption}>
            {tr("Output tokens")}
          </Text>
        </View>
      )}
    </View>
  );
}

const useStyles = themed((c) => ({
  strip: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 1,
    backgroundColor: c.line,
    borderRadius: radius.control,
    overflow: "hidden",
  },
  fact: {
    flexBasis: 90,
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: 4,
    paddingVertical: 13,
    backgroundColor: c.raised,
  },
  caption: { textAlign: "center" },
  figure: { fontVariant: ["tabular-nums"], textAlign: "center" },
}));
