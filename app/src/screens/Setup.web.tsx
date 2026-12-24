import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import {
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
  type TextInputInstance,
} from "react-native";
import { problems } from "../../../client/labels.js";
import { tr } from "../../../client/text.js";
import { here } from "../access.web";
import { trusted } from "../browser";
import { useActions, useSession } from "../session";
import { Button, Field, Icon, Options, Page, Spinner, Text } from "../ui";

/** The sign-in. The page came from its daemon and asks for no address. */
function SignIn() {
  const { connect } = useActions();
  const problem = useSession((s) => s.problem);
  const progress = useSession((s) => s.progress);
  // Someone was signed in or has tried it, and goes on in the field.
  const returned = useSession((s) => !!s.connection);
  const [token, setToken] = useState("");
  const [remember, setRemember] = useState(false);
  const input = useRef<TextInputInstance>(null);
  useEffect(() => {
    if (progress || !returned) return;
    input.current?.focus();
    // Whoever lost the access chooses again.
    if (problem !== "enrollment") setRemember(false);
  }, [progress]);
  if (progress === "loading") return <Progress />;
  function submit() {
    setToken("");
    void connect({ ...here, token: token.trim() }, remember);
  }
  return (
    <Frame>
      {!progress && problem && <Alert text={tr(problems[problem])} />}
      {/* A password manager looks for a form with a name and a password. The
          page submits by itself and the listener forbids a form to do it. */}
      <View role="form" aria-label={tr("Access token")} style={styles.form}>
        <TextInput
          value="aeolus"
          autoComplete="username"
          editable={false}
          style={styles.name}
        />
        <Field
          id="token"
          ref={input}
          label={tr("Access token")}
          secureTextEntry
          autoCapitalize="none"
          autoComplete="current-password"
          spellCheck={false}
          editable={!progress}
          value={token}
          onChangeText={setToken}
          // The focus stays here for another try.
          blurOnSubmit={false}
          onSubmitEditing={submit}
        />
        <Options
          id="remember"
          label={tr("This browser")}
          multiple
          options={[
            { value: "device", label: tr("Remember this device for 30 days") },
          ]}
          value={remember ? ["device"] : []}
          disabled={!!progress}
          onChange={(value) => setRemember(value.length > 0)}
        />
        <Button
          id="connect"
          kind="primary"
          wide
          label={progress ? tr("Connecting…") : tr("Connect")}
          busy={!!progress}
          onPress={submit}
        />
      </View>
      <Text kind="small">
        {tr("Read web.token in the daemon state directory.")}
      </Text>
    </Frame>
  );
}

/** A stored credential. Only a refusal leads back to the form. */
function Restoring() {
  const problem = useSession((s) => s.problem);
  const { resume, edit } = useActions();
  if (!problem) return <Progress />;
  return (
    <Frame>
      <Alert text={tr(problems[problem])} />
      <Button
        id="retry"
        kind="primary"
        wide
        label={tr("Retry")}
        onPress={resume}
      />
      {!trusted && (
        <Button
          id="other-token"
          wide
          label={tr("Use another token")}
          onPress={edit}
        />
      )}
    </Frame>
  );
}

function Progress() {
  const progress = useSession((s) => s.progress);
  if (!progress) return null;
  return (
    <Frame>
      <View accessibilityLiveRegion="polite" style={styles.progress}>
        <Spinner size={16} tone="accent" />
        <Text testID="progress" tone="mid">
          {progress === "loading"
            ? tr("Loading conversations…")
            : tr("Connecting…")}
        </Text>
      </View>
    </Frame>
  );
}

/** Without it an error while drawing would leave an empty page. */
class Boundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <Frame>
        <Alert text={tr("Could not load the workspace. Reload this page.")} />
        <Button
          id="reload"
          kind="primary"
          wide
          label={tr("Reload")}
          onPress={() => location.reload()}
        />
      </Frame>
    );
  }
}

const Alert = ({ text }: { text: string }) => (
  <Text accessibilityRole="alert" tone="red">
    {text}
  </Text>
);

/** Every step of the sign-in has its heading in the same place. */
function Frame({ children }: { children: ReactNode }) {
  const { height } = useWindowDimensions();
  const paddingTop = Math.min(220, Math.max(22, height * 0.21));
  return (
    <Page id="setup">
      <View style={[styles.frame, { paddingTop }]}>
        <View style={styles.brand}>
          <Icon name="wind" size={32} />
          <Text kind="hero">Aeolus</Text>
        </View>
        {children}
      </View>
    </Page>
  );
}

const styles = StyleSheet.create({
  frame: { width: "100%", maxWidth: 340, alignSelf: "center", gap: 13 },
  form: { gap: 13 },
  name: { display: "none" },
  brand: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginBottom: 14,
  },
  progress: { flexDirection: "row", alignItems: "center", gap: 10 },
});

// See access.web.ts. The compiler drops the other branch.
export const { Setup, Starting, Guard } = (
  process.env.EXPO_PUBLIC_AEOLUS_ADDRESS === "1"
    ? require("./Setup.tsx")
    : { Setup: SignIn, Starting: Restoring, Guard: Boundary }
) as typeof import("./Setup");
