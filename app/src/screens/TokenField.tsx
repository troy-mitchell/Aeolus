import { useEffect, useState, type RefObject } from "react";
import { Platform, type TextInputInstance } from "react-native";
import { tr } from "../../../client/text.js";
import { Field, IconButton } from "../ui";

/** Only a daemon-served sign-in belongs to a browser password manager. */
export function TokenField(props: {
  input: RefObject<TextInputInstance | null>;
  browser?: boolean;
  value: string;
  editable: boolean;
  onChangeText: (text: string) => void;
  onSubmit: () => void;
  error?: string;
}) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!props.editable) setShown(false);
  }, [props.editable]);
  return (
    <Field
      id="token"
      label={tr("Access token")}
      placeholder={tr("Enter access token")}
      ref={props.input}
      icon="key"
      autoCapitalize="none"
      autoCorrect={false}
      spellCheck={false}
      secureTextEntry={!shown}
      autoComplete={props.browser ? "current-password" : "off"}
      {...(props.browser
        ? { blurOnSubmit: false }
        : {
            // A keyboard must not learn even the temporarily visible token.
            keyboardType:
              shown && Platform.OS === "android"
                ? ("visible-password" as const)
                : ("default" as const),
            importantForAutofill: "no" as const,
            textContentType: "none" as const,
          })}
      editable={props.editable}
      value={props.value}
      onChangeText={props.onChangeText}
      returnKeyType="go"
      onSubmitEditing={props.onSubmit}
      error={props.error}
      action={
        <IconButton
          id="show-token"
          small
          disabled={!props.editable}
          icon={shown ? "hide" : "show"}
          label={shown ? tr("Hide token") : tr("Show token")}
          onPress={() => setShown(!shown)}
        />
      }
    />
  );
}
