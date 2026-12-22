import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { parseAddress } from "../../client/address.js";
import { commands } from "../../client/commands.js";
import { connection } from "../../client/connection.js";
import { problems } from "../../client/labels.js";
import type { Saved } from "../../client/saved.js";
import type { State } from "../../client/snapshot.js";
import { Button } from "./Button";
import { Console } from "./Console";
import { translator } from "./language";
import { newRequestId, platform } from "./platform";
import { Setup, type Problem } from "./Setup";
import { load, save } from "./storage";
import { shared } from "./theme";

type Phase =
  // Read the saved connection, then its first snapshot. A network problem
  // keeps the connection and goes on retrying.
  | { name: "starting"; saved?: Saved; problem?: Problem }
  | { name: "setup"; saved?: Saved; checking: boolean; problem?: Problem }
  | { name: "console"; state: State; online: boolean };

export function App() {
  const [view, setView] = useState<Phase>({ name: "starting" });
  const client = useRef<ReturnType<typeof connection>>(undefined);
  const submit = useRef<ReturnType<typeof commands>["submit"]>(undefined);

  // `typed` is a connection from the setup form. It replaces the saved one
  // only after an authenticated snapshot.
  function start(saved: Saved, origin: string, typed: boolean) {
    client.current?.close();
    let ready = false;
    const current = connection(platform(origin), saved.token, {
      async render(state) {
        if (!ready && typed) {
          try {
            await save(saved);
          } catch {
            current.close();
            return setView({
              name: "setup",
              saved,
              checking: false,
              problem: "storage",
            });
          }
          if (client.current !== current) return;
        }
        ready = true;
        setView({ name: "console", state, online: true });
      },
      offline(error) {
        const problem = error?.kind;
        if (ready)
          setView((view) =>
            view.name === "console" ? { ...view, online: false } : view,
          );
        else if (typed) {
          current.close();
          setView({ name: "setup", saved, checking: false, problem });
        } else setView({ name: "starting", saved, problem });
      },
      logout: () =>
        setView({ name: "setup", saved, checking: false, problem: "token" }),
    });
    client.current = current;
    const unconfirmed = new Map<string, string>();
    submit.current = commands({
      ...current,
      store: {
        get: (key) => unconfirmed.get(key),
        set: (key, value) => unconfirmed.set(key, value),
        remove: (key) => unconfirmed.delete(key),
      },
      newId: newRequestId,
    }).submit;
  }

  useEffect(() => {
    load().then(
      (saved) => {
        const parsed = saved && parseAddress(saved.host, String(saved.port));
        if (saved && parsed && "address" in parsed) {
          setView({ name: "starting", saved });
          start(saved, parsed.address.origin, false);
        } else setView({ name: "setup", checking: false });
      },
      () => setView({ name: "setup", checking: false, problem: "storage" }),
    );
    return () => client.current?.close();
  }, []);

  const tr = translator(
    view.name === "console" ? view.state.language : undefined,
  );
  return (
    <SafeAreaProvider>
      <StatusBar barStyle="dark-content" />
      <SafeAreaView style={shared.screen}>
        <KeyboardAvoidingView behavior="padding" style={shared.screen}>
          {view.name === "starting" && (
            <View style={styles.starting}>
              <ActivityIndicator />
              <Text style={shared.text}>{tr("Connecting…")}</Text>
              {view.problem && (
                <>
                  <Text accessibilityRole="alert" style={shared.error}>
                    {tr(problems[view.problem])}
                  </Text>
                  <Button
                    id="edit"
                    label={tr("Edit connection")}
                    onPress={() => {
                      client.current?.close();
                      setView({
                        name: "setup",
                        saved: view.saved,
                        checking: false,
                      });
                    }}
                  />
                </>
              )}
            </View>
          )}
          {view.name === "setup" && (
            <Setup
              tr={tr}
              initial={view.saved}
              checking={view.checking}
              problem={view.problem}
              onProblem={(problem) =>
                setView({ ...view, checking: false, problem })
              }
              onConnect={(saved, origin) => {
                setView({ name: "setup", saved, checking: true });
                start(saved, origin, true);
              }}
            />
          )}
          {view.name === "console" && (
            <Console
              tr={tr}
              state={view.state}
              online={view.online}
              send={async (text) => {
                // The spike has no prompt for an earlier unconfirmed send.
                const outcome = await submit.current?.(
                  "mainstage/send",
                  { text },
                  true,
                );
                return !!outcome?.result;
              }}
            />
          )}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  starting: { flex: 1, justifyContent: "center", padding: 20, gap: 16 },
});
