import type { ReactNode } from "react";
import { View } from "react-native";
import { Icon, type IconId } from "./Icon";
import { Press } from "./Press";
import { radius, touch } from "./sizes";
import { Text } from "./Text";
import { themed, type Tone } from "./theme";

/**
 * One line of a list or a menu. `leading` and `trailing` take any small
 * component, `icon` is the usual leading one. Without `onPress` it is text.
 */
export function Row(props: {
  id?: string;
  title: string;
  detail?: string;
  /** Lines of the detail, 1 by default. */
  lines?: number;
  icon?: IconId;
  leading?: ReactNode;
  trailing?: ReactNode;
  tone?: Tone;
  selected?: boolean;
  disabled?: boolean;
  /** Announced instead of the title and the detail. */
  label?: string;
  onPress?: () => void;
}) {
  const styles = useStyles();
  const { tone, detail, selected } = props;
  const content = (
    <>
      {props.leading ??
        (props.icon && <Icon name={props.icon} tone={tone ?? "mid"} />)}
      <View style={styles.text}>
        <Text
          kind="label"
          tone={tone}
          lines={detail === undefined ? 2 : 1}
          style={!selected && styles.plain}
        >
          {props.title}
        </Text>
        {!!detail && (
          <Text kind="small" lines={props.lines ?? 1}>
            {detail}
          </Text>
        )}
      </View>
      {props.trailing}
    </>
  );
  if (!props.onPress)
    return (
      <View testID={props.id} style={styles.row}>
        {content}
      </View>
    );
  return (
    <Press
      id={props.id}
      tip={props.label}
      accessibilityRole="button"
      accessibilityLabel={props.label}
      aria-selected={selected}
      aria-disabled={props.disabled}
      disabled={props.disabled}
      onPress={props.onPress}
      fill={selected ? "tint" : "none"}
      style={[
        styles.row,
        selected && styles.active,
        props.disabled && styles.disabled,
      ]}
    >
      {content}
    </Press>
  );
}

/** Rows below each other. Their text lines up with the text around them. */
export function Rows({ children }: { children: ReactNode }) {
  return <View style={{ marginHorizontal: -11 }}>{children}</View>;
}

/** A name on the left and its value on the right. A string value is muted. */
export function Fact(props: { label: string; children: ReactNode }) {
  const styles = useStyles();
  const { children } = props;
  return (
    <View style={styles.fact}>
      <Text>{props.label}</Text>
      <View style={styles.value}>
        {typeof children === "string" || typeof children === "number" ? (
          <Text kind="small" selectable style={styles.right}>
            {children}
          </Text>
        ) : (
          children
        )}
      </View>
    </View>
  );
}

const useStyles = themed((c) => ({
  row: {
    minHeight: touch,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: radius.control,
  },
  text: { flex: 1, minWidth: 0 },
  plain: { fontWeight: "400" },
  active: { backgroundColor: c.active },
  disabled: { opacity: 0.45 },
  fact: {
    minHeight: 30,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 18,
  },
  value: {
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
  },
  right: { flexShrink: 1, textAlign: "right" },
}));
