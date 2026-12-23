import type { ReactNode } from "react";
import { KeyboardAvoidingView, StyleSheet, View } from "react-native";
import {
  initialWindowMetrics,
  SafeAreaProvider,
  SafeAreaView,
} from "react-native-safe-area-context";
import { problems } from "../../client/labels.js";
import { tr } from "../../client/text.js";
import { useSystemTheme } from "./platform";
import { Setup } from "./screens/Setup";
import { SessionProvider, useActions, useSession } from "./session";
import { Shell } from "./Shell";
import {
  Button,
  Overlays,
  Spinner,
  Text,
  themed,
  ThemeProvider,
  useBackAction,
  useDark,
  type Theme,
} from "./ui";

export function App() {
  return (
    <SessionProvider>
      <Main />
    </SessionProvider>
  );
}

function Main() {
  const theme = useSession((s) => s.preferences.theme);
  // tr() is not reactive. Draw everything again in the other language.
  const language = useSession((s) => s.language);
  const phase = useSession((s) => s.phase);
  return (
    <Root theme={theme}>
      <View key={language} style={styles.fill}>
        {phase === "ready" ? (
          <Shell />
        ) : phase === "setup" ? (
          // The page keeps clear of the lower edge, or of the keyboard.
          <SafeAreaView edges={["top", "left", "right"]} style={styles.fill}>
            <Setup />
          </SafeAreaView>
        ) : (
          <Starting />
        )}
      </View>
    </Root>
  );
}

/** Theme, safe areas, keyboard, back action and overlays around any content. */
export function Root(props: { theme: Theme; children: ReactNode }) {
  return (
    // Without them the first frame would lie below the system's bars.
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <ThemeProvider theme={props.theme}>
        <Window {...props} />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
function Window(props: { theme: Theme; children: ReactNode }) {
  const colored = useStyles();
  useSystemTheme(props.theme, useDark());
  useBackAction();
  return (
    <KeyboardAvoidingView
      behavior="padding"
      style={[styles.fill, colored.window]}
    >
      <View style={styles.fill}>
        <Overlays>{props.children}</Overlays>
      </View>
    </KeyboardAvoidingView>
  );
}

// A saved connection waits here for its first snapshot. A network problem
// keeps it and goes on retrying.
function Starting() {
  const known = useSession((s) => !!s.connection);
  const problem = useSession((s) => s.problem);
  const { edit } = useActions();
  if (!known) return null;
  return (
    <View style={styles.starting}>
      <View style={styles.connecting}>
        {!problem && <Spinner size={16} tone="accent" />}
        <Text tone="mid">{tr("Connecting…")}</Text>
      </View>
      {problem && (
        <>
          <Text accessibilityRole="alert" tone="red" style={styles.center}>
            {tr(problems[problem])}
          </Text>
          <Button id="edit" label={tr("Edit connection")} onPress={edit} />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  starting: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 18,
    padding: 28,
  },
  connecting: { flexDirection: "row", alignItems: "center", gap: 10 },
  center: { textAlign: "center" },
});
const useStyles = themed((c) => ({ window: { backgroundColor: c.bg } }));
