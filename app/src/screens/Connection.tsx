import { useRef, useState } from "react";
import { View, type TextInputInstance } from "react-native";
import { problems } from "../../../client/labels.js";
import { tr } from "../../../client/text.js";
import { parseAddress } from "../../../client/address.js";
import { useActions, useSession, type Problem } from "../session";
import { Button, Fact, Field, Section, Text } from "../ui";

/** The address and token form, for the setup and the settings. */
export function ConnectionForm(props: {
  problem?: Problem;
  onConnected?: () => void;
}) {
  const saved = useSession((s) => s.connection);
  const { connect } = useActions();
  const [host, setHost] = useState(saved?.host ?? "");
  const [port, setPort] = useState(String(saved?.port ?? 8769));
  const [token, setToken] = useState("");
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState(props.problem);
  const next = useRef<{
    port: TextInputInstance | null;
    token: TextInputInstance | null;
  }>({
    port: null,
    token: null,
  });
  async function submit() {
    const parsed = parseAddress(host, port);
    if ("problem" in parsed) return setProblem(parsed.problem);
    if (!token.trim()) return setProblem("empty");
    const { origin, ...address } = parsed.address;
    setProblem(undefined);
    setChecking(true);
    const outcome = await connect({ ...address, token: token.trim() });
    setChecking(false);
    setProblem(outcome.problem);
    if (outcome.connected) props.onConnected?.();
  }
  const field = {
    editable: !checking,
    autoCapitalize: "none",
    autoCorrect: false,
    autoComplete: "off",
  } as const;
  const text = problem && tr(problems[problem]);
  return (
    <View style={{ gap: 16 }}>
      <Field
        {...field}
        id="host"
        label={tr("Address")}
        placeholder="100.64.0.1"
        keyboardType="numbers-and-punctuation"
        value={host}
        onChangeText={setHost}
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => next.current.port?.focus()}
        error={problem === "address" ? text : undefined}
      />
      <Field
        {...field}
        id="port"
        ref={(input) => void (next.current.port = input)}
        label={tr("Port")}
        keyboardType="number-pad"
        value={port}
        onChangeText={setPort}
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => next.current.token?.focus()}
        error={problem === "port" ? text : undefined}
      />
      <Field
        {...field}
        id="token"
        ref={(input) => void (next.current.token = input)}
        label={tr("Access token")}
        hint={tr("Read web.token in the daemon state directory.")}
        importantForAutofill="no"
        textContentType="none"
        secureTextEntry
        returnKeyType="go"
        value={token}
        onChangeText={setToken}
        onSubmitEditing={() => void submit()}
        error={problem === "empty" || problem === "token" ? text : undefined}
      />
      {text && !["address", "port", "empty", "token"].includes(problem) && (
        <Text accessibilityRole="alert" tone="red">
          {text}
        </Text>
      )}
      <Button
        id="connect"
        kind="primary"
        label={checking ? tr("Connecting…") : tr("Connect")}
        busy={checking}
        onPress={() => void submit()}
      />
    </View>
  );
}

/** Settings → Connection. Placeholder of the connection task. */
export function Connection() {
  const saved = useSession((s) => s.connection);
  const online = useSession((s) => s.online);
  const { signOut } = useActions();
  const [editing, setEditing] = useState(false);
  return (
    <Section title={tr("Connection")}>
      <Fact label={tr("Address")}>
        {saved ? saved.host + ":" + saved.port : "—"}
      </Fact>
      <Fact label={tr("State")}>
        {online ? tr("Connected") : tr("Offline")}
      </Fact>
      {editing ? (
        <ConnectionForm onConnected={() => setEditing(false)} />
      ) : (
        <Button
          id="edit-connection"
          label={tr("Edit connection")}
          onPress={() => setEditing(true)}
        />
      )}
      <Button
        id="sign-out"
        icon="logout"
        label={tr("Sign out")}
        onPress={() => void signOut()}
      />
    </Section>
  );
}
