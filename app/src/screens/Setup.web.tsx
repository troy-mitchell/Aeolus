import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import {
  StyleSheet,
  TextInput,
  View,
  type TextInputInstance,
} from "react-native";
import { problems } from "../../../client/labels.js";
import { tr } from "../../../client/text.js";
import { here } from "../access.web";
import { trusted } from "../browser";
import { useActions, useSession } from "../session";
import { Button, Switch, Spinner, Text } from "../ui";
import { TokenField } from "./TokenField";
import { Welcome, TokenHint } from "./Welcome";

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
    <Welcome
      host={here.host}
      description={tr("Use the access token from your daemon.")}
    >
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
        <TokenField
          browser
          input={input}
          editable={!progress}
          value={token}
          onChangeText={setToken}
          onSubmit={submit}
        />
        <Switch
          id="remember-device"
          leading
          label={tr("Remember this device for 30 days")}
          value={remember}
          disabled={!!progress}
          onChange={setRemember}
        />
        <Button
          id="connect"
          large
          kind="primary"
          wide
          label={progress ? tr("Connecting…") : tr("Connect")}
          busy={!!progress}
          onPress={submit}
        />
      </View>
      <TokenHint />
    </Welcome>
  );
}

/** A stored credential. Only a refusal leads back to the form. */
function Restoring() {
  const problem = useSession((s) => s.problem);
  const { resume, edit } = useActions();
  if (!problem) return <Progress />;
  return (
    <Welcome>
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
    </Welcome>
  );
}

function Progress() {
  const progress = useSession((s) => s.progress);
  if (!progress) return null;
  return (
    <Welcome>
      <View accessibilityLiveRegion="polite" style={styles.progress}>
        <Spinner size={16} tone="accent" />
        <Text testID="progress" tone="mid">
          {progress === "loading"
            ? tr("Loading conversations…")
            : tr("Connecting…")}
        </Text>
      </View>
    </Welcome>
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
      <Welcome>
        <Alert text={tr("Could not load the workspace. Reload this page.")} />
        <Button
          id="reload"
          kind="primary"
          wide
          label={tr("Reload")}
          onPress={() => location.reload()}
        />
      </Welcome>
    );
  }
}

const Alert = ({ text }: { text: string }) => (
  <Text accessibilityRole="alert" tone="red">
    {text}
  </Text>
);

const styles = StyleSheet.create({
  form: { gap: 14 },
  name: { display: "none" },
  progress: { flexDirection: "row", alignItems: "center", gap: 10 },
});

// See access.web.ts. The compiler drops the other branch.
export const { Setup, Starting, Guard } = (
  process.env.EXPO_PUBLIC_AEOLUS_ADDRESS === "1"
    ? require("./Setup.tsx")
    : { Setup: SignIn, Starting: Restoring, Guard: Boundary }
) as typeof import("./Setup");
