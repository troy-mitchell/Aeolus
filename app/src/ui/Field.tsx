import {
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import {
  TextInput,
  useWindowDimensions,
  View,
  type TextInputInstance,
  type TextInputProps,
} from "react-native";
import { Icon, type IconId } from "./Icon";
import { useInSheet } from "./overlay";
import * as platform from "./platform";
import { radius, touch } from "./sizes";
import { Text } from "./Text";
import { themed, useColors } from "./theme";

const lineHeight = 23;

/** Native text scales with the system. Layout dimensions do not. */
export function useFieldLineHeight() {
  const { fontScale } = useWindowDimensions();
  return Math.ceil(lineHeight * Math.max(1, fontScale));
}

/**
 * A text field with its label. `multiline` grows with the text from
 * `minLines` to `maxLines`, then scrolls. `bare` draws only the text, for a
 * caller with a border of its own. Then `label` is only announced. `busy`
 * takes no text while something is sent and can still have the focus. Android
 * would ignore focus() until the end of `editable={false}` is drawn.
 */
export function Field(
  props: Omit<TextInputProps, "style" | "value" | "id" | "ref"> & {
    id?: string;
    label: string;
    value: string;
    onChangeText: (text: string) => void;
    hint?: string;
    error?: string;
    bare?: boolean;
    /** A leading glyph and optional trailing action on a single line. */
    large?: boolean;
    icon?: IconId;
    action?: ReactNode;
    /** A compact message field opens in place on focus. */
    launcher?: boolean;
    busy?: boolean;
    minLines?: number;
    maxLines?: number;
    ref?: Ref<TextInputInstance>;
  },
) {
  const {
    id,
    label,
    hint,
    error,
    bare,
    launcher,
    busy,
    large,
    icon,
    action,
    ...rest
  } = props;
  const { minLines, maxLines, autoFocus, ref, ...input } = rest;
  const own = useRef<TextInputInstance>(null);
  useImperativeHandle(ref, () => own.current!, []);
  const laidOut = platform.useFirstFocus(own, !!autoFocus);
  const inside = useInSheet();
  const editor = platform.useFieldText(
    input.value,
    busy || input.editable === false ? undefined : input.onChangeText,
    inside,
  );
  const styles = useStyles();
  const colors = useColors();
  const [focused, setFocused] = useState(false);
  const line = useFieldLineHeight();
  const around = bare ? 6 : 22;
  const inset = !bare && !input.multiline && !!(icon || action);
  const outline = [
    focused && styles.focused,
    !!error && styles.wrong,
    (busy || input.editable === false) && styles.disabled,
  ];
  const field = (
    <TextInput
      ref={own}
      testID={id}
      accessibilityLabel={label}
      placeholderTextColor={launcher ? "transparent" : colors.muted}
      selectionColor={colors.accent}
      cursorColor={colors.accent}
      aria-busy={busy}
      {...(launcher && platform.parked)}
      {...input}
      {...editor}
      onLayout={(event) => {
        laidOut?.();
        input.onLayout?.(event);
      }}
      onFocus={(event) => {
        setFocused(true);
        input.onFocus?.(event);
      }}
      onBlur={(event) => {
        setFocused(false);
        input.onBlur?.(event);
      }}
      style={[
        styles.input,
        platform.sans,
        platform.field,
        bare
          ? styles.bare
          : inset
            ? styles.inner
            : [styles.boxed, large && styles.large, outline],
        // Keep the text metrics and hint stable as the phone editor opens.
        // Replacing empty native text on focus can invalidate Android's
        // first input connection before its first commit reaches us.
        input.multiline && [
          platform.growing,
          styles.multiline,
          {
            minHeight: (minLines ?? 3) * line + around,
            maxHeight: (maxLines ?? 8) * line + around,
          },
        ],
        launcher && styles.launcher,
      ]}
    />
  );
  if (bare) return field;
  return (
    <View style={[styles.field, busy && styles.busy]}>
      <Text kind="label">{label}</Text>
      {inset ? (
        <View style={[styles.boxed, styles.group, outline]}>
          {!!icon && (
            <View pointerEvents="none">
              <Icon name={icon} size={17} tone="muted" />
            </View>
          )}
          {field}
          {action}
        </View>
      ) : (
        field
      )}
      {!!error && (
        <Text kind="small" tone="red" accessibilityRole="alert">
          {error}
        </Text>
      )}
      {!!hint && <Text kind="small">{hint}</Text>}
    </View>
  );
}

const useStyles = themed((c) => ({
  field: { gap: 6, paddingBottom: 4 },
  // Below 16 points iOS browsers zoom into a focused field.
  input: { minWidth: 0, fontSize: 16, color: c.ink },
  multiline: { lineHeight, textAlignVertical: "top" },
  boxed: {
    minHeight: touch,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: c.line,
    borderRadius: radius.control,
    backgroundColor: c.raised,
  },
  large: { minHeight: 52, borderColor: "transparent" },
  group: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingRight: 5,
    paddingVertical: 0,
    borderColor: "transparent",
  },
  inner: { flex: 1, alignSelf: "stretch", paddingVertical: 10 },
  bare: { paddingHorizontal: 4, paddingVertical: 3 },
  launcher: { minHeight: 66, maxHeight: 66, padding: 0 },
  focused: { borderColor: c.accent },
  wrong: { borderColor: c.red },
  disabled: { opacity: 0.6 },
  busy: { pointerEvents: "none" },
}));
