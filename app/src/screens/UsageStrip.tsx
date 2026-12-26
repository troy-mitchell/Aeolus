import { useWindowDimensions, View } from "react-native";
import { share, summary, until, type Role } from "../../../client/usage.js";
import { useHint } from "../keys";
import { useActions } from "../session";
import {
  AgentMark,
  Frost,
  Icon,
  Press,
  radius,
  Shares,
  Text,
  themed,
  touch,
} from "../ui";
import { segments, useUsage } from "../usage";

/** Two rows, the same without numbers, or one line with the next reset. */
export type Form = "rows" | "bars" | "line";

// The icon and meter widths are fixed. Only the two text slots scale.
// Reserve a reset slot for both roles, including the one without a date.
const badge = 15;
const gap = 5;
const meter = { long: 72, short: 34 };
const rowEdge = 12;
const lineEdge = 14;
const roleGap = 12;
const largest = 1.3;
function slots(fontScale: number) {
  const scale = Math.min(Math.max(fontScale, 1), largest);
  return {
    number: Math.ceil(35 * scale),
    small: Math.ceil(31 * scale),
    reset: Math.ceil(38 * scale),
  };
}

/** The usage at a glance, in the header of the console. */
export function UsageStrip({
  room,
  compact,
}: {
  room: number;
  compact: boolean;
}) {
  const { show } = useActions();
  const { roles, now } = useUsage("strip");
  const shortcut = useHint("usage");
  const { width, fontScale } = useWindowDimensions();
  // Reserve space for the heading and status at their own text scale.
  // Budget for both roles before a source answers, even if only one shows.
  const space =
    room - (compact ? 90 : 152) * Math.min(Math.max(fontScale, 1), 1.6);
  const slot = slots(fontScale);
  const role = badge + meter.long + slot.number + slot.reset + 3 * gap;
  const line = 2 * (lineEdge + role) + roleGap;
  const rows = 2 * rowEdge + badge + meter.short + slot.small + 2 * gap;
  return (
    <UsageBars
      roles={roles}
      now={now}
      form={
        space >= line ? "line" : width >= 360 && space >= rows ? "rows" : "bars"
      }
      shortcut={shortcut}
      onPress={() => show("Usage")}
    />
  );
}

/**
 * A bar for each role with a segment for each source. Every part has its room
 * from the beginning, so nothing moves when the numbers arrive.
 */
export function UsageBars(props: {
  roles: Role[];
  now: number;
  form: Form;
  shortcut?: string;
  onPress: () => void;
}) {
  const styles = useStyles();
  const { form, now } = props;
  const { fontScale } = useWindowDimensions();
  const roles = props.roles.filter((role) => role.bar);
  if (!roles.length) return null;
  const label = summary(roles, now);
  const line = form === "line";
  const slot = slots(fontScale);
  return (
    <Press
      id="usage-strip"
      tip={label + (props.shortcut ? ` (${props.shortcut})` : "")}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={props.onPress}
      style={[
        styles.strip,
        line ? styles.line : styles.rows,
        form === "bars" && styles.bars,
      ]}
    >
      <Frost thin />
      {roles.map(({ key, left, resetAt, sources }) => (
        <View key={key} testID={"usage-" + key} style={styles.role}>
          {/* One provider can speak for itself. A mix always carries
              the role mark, never the first provider's identity. */}
          {sources.length === 1 && sources[0].agent ? (
            <AgentMark agent={sources[0].agent} size={badge} />
          ) : (
            <Icon
              name={key === "architects" ? "architect" : "executor"}
              size={badge}
              tone="mid"
            />
          )}
          <View style={line ? styles.long : styles.short}>
            <Shares shares={segments(sources)} />
          </View>
          {form !== "bars" && (
            <Text
              kind="small"
              tone="mid"
              maxFontSizeMultiplier={largest}
              lines={1}
              style={[
                styles.number,
                !line && styles.small,
                { width: line ? slot.number : slot.small },
              ]}
            >
              {share(left)}
            </Text>
          )}
          {line && (
            <View style={[styles.reset, { width: slot.reset }]}>
              {!!resetAt && (
                <>
                  <Icon name="rotate" size={11} tone="muted" />
                  <Text kind="small" maxFontSizeMultiplier={largest}>
                    {until(resetAt, now, true)}
                  </Text>
                </>
              )}
            </View>
          )}
        </View>
      ))}
    </Press>
  );
}

const useStyles = themed(() => ({
  strip: {
    minHeight: touch,
    justifyContent: "center",
    borderRadius: radius.pill,
  },
  rows: { gap: 2, paddingHorizontal: rowEdge },
  line: { flexDirection: "row", gap: roleGap, paddingHorizontal: lineEdge },
  role: { flexDirection: "row", alignItems: "center", gap },
  bars: { paddingHorizontal: 7 },
  short: { width: meter.short },
  long: { width: meter.long },
  number: { fontVariant: ["tabular-nums"] },
  small: { textAlign: "right", fontSize: 11.5, lineHeight: 16 },
  // As high without a reset as with one.
  reset: {
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
}));
