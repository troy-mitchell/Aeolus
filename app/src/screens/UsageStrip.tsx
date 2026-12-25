import { useWindowDimensions, View } from "react-native";
import { share, summary, until, type Role } from "../../../client/usage.js";
import { useHint } from "../keys";
import { useActions } from "../session";
import {
  Icon,
  Press,
  radius,
  Shares,
  Text,
  themed,
  touch,
  usePanels,
} from "../ui";
import { segments, useUsage } from "../usage";

/** Two rows, the same without numbers, or one line with the next reset. */
export type Form = "rows" | "bars" | "line";

/** The usage at a glance, in the header of the console. */
export function UsageStrip() {
  const { show } = useActions();
  const { roles, now } = useUsage("strip");
  const shortcut = useHint("usage");
  const { width } = useWindowDimensions();
  const { left, right } = usePanels();
  const room =
    width - (left.shown ? left.width : 0) - (right.shown ? right.width : 0);
  return (
    <UsageBars
      roles={roles}
      now={now}
      form={room >= 640 ? "line" : width < 360 ? "bars" : "rows"}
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
  /** Room for a text of this width in the system's font size. */
  const room = (width: number) => ({
    width: Math.ceil(width * Math.min(Math.max(fontScale, 1), largest)),
  });
  return (
    <Press
      id="usage-strip"
      tip={label + (props.shortcut ? ` (${props.shortcut})` : "")}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={props.onPress}
      style={[styles.strip, line ? styles.line : styles.rows]}
    >
      {roles.map(({ key, left, resetAt, sources }) => (
        <View key={key} testID={"usage-" + key} style={styles.role}>
          {line && (
            <Icon
              name={key === "architects" ? "architect" : "executor"}
              size={15}
              tone="muted"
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
                room(line ? 35 : 31),
              ]}
            >
              {share(left)}
            </Text>
          )}
          {line && (
            <View style={[styles.reset, room(38)]}>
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
/** A larger font would need more than the height of the header. */
const largest = 1.3;

const useStyles = themed(() => ({
  strip: {
    minHeight: touch,
    justifyContent: "center",
    borderRadius: radius.control,
  },
  rows: { gap: 3, paddingHorizontal: 4 },
  line: { flexDirection: "row", gap: 10, paddingHorizontal: 8 },
  role: { flexDirection: "row", alignItems: "center", gap: 5 },
  short: { width: 36 },
  long: { width: 72 },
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
