import { useState } from "react";
import { ScrollView, StyleSheet, Text, TextInput } from "react-native";
import { parseAddress } from "../../client/address.js";
import { problems } from "../../client/labels.js";
import type { Saved } from "../../client/saved.js";
import { Button } from "./Button";
import type { Translate } from "./language";
import { colors, shared } from "./theme";

export type Problem = keyof typeof problems;

export function Setup(props: {
  tr: Translate;
  initial?: Pick<Saved, "host" | "port">;
  checking: boolean;
  problem?: Problem;
  onProblem: (problem: Problem) => void;
  onConnect: (connection: Saved, origin: string) => void;
}) {
  const { tr, checking } = props;
  const [host, setHost] = useState(props.initial?.host ?? "");
  const [port, setPort] = useState(String(props.initial?.port ?? 8769));
  const [token, setToken] = useState("");
  function connect() {
    const parsed = parseAddress(host, port);
    if ("problem" in parsed) return props.onProblem(parsed.problem);
    const key = token.trim();
    if (!key) return props.onProblem("empty");
    const { origin, ...address } = parsed.address;
    props.onConnect({ ...address, token: key }, origin);
  }
  const field = {
    style: shared.input,
    editable: !checking,
    autoCapitalize: "none",
    autoCorrect: false,
    autoComplete: "off",
    placeholderTextColor: colors.muted,
  } as const;
  return (
    <ScrollView
      contentContainerStyle={styles.form}
      keyboardShouldPersistTaps="handled"
    >
      <Text accessibilityRole="header" style={styles.title}>
        Aeolus
      </Text>
      <Text style={shared.muted}>
        {tr("Enter the web listener of your daemon and its token.")}
      </Text>
      <Text style={shared.text}>{tr("Address")}</Text>
      <TextInput
        {...field}
        testID="host"
        accessibilityLabel={tr("Address")}
        placeholder="100.64.0.1"
        keyboardType="numbers-and-punctuation"
        value={host}
        onChangeText={setHost}
      />
      <Text style={shared.text}>{tr("Port")}</Text>
      <TextInput
        {...field}
        testID="port"
        accessibilityLabel={tr("Port")}
        keyboardType="number-pad"
        value={port}
        onChangeText={setPort}
      />
      <Text style={shared.text}>{tr("Access token")}</Text>
      <TextInput
        {...field}
        testID="token"
        accessibilityLabel={tr("Access token")}
        importantForAutofill="no"
        textContentType="none"
        secureTextEntry
        returnKeyType="go"
        value={token}
        onChangeText={setToken}
        onSubmitEditing={connect}
      />
      <Text style={shared.muted}>
        {tr("Read web.token in the daemon state directory.")}
      </Text>
      {props.problem && (
        <Text testID="problem" accessibilityRole="alert" style={shared.error}>
          {tr(problems[props.problem])}
        </Text>
      )}
      <Button
        id="connect"
        label={checking ? tr("Connecting…") : tr("Connect")}
        disabled={checking}
        onPress={connect}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  form: { padding: 20, gap: 10 },
  title: { fontSize: 28, fontWeight: "700", color: colors.text },
});
