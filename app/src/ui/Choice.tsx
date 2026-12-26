import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Animated, StyleSheet, View, type ViewInstance } from "react-native";
import { Icon } from "./Icon";
import { move, stands } from "./motion";
import { tabKeys, tabStop } from "./platform";
import { Press, useFeedback } from "./Press";
import { radius, touch } from "./sizes";
import { Spinner } from "./Status";
import { Text } from "./Text";
import { themed } from "./theme";

/** A setting that takes effect at once. `busy` holds it while it is saved. */
export function Switch(props: {
  id?: string;
  label: string;
  leading?: boolean;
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
  const at = useRef(new Animated.Value(value ? 1 : 0)).current;
  useEffect(() => move(at, value ? 1 : 0, "settle"), [at, value]);
  return (
    <Press
      id={props.id}
      accessibilityRole="switch"
      accessibilityLabel={props.label}
      accessibilityHint={props.detail}
      aria-checked={value}
      aria-disabled={disabled}
      aria-busy={busy}
      disabled={disabled}
      onPress={() => props.onChange(!value)}
      style={[styles.switch, props.leading && styles.leading]}
    >
      <View style={styles.text}>
        <Text kind="label">{props.label}</Text>
        {!!props.detail && <Text kind="small">{props.detail}</Text>}
      </View>
      {busy && <Spinner tone="muted" />}
      <View style={[styles.track, !!props.disabled && styles.disabled]}>
        <Animated.View
          style={[StyleSheet.absoluteFill, styles.on, { opacity: at }]}
        />
        <Animated.View
          style={[
            styles.knob,
            { transform: [{ translateX: between(at, 0, 18) }] },
          ]}
        />
      </View>
    </Press>
  );
}

/** What `at` stands for on its way from 0 to 1. */
const between = (at: Animated.Value, start: number, end: number) =>
  at.interpolate({ inputRange: [0, 1], outputRange: [start, end] });

type Option<T> = { value: T; label: string; disabled?: boolean };
type Choices<T> = {
  /** Announced for the group, and each option's testID with its value. */
  label: string;
  id?: string;
  value: T;
  onChange: (value: T) => void;
};

/** A few short alternatives beside each other. */
export function Segments<T extends string | number>(
  props: Choices<T> & { options: Option<T>[] },
) {
  return <Track {...props} role="radio" />;
}

/**
 * The pages of a screen, drawn like Segments. A `mark` puts a dot on a tab
 * and is announced with its label.
 */
export function Tabs<T extends string | number>(
  props: Choices<T> & { options: (Option<T> & { mark?: string })[] },
) {
  return <Track {...props} role="tab" />;
}

/** Beside the label of a segment */
const aside = 13;
/** How far from its place a thumb starts, and how many times as large. */
type Start = { x: number; y: number; width: number; height: number };

const split = <T,>(all: T[], count: number) =>
  Array.from({ length: Math.ceil(all.length / count) }, (_, i) =>
    all.slice(i * count, (i + 1) * count),
  );

/**
 * One track for all options. If their labels do not fit, it has the fewest
 * lines that do, with as many in each, so that none is left there alone. No
 * style does that: React Native measures a row that grows within a wrap as
 * wide as the whole line, and then keeps room for a second one.
 */
function Track<T extends string | number>(
  props: Choices<T> & {
    role: "radio" | "tab";
    options: (Option<T> & { mark?: string })[];
  },
) {
  const styles = useStyles();
  const feedback = useFeedback();
  const { id, role, value: chosen, options } = props;
  const [perLine, setPerLine] = useState(options.length);
  const track = useRef<ViewInstance>(null);
  const labels = useRef(new Map<T, ViewInstance | null>()).current;
  const fit = () => {
    const room = track.current?.clientWidth;
    // Nothing has a width while the screen is hidden.
    if (!room) return;
    const widths = options.map(({ value }) =>
      Math.max(touch, (labels.get(value)?.offsetWidth ?? 0) + 2 * aside),
    );
    const fits = (count: number) =>
      split(widths, count).every(
        (line) => line.reduce((sum, width) => sum + width) <= room,
      );
    let count = options.length;
    for (let lines = 2; count > 1 && !fits(count); lines++)
      count = Math.ceil(options.length / lines);
    if (count === perLine) return;
    setPerLine(count);
    // The segments are new, and the thumb has not moved.
    setStart(undefined);
  };
  const places = useRef(new Map<T, ViewInstance | null>()).current;
  const last = useRef(chosen);
  const [start, setStart] = useState<Start>();
  // The thumb is a part of the chosen segment, so a wrap or a new window needs
  // no measurement. Only its way from the last segment does, and it has to be
  // known before the new choice is shown.
  useLayoutEffect(() => {
    if (last.current === chosen) return;
    const [from, to] = [last.current, chosen].map((value) =>
      places.get(value)?.getBoundingClientRect(),
    );
    last.current = chosen;
    setStart(
      // One of them can be gone or hidden.
      from?.width && to?.width && !stands()
        ? {
            x: from.x - to.x + (from.width - to.width) / 2,
            y: from.y - to.y + (from.height - to.height) / 2,
            width: from.width / to.width,
            height: from.height / to.height,
          }
        : undefined,
    );
  }, [places, chosen]);
  useLayoutEffect(fit);
  return (
    <View
      ref={track}
      onLayout={fit}
      accessibilityRole={role === "tab" ? "tablist" : "radiogroup"}
      accessibilityLabel={props.label}
      {...tabKeys}
      style={styles.segments}
    >
      {split(options, perLine).map((line, i) => (
        <View key={i} style={styles.line}>
          {line.map(({ value, label, mark, disabled }) => {
            const checked = value === chosen;
            return (
              <Press
                key={value}
                id={id && id + "-" + value}
                accessibilityRole={role}
                accessibilityLabel={mark && label + " · " + mark}
                // react-native-web knows only these names of the state.
                aria-selected={role === "tab" ? checked : undefined}
                aria-checked={role === "radio" ? checked : undefined}
                aria-disabled={disabled}
                {...tabStop(checked && !disabled)}
                disabled={disabled}
                onPress={() => props.onChange(value)}
                style={[styles.segment, disabled && styles.disabled]}
              >
                {(state) => (
                  <>
                    <View
                      ref={(node) => void places.set(value, node)}
                      pointerEvents="none"
                      style={[styles.place, !checked && feedback(state)]}
                    >
                      {checked && (
                        <Thumb id={id && id + "-thumb"} start={start} />
                      )}
                    </View>
                    <View
                      ref={(node) => void labels.set(value, node)}
                      style={styles.label}
                    >
                      <Text kind="label" tone={checked ? "ink" : "mid"}>
                        {label}
                      </Text>
                      {!!mark && <View style={styles.issue} />}
                    </View>
                  </>
                )}
              </Press>
            );
          })}
        </View>
      ))}
    </View>
  );
}

function Thumb({ id, start }: { id?: string; start?: Start }) {
  const styles = useStyles();
  const at = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (start) move(at, 1, "settle");
  }, [at, start]);
  return (
    <Animated.View
      testID={id}
      style={[
        styles.thumb,
        start && {
          transform: [
            { translateX: between(at, start.x, 0) },
            { translateY: between(at, start.y, 0) },
            { scaleX: between(at, start.width, 1) },
            { scaleY: between(at, start.height, 1) },
          ],
        },
      ]}
    />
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
      {...(!multiple && tabKeys)}
      style={styles.options}
    >
      {props.options.map(({ value, label, detail, leading, ...option }) => {
        const checked = chosen.includes(value);
        const disabled = !!props.disabled || !!option.disabled;
        return (
          <Press
            key={value}
            id={props.id && props.id + "-" + value}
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
            fill={checked ? "selected" : "tint"}
            style={[
              styles.option,
              checked && styles.chosen,
              disabled && styles.disabled,
            ]}
          >
            <Mark checked={checked} round={!multiple} />
            {leading}
            <View style={styles.text}>
              <Text>{label}</Text>
              {!!detail && <Text kind="small">{detail}</Text>}
            </View>
          </Press>
        );
      })}
    </View>
  );
}

/** A checkbox, or `round` a radio button. */
function Mark({ checked, round }: { checked: boolean; round: boolean }) {
  const styles = useStyles();
  const at = useRef(new Animated.Value(checked ? 1 : 0)).current;
  useEffect(() => move(at, checked ? 1 : 0, "appear"), [at, checked]);
  return (
    <View style={[styles.box, round && styles.circle]}>
      <Animated.View
        style={[
          styles.checked,
          round && styles.circle,
          { opacity: at, transform: [{ scale: between(at, 0.5, 1) }] },
        ]}
      >
        {round ? (
          <View style={styles.dot} />
        ) : (
          <Icon name="check" size={13} tone="onPrimary" />
        )}
      </Animated.View>
    </View>
  );
}

const useStyles = themed((c) => ({
  text: { flex: 1, minWidth: 0 },
  disabled: { opacity: 0.45 },
  switch: {
    minHeight: touch,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    // The feedback reaches beyond the text, which stays in line with others.
    marginHorizontal: -8,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: radius.control,
  },
  leading: { flexDirection: "row-reverse" },
  track: {
    width: 44,
    height: 26,
    padding: 3,
    borderRadius: 13,
    backgroundColor: c.edge,
  },
  on: { borderRadius: 13, backgroundColor: c.live },
  knob: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: c.white,
    boxShadow: "0 1px 3px " + c.shade,
  },
  segments: {
    borderWidth: 1,
    borderColor: "transparent",
    borderRadius: 24,
    backgroundColor: c.chip,
  },
  line: { flexDirection: "row" },
  segment: {
    flexGrow: 1,
    minWidth: touch,
    minHeight: touch,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: aside,
    paddingVertical: 6,
    borderRadius: 24,
  },
  label: { flexDirection: "row", alignItems: "center", gap: 7 },
  // What a segment draws is smaller than what a finger hits.
  place: {
    position: "absolute",
    top: 3,
    right: 3,
    bottom: 3,
    left: 3,
    borderRadius: 22,
  },
  thumb: {
    flex: 1,
    borderWidth: 1,
    borderColor: c.line,
    borderRadius: 22,
    boxShadow: "0 1px 4px " + c.lift,
    backgroundColor: c.segment,
  },
  issue: { width: 6, height: 6, borderRadius: 3, backgroundColor: c.amber },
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
  chosen: { backgroundColor: c.positive, borderColor: c.green },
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
  // Above the border of the box
  checked: {
    position: "absolute",
    top: -1.5,
    right: -1.5,
    bottom: -1.5,
    left: -1.5,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 5,
    backgroundColor: c.primary,
  },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: c.onPrimary },
}));
