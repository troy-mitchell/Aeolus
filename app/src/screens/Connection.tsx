import { useEffect, useRef, useState, type RefObject } from "react";
import {
  AccessibilityInfo,
  Keyboard,
  Platform,
  Pressable,
  View,
  type TextInputInstance,
} from "react-native";
import { parseAddress, splitAddress } from "../../../client/address.js";
import { problems } from "../../../client/labels.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession, type Problem } from "../session";
import {
  Appear,
  Button,
  Card,
  Dot,
  Fact,
  Field,
  IconButton,
  radius,
  Section,
  Text,
  themed,
  touch,
  useBack,
} from "../ui";

// The daemon refuses its own address only if it was entered differently.
const places: Partial<Record<Problem, "host" | "port" | "token">> = {
  address: "host",
  refused: "host",
  unexpected: "host",
  port: "port",
  empty: "token",
  token: "token",
};
const plain = {
  autoCapitalize: "none",
  autoCorrect: false,
  autoComplete: "off",
  spellCheck: false,
} as const;

/** The address and token form, for the setup and the settings. */
export function ConnectionForm(props: {
  /** Why the last connection ended. */
  problem?: Problem;
  /** What a failure leaves as it was. */
  kept?: string;
  onCancel?: () => void;
}) {
  const saved = useSession((s) => s.connection);
  const { connect, cancel } = useActions();
  const [host, setHost] = useState(saved?.host ?? "");
  const [port, setPort] = useState(String(saved?.port ?? 8769));
  const [token, setToken] = useState("");
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState(props.problem);
  useEffect(() => setProblem(props.problem), [props.problem]);
  const portInput = useRef<TextInputInstance>(null);
  const tokenInput = useRef<TextInputInstance>(null);

  // Nobody waits for the outcome after the form is gone.
  const running = useRef(false);
  function stop() {
    if (running.current) cancel();
  }
  useEffect(() => stop, []);
  useBack(checking, stop);

  function edit(set: (value: string) => void) {
    return (value: string) => {
      setProblem(undefined);
      set(value);
    };
  }
  /** Move a port that came with the address to its own field. */
  function split(text: string) {
    const pasted = splitAddress(text);
    setHost(pasted.host);
    if (pasted.port) setPort(pasted.port);
    return { host: pasted.host, port: pasted.port ?? port };
  }
  async function submit() {
    if (running.current) return;
    const address = split(host);
    const parsed = parseAddress(address.host, address.port);
    if ("problem" in parsed) return fail(parsed.problem);
    const { origin, ...target } = parsed.address;
    // Show the progress and the outcome instead of the keyboard.
    Keyboard.dismiss();
    setProblem(undefined);
    setChecking(true);
    running.current = true;
    // A trusted listener needs no token. Only the daemon knows which it is.
    const key = token.trim();
    const outcome = await connect({ ...target, token: key });
    running.current = false;
    setChecking(false);
    // After a success the session has opened the console.
    if (outcome.problem === "token" && !key) fail("empty");
    else if (outcome.problem) fail(outcome.problem);
  }
  function fail(problem: Problem) {
    setProblem(problem);
    AccessibilityInfo.announceForAccessibility(tr(problems[problem]));
  }

  const text = problem && tr(problems[problem]);
  const place = problem && places[problem];
  return (
    <View style={{ gap: 14 }}>
      <Field
        {...plain}
        id="host"
        label={tr("Address")}
        placeholder="100.64.0.1"
        keyboardType="numbers-and-punctuation"
        editable={!checking}
        value={host}
        onChangeText={edit(setHost)}
        // A port may still grow while it is typed. Fast typing and a paste
        // look the same, so both wait until the field is left.
        onBlur={() => split(host)}
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => portInput.current?.focus()}
        error={place === "host" ? text : undefined}
      />
      <Field
        {...plain}
        id="port"
        ref={portInput}
        label={tr("Port")}
        keyboardType="number-pad"
        editable={!checking}
        value={port}
        onChangeText={edit(setPort)}
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => tokenInput.current?.focus()}
        error={place === "port" ? text : undefined}
      />
      <TokenField
        input={tokenInput}
        editable={!checking}
        value={token}
        onChangeText={edit(setToken)}
        onSubmit={() => void submit()}
        error={place === "token" ? text : undefined}
      />
      {text && !place && (
        <Text accessibilityRole="alert" tone="red">
          {text}
        </Text>
      )}
      {!!problem && !!props.kept && <Text kind="small">{props.kept}</Text>}
      <Button
        id="connect"
        kind="primary"
        wide
        label={checking ? tr("Connecting…") : tr("Connect")}
        busy={checking}
        onPress={() => void submit()}
      />
      {(checking || props.onCancel) && (
        <Button
          id="cancel"
          kind="quiet"
          wide
          label={tr("Cancel")}
          // The first press only ends the check. The entries stay.
          onPress={() => (checking ? stop() : props.onCancel?.())}
        />
      )}
    </View>
  );
}

function TokenField(props: {
  input: RefObject<TextInputInstance | null>;
  value: string;
  editable: boolean;
  onChangeText: (text: string) => void;
  onSubmit: () => void;
  error?: string;
}) {
  const styles = useStyles();
  const [shown, setShown] = useState(false);
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <Text kind="label">{tr("Access token")}</Text>
      <View
        style={[
          styles.box,
          focused && styles.focused,
          !!props.error && styles.wrong,
          !props.editable && styles.disabled,
        ]}
      >
        <Pressable
          accessible={false}
          tabIndex={-1}
          style={styles.input}
          onPress={() => props.input.current?.focus()}
        >
          <Field
            {...plain}
            bare
            id="token"
            label={tr("Access token")}
            ref={props.input}
            secureTextEntry={!shown}
            // Keeps Android keyboards from learning the visible token.
            keyboardType={
              shown && Platform.OS === "android"
                ? "visible-password"
                : "default"
            }
            importantForAutofill="no"
            textContentType="none"
            editable={props.editable}
            value={props.value}
            onChangeText={props.onChangeText}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            returnKeyType="go"
            onSubmitEditing={props.onSubmit}
          />
        </Pressable>
        <IconButton
          id="show-token"
          small
          icon={shown ? "hide" : "show"}
          label={shown ? tr("Hide token") : tr("Show token")}
          onPress={() => setShown(!shown)}
        />
      </View>
      {!!props.error && (
        <Text kind="small" tone="red" accessibilityRole="alert">
          {props.error}
        </Text>
      )}
      <Text kind="small">
        {tr("Read web.token in the daemon state directory.")}
      </Text>
    </View>
  );
}

/** Settings → Connection */
export function Connection() {
  const styles = useStyles();
  const saved = useSession((s) => s.connection);
  const online = useSession((s) => s.online);
  const { signOut, confirm } = useActions();
  const [editing, setEditing] = useState(false);
  useBack(editing, () => setEditing(false));
  async function leave() {
    if (
      await confirm({
        title: tr("Sign out?"),
        text: tr(
          "This device forgets the token. Drafts stay here for the same daemon.",
        ),
        action: tr("Sign out"),
        danger: true,
      })
    )
      void signOut();
  }
  return (
    <Section title={tr("Connection")}>
      <View>
        <Fact label={tr("Address")}>
          {saved ? saved.host + ":" + saved.port : "—"}
        </Fact>
        <Fact label={tr("State")}>
          <Dot tone={online ? "green" : "red"} />
          <Text kind="small" testID="connection-state">
            {online ? tr("Connected") : tr("Offline")}
          </Text>
        </Fact>
      </View>
      {editing ? (
        <Appear style={styles.edit}>
          <Card>
            <Text kind="heading" style={styles.heading}>
              {tr("Edit connection")}
            </Text>
            <ConnectionForm
              kept={tr("The saved connection stays in use.")}
              onCancel={() => setEditing(false)}
            />
          </Card>
        </Appear>
      ) : (
        <View style={styles.actions}>
          <Button
            id="edit-connection"
            label={tr("Edit connection")}
            onPress={() => setEditing(true)}
          />
          <Button
            id="sign-out"
            kind="danger"
            icon="logout"
            label={tr("Sign out")}
            onPress={() => void leave()}
          />
        </View>
      )}
    </Section>
  );
}

const useStyles = themed((c) => ({
  field: { gap: 6 },
  // Like a Field, with room for the button.
  box: {
    minHeight: touch,
    flexDirection: "row",
    alignItems: "stretch",
    paddingLeft: 8,
    borderWidth: 1,
    borderColor: c.edge,
    borderRadius: radius.control,
    backgroundColor: c.soft,
  },
  input: { flex: 1, minWidth: 0, justifyContent: "center" },
  focused: { borderColor: c.accent },
  wrong: { borderColor: c.red },
  disabled: { opacity: 0.6 },
  edit: { width: "100%", maxWidth: 430 },
  heading: { paddingBottom: 4 },
  // Signing out is far from what is pressed more often.
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    gap: 8,
  },
}));
