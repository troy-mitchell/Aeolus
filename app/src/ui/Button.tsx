import { View } from "react-native";
import { Icon, type IconId } from "./Icon";
import { controls } from "./platform";
import { Press, useFeedback } from "./Press";
import { radius, touch, type Side } from "./sizes";
import { Spinner } from "./Status";
import { Text } from "./Text";
import { themed, useColors, type Tone } from "./theme";

type Common = {
  /** testID */
  id?: string;
  /** Visible on a button and announced for an icon button. */
  label: string;
  /** `quiet` has no border or fill of its own. */
  kind?: "default" | "primary" | "danger" | "quiet";
  disabled?: boolean;
  onPress: () => void;
};

const tones: Record<NonNullable<Common["kind"]>, Tone> = {
  default: "ink",
  primary: "bg",
  danger: "red",
  quiet: "mid",
};

/** `busy` shows a spinner and ignores presses. `wide` fills the row. */
export function Button(
  props: Common & { icon?: IconId; busy?: boolean; wide?: boolean },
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
      fill={kind === "primary" ? "solid" : "none"}
      style={[
        styles.button,
        styles[kind],
        props.wide && styles.wide,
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
 * A round button with only an icon. `mark` puts a dot on it. `small` draws a
 * lighter icon for use beside text and keeps the full touch target.
 */
export function IconButton(
  props: Common & {
    icon: IconId;
    busy?: boolean;
    mark?: Tone;
    small?: boolean;
    /** The side panel that it opens or closes */
    panel?: { side: Side; open: boolean };
  },
) {
  const { kind = "quiet", busy = false, small = false } = props;
  const styles = useStyles();
  const colors = useColors();
  const feedback = useFeedback(kind === "primary" ? "solid" : "none");
  const tone = small && kind === "quiet" ? "muted" : tones[kind];
  const disabled = !!props.disabled || busy;
  return (
    <Press
      id={props.id}
      tip={props.label}
      accessibilityRole="button"
      accessibilityLabel={props.label}
      aria-disabled={disabled}
      aria-busy={busy}
      {...(props.panel && controls(props.panel.side, props.panel.open))}
      disabled={disabled}
      onPress={props.onPress}
      style={styles.target}
    >
      {(state) => (
        <View
          style={[
            styles.round,
            styles[kind],
            feedback(state),
            disabled && styles.disabled,
          ]}
        >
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
    borderRadius: radius.control,
    borderWidth: 1,
    borderColor: "transparent",
  },
  label: { flexShrink: 1, textAlign: "center" },
  wide: { alignSelf: "stretch" },
  default: { borderColor: c.edge },
  primary: { backgroundColor: c.ink },
  danger: { borderColor: c.edge },
  quiet: { borderColor: "transparent" },
  disabled: { opacity: 0.45 },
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
}));
