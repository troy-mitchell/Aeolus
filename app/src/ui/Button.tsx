import { StyleSheet, View } from "react-native";
import { Icon, type IconId } from "./Icon";
import { controls, unfocusing } from "./platform";
import { Press, useFeedback } from "./Press";
import { radius, touch, type Side } from "./sizes";
import { Spinner } from "./Status";
import { Frost } from "./Surfaces";
import { Text } from "./Text";
import { themed, useColors, type Tone } from "./theme";

type Common = {
  /** testID */
  id?: string;
  /** Visible on a button and announced for an icon button. */
  label: string;
  /** `quiet` has no border or fill of its own. */
  kind?: "default" | "primary" | "contrast" | "danger" | "quiet";
  disabled?: boolean;
  onPress: () => void;
};

const tones: Record<NonNullable<Common["kind"]>, Tone> = {
  default: "ink",
  primary: "onPrimary",
  contrast: "bg",
  danger: "red",
  quiet: "mid",
};

/** `busy` shows a spinner and ignores presses. `wide` fills the row. */
export function Button(
  props: Common & {
    icon?: IconId;
    busy?: boolean;
    wide?: boolean;
    large?: boolean;
  },
) {
  const { kind = "default", busy = false } = props;
  const styles = useStyles();
  const disabled = !!props.disabled || busy;
  return (
    <Press
      id={props.id}
      accessibilityRole="button"
      aria-disabled={disabled}
      aria-busy={busy}
      disabled={disabled}
      onPress={props.onPress}
      fill={kind === "primary" || kind === "contrast" ? "solid" : "none"}
      style={[
        styles.button,
        styles[kind],
        props.wide && styles.wide,
        props.large && styles.large,
        disabled && styles.disabled,
      ]}
    >
      {busy ? (
        <Spinner tone={tones[kind]} />
      ) : (
        props.icon && <Icon name={props.icon} size={17} tone={tones[kind]} />
      )}
      <Text kind="label" tone={tones[kind]} style={styles.label}>
        {props.label}
      </Text>
    </Press>
  );
}

/**
 * A round button with only an icon. `mark` puts a dot on it and `badge` a
 * short count, which the label has to say in words. `small` draws a lighter
 * icon for use beside text and keeps the full touch target.
 */
export function IconButton(
  props: Common & {
    icon: IconId;
    busy?: boolean;
    mark?: Tone;
    badge?: { text: string; tone: Tone };
    small?: boolean;
    /** A navigation control over the sky. */
    glass?: boolean;
    /** The side panel that it opens or closes */
    panel?: { side: Side; open: boolean };
    /** A press leaves the focus in the field that has it. */
    keepsFocus?: boolean;
    /** The key that does the same. A resting mouse shows it with the label. */
    shortcut?: string;
  },
) {
  const { kind = "quiet", busy = false, small = false } = props;
  const styles = useStyles();
  const colors = useColors();
  const feedback = useFeedback(
    kind === "primary" || kind === "contrast" ? "solid" : "none",
  );
  const tone = small && kind === "quiet" ? "muted" : tones[kind];
  const disabled = !!props.disabled || busy;
  return (
    <Press
      id={props.id}
      tip={props.label + (props.shortcut ? ` (${props.shortcut})` : "")}
      accessibilityRole="button"
      accessibilityLabel={props.label}
      aria-disabled={disabled}
      aria-busy={busy}
      {...(props.panel && controls(props.panel.side, props.panel.open))}
      {...(props.keepsFocus && unfocusing)}
      disabled={disabled}
      onPress={props.onPress}
      style={styles.target}
    >
      {(state) => (
        <>
          <View
            style={[
              styles.round,
              styles[kind],
              feedback(state),
              disabled && styles.disabled,
            ]}
          >
            {props.glass && <Frost thin />}
            {busy ? (
              <Spinner tone={tone} />
            ) : (
              <Icon name={props.icon} size={small ? 16 : 19} tone={tone} />
            )}
            {props.mark && (
              <View
                style={[styles.mark, { backgroundColor: colors[props.mark] }]}
              />
            )}
          </View>
          {props.badge && (
            <ButtonBadge id={props.id} {...props.badge} />
          )}
        </>
      )}
    </Press>
  );
}

/** The button announces the count in its label. */
export function ButtonBadge(props: {id?: string; text: string; tone: Tone}) {
  const styles = useStyles();
  const colors = useColors();
  return (
            <View
              testID={props.id && props.id + "-badge"}
              aria-hidden
              style={[
                styles.badge,
                { backgroundColor: colors[props.tone] },
              ]}
            >
              <Text
                kind="small"
                tone="bg"
                maxFontSizeMultiplier={1.4}
                style={styles.count}
              >
                {props.text}
              </Text>
            </View>
  );
}

/**
 * A lower button beside a text or in a row of a list. It keeps the full touch
 * target, and only the visible part inside answers a press.
 */
export function CompactButton(
  props: Common & {
    icon?: IconId;
    busy?: boolean;
    /** The whole of a label that was made shorter. */
    hint?: string;
    /** Whether it is the chosen one of several. */
    pressed?: boolean;
    /** A press leaves the focus in the field that has it. */
    keepsFocus?: boolean;
    /** The key that does the same. A resting mouse shows it with the label. */
    shortcut?: string;
  },
) {
  const { kind = "default", busy = false, hint, shortcut } = props;
  const styles = useStyles();
  const feedback = useFeedback(
    kind === "primary" || kind === "contrast"
      ? "solid"
      : kind === "quiet"
        ? "none"
        : "tint",
  );
  const disabled = !!props.disabled || busy;
  return (
    <Press
      id={props.id}
      tip={shortcut ? `${hint ?? props.label} (${shortcut})` : hint}
      accessibilityRole="button"
      accessibilityLabel={hint}
      aria-pressed={props.pressed}
      aria-disabled={disabled}
      aria-busy={busy}
      {...(props.keepsFocus && unfocusing)}
      disabled={disabled}
      onPress={props.onPress}
      style={styles.around}
    >
      {(state) => (
        <View
          style={[
            styles.compact,
            kind !== "quiet" && styles.tinted,
            (kind === "primary" || kind === "contrast") && styles[kind],
            props.pressed && styles.pressed,
            feedback(state),
            disabled && styles.disabled,
          ]}
        >
          {props.icon && (
            <Icon name={props.icon} size={15} tone={tones[kind]} />
          )}
          <Text
            kind="small"
            tone={tones[kind]}
            style={[styles.short, busy && styles.unseen]}
          >
            {props.label}
          </Text>
          {/* In its place, so that nothing beside it moves. */}
          {busy && (
            <View style={styles.instead}>
              <Spinner tone={tones[kind]} />
            </View>
          )}
        </View>
      )}
    </Press>
  );
}

const useStyles = themed((c) => ({
  button: {
    minWidth: touch,
    minHeight: touch,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: "transparent",
  },
  label: { flexShrink: 1, textAlign: "center", fontWeight: "600" },
  large: { minHeight: 52, boxShadow: "0 4px 12px " + c.lift },
  wide: { alignSelf: "stretch" },
  default: { backgroundColor: c.raised },
  primary: { backgroundColor: c.primary },
  contrast: { backgroundColor: c.ink },
  danger: { backgroundColor: c.negative },
  quiet: { borderColor: "transparent" },
  disabled: { opacity: 0.45 },
  around: {
    minWidth: touch,
    minHeight: touch,
    alignItems: "center",
    justifyContent: "center",
  },
  compact: {
    minHeight: 34,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 11,
    borderWidth: 1,
    borderColor: "transparent",
    borderRadius: radius.pill,
  },
  // The edge keeps it apart from a row below a mouse.
  tinted: { borderColor: c.line, backgroundColor: c.raised },
  pressed: { borderColor: c.mid, backgroundColor: c.active },
  short: { flexShrink: 1, fontWeight: "500" },
  unseen: { opacity: 0 },
  instead: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
  },
  target: {
    width: touch,
    height: touch,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: touch / 2,
  },
  round: {
    width: 38,
    height: 38,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 19,
    borderWidth: 1,
    borderColor: "transparent",
  },
  mark: {
    position: "absolute",
    top: 7,
    right: 7,
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  // Out of the layout and inside the button. It grows over the icon, never
  // over what stands beside the button.
  badge: {
    position: "absolute",
    top: 0,
    right: 0,
    minWidth: 20,
    minHeight: 20,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
    borderWidth: 2,
    borderColor: c.bg,
    borderRadius: 12,
    pointerEvents: "none",
  },
  count: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
}));
