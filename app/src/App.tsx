import type { ReactNode } from "react";
import { KeyboardAvoidingView, StyleSheet, View } from "react-native";
import {
  initialWindowMetrics,
  SafeAreaProvider,
  SafeAreaView,
} from "react-native-safe-area-context";
import { useSystemLanguage, useSystemTheme, useWindowFrame } from "./platform";
import { Guard, Setup, Starting } from "./screens/Setup";
import { SessionProvider, useSession } from "./session";
import { Shell } from "./Shell";
import { useCover } from "./trail";
import {
  Overlays,
  Sky,
  themed,
  ThemeProvider,
  useBackAction,
  useBackHandler,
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
  useSystemLanguage(language);
  return (
    <Root theme={theme}>
      <Covers />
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

/** The way back closes what covers the screen first. */
function Covers() {
  const { waits, press } = useBackHandler();
  useCover(waits, press);
  return null;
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
  useWindowFrame();
  useSystemTheme(props.theme, useDark());
  useBackAction();
  return (
    <KeyboardAvoidingView
      behavior="padding"
      style={[styles.fill, colored.window]}
    >
      <View style={styles.fill}>
        <Sky />
        <Guard>
          <Overlays>{props.children}</Overlays>
        </Guard>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
const useStyles = themed((c) => ({ window: { backgroundColor: c.bg } }));
