import { useEffect, useRef, type ReactNode } from "react";
import { Animated, Pressable, View } from "react-native";
import { Icon } from "./Icon";
import { move } from "./motion";
import { radius, touch } from "./sizes";
import { Spinner } from "./Status";
import { Text } from "./Text";
import { themed } from "./theme";

/** A setting that takes effect at once. `busy` holds it while it is saved. */
export function Switch(props: {
  id?: string;
  label: string;
  /** The state in words, or what the setting does. */
  detail?: string;
  value: boolean;
  disabled?: boolean;
  busy?: boolean;
  onChange: (value: boolean) => void;
}) {
  const styles = useStyles();
  const { value, busy = false } = props;
  const disabled = !!props.disabled || busy;
  const at = useRef(new Animated.Value(value ? 16 : 0)).current;
  useEffect(() => move(at, value ? 16 : 0, "settle"), [at, value]);
  return (
    <Pressable
      testID={props.id}
      accessibilityRole="switch"
      accessibilityLabel={props.label}
      accessibilityHint={props.detail}
      aria-checked={value}
      aria-disabled={disabled}
      aria-busy={busy}
      disabled={disabled}
      onPress={() => props.onChange(!value)}
      style={({ pressed }) => [styles.switch, pressed && styles.pressed]}
    >
      <View style={styles.text}>
        <Text kind="label">{props.label}</Text>
        {!!props.detail && <Text kind="small">{props.detail}</Text>}
      </View>
      {busy && <Spinner tone="muted" />}
      <View
        style={[
          styles.track,
          value && styles.on,
          !!props.disabled && styles.disabled,
        ]}
      >
        <Animated.View
          style={[styles.thumb, { transform: [{ translateX: at }] }]}
        />
      </View>
    </Pressable>
  );
}

type Option<T> = { value: T; label: string; disabled?: boolean };

/** A few short alternatives beside each other. */
export function Segments<T extends string | number>(props: {
  /** Announced for the group, and each option's testID with its value. */
  label: string;
  id?: string;
  options: Option<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  const styles = useStyles();
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={props.label}
      style={styles.segments}
    >
      {props.options.map(({ value, label, disabled }) => {
        const checked = value === props.value;
        return (
          <Pressable
            key={value}
            testID={props.id && props.id + "-" + value}
            accessibilityRole="radio"
            aria-checked={checked}
            aria-disabled={disabled}
            disabled={disabled}
            onPress={() => props.onChange(value)}
            style={({ pressed }) => [
              styles.segment,
              (checked || pressed) && styles.active,
              disabled && styles.disabled,
            ]}
          >
            <Text
              kind="label"
              tone={checked ? "ink" : "mid"}
              style={!checked && styles.plain}
            >
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * Longer alternatives below each other. `value` lists the chosen ones and
 * `onChange` receives the new list. Without `multiple` it has at most one.
 */
export function Options<T extends string | number>(props: {
  id?: string;
  label: string;
  options: (Option<T> & { detail?: string; leading?: ReactNode })[];
  value: readonly T[];
  multiple?: boolean;
  disabled?: boolean;
  onChange: (value: T[]) => void;
}) {
  const styles = useStyles();
  const { value: chosen, multiple } = props;
  return (
    <View
      accessibilityRole={multiple ? undefined : "radiogroup"}
      accessibilityLabel={props.label}
      style={styles.options}
    >
      {props.options.map(({ value, label, detail, leading, ...option }) => {
        const checked = chosen.includes(value);
        const disabled = !!props.disabled || !!option.disabled;
        return (
          <Pressable
            key={value}
            testID={props.id && props.id + "-" + value}
            accessibilityRole={multiple ? "checkbox" : "radio"}
            aria-checked={checked}
            aria-disabled={disabled}
            disabled={disabled}
            onPress={() =>
              props.onChange(
                !multiple
                  ? [value]
                  : checked
                    ? chosen.filter((v) => v !== value)
                    : [...chosen, value],
              )
            }
            style={({ pressed }) => [
              styles.option,
              pressed && styles.pressed,
              checked && styles.chosen,
              disabled && styles.disabled,
            ]}
          >
            <View
              style={[
                styles.box,
                !multiple && styles.circle,
                checked && styles.checked,
              ]}
            >
              {checked &&
                (multiple ? (
                  <Icon name="check" size={13} tone="bg" />
                ) : (
                  <View style={styles.dot} />
                ))}
            </View>
            {leading}
            <View style={styles.text}>
              <Text>{label}</Text>
              {!!detail && <Text kind="small">{detail}</Text>}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

const useStyles = themed((c) => ({
  text: { flex: 1, minWidth: 0 },
  pressed: { backgroundColor: c.active },
  disabled: { opacity: 0.45 },
  plain: { fontWeight: "400" },
  switch: {
    minHeight: touch,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 6,
    borderRadius: radius.control,
  },
  track: {
    width: 38,
    height: 22,
    padding: 3,
    borderRadius: 11,
    backgroundColor: c.muted,
  },
  on: { backgroundColor: c.green },
  thumb: {
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: c.sheet,
  },
  segments: { flexDirection: "row", flexWrap: "wrap", gap: 3 },
  segment: {
    minHeight: touch,
    justifyContent: "center",
    paddingHorizontal: 13,
    paddingVertical: 6,
    borderRadius: radius.control,
  },
  active: { backgroundColor: c.active },
  options: { gap: 6 },
  option: {
    minHeight: touch + 2,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: "transparent",
    borderRadius: radius.control,
    backgroundColor: c.hover,
  },
  chosen: { backgroundColor: c.active, borderColor: c.mid },
  box: {
    width: 18,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
    borderColor: c.muted,
    borderRadius: 5,
  },
  circle: { borderRadius: 9 },
  checked: { borderColor: c.ink, backgroundColor: c.ink },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: c.bg },
}));
