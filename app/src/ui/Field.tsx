import { useImperativeHandle, useRef, useState, type Ref } from "react";
import {
  TextInput,
  View,
  type TextInputInstance,
  type TextInputProps,
} from "react-native";
import * as platform from "./platform";
import { radius, touch, type } from "./sizes";
import { Text } from "./Text";
import { themed, useColors } from "./theme";

/**
 * A text field with its label. `multiline` grows with the text from
 * `minLines` to `maxLines`, then scrolls. `bare` draws only the text, for a
 * caller with a border of its own. Then `label` is only announced.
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
    minLines?: number;
    maxLines?: number;
    ref?: Ref<TextInputInstance>;
  },
) {
  const { id, label, hint, error, bare, minLines, maxLines, ...rest } = props;
  const { autoFocus, ref, ...input } = rest;
  const own = useRef<TextInputInstance>(null);
  useImperativeHandle(ref, () => own.current!, []);
  // With React Native's own autoFocus the Android keyboard opened, but often
  // nothing typed on it reached the field. A focus command from an effect
  // sometimes came before the field had a size, and Android then opened no
  // keyboard. Neither was seen with a timer after the layout.
  const wanted = useRef(autoFocus);
  function laidOut() {
    if (!wanted.current) return;
    wanted.current = false;
    setTimeout(() => own.current?.focus(), 1);
  }
  const styles = useStyles();
  const colors = useColors();
  const [focused, setFocused] = useState(false);
  const line = type.reading.lineHeight - 3;
  const around = bare ? 6 : 22;
  const field = (
    <TextInput
      ref={own}
      testID={id}
      accessibilityLabel={label}
      placeholderTextColor={colors.muted}
      selectionColor={colors.accent}
      cursorColor={colors.accent}
      {...input}
      onLayout={(event) => {
        laidOut();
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
          : [
              styles.boxed,
              focused && styles.focused,
              !!error && styles.wrong,
              input.editable === false && styles.disabled,
            ],
        // After the smallest height of a single line.
        input.multiline && [
          platform.growing,
          styles.multiline,
          {
            minHeight: (minLines ?? 3) * line + around,
            maxHeight: (maxLines ?? 8) * line + around,
          },
        ],
      ]}
    />
  );
  if (bare) return field;
  return (
    <View style={styles.field}>
      <Text kind="label">{label}</Text>
      {field}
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
  multiline: { lineHeight: 23, textAlignVertical: "top" },
  boxed: {
    minHeight: touch,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: c.edge,
    borderRadius: radius.control,
    backgroundColor: c.soft,
  },
  bare: { paddingHorizontal: 4, paddingVertical: 3 },
  focused: { borderColor: c.accent },
  wrong: { borderColor: c.red },
  disabled: { opacity: 0.6 },
}));
