import { Pressable, Text } from "react-native";
import { shared } from "./theme";

export function Button(props: {
  id: string;
  label: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      testID={props.id}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={[shared.button, props.disabled && shared.disabled]}
    >
      <Text style={shared.buttonText}>{props.label}</Text>
    </Pressable>
  );
}
