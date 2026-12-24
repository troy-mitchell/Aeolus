import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { problems } from "../../../client/labels.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import { Button, Spinner, Text, useBack } from "../ui";
import { Welcome } from "./Welcome";
import { ConnectionForm } from "./Connection";

/** The first start, and any start without a working token. */
export function Setup() {
  const saved = useSession((s) => s.connection);
  const problem = useSession((s) => s.problem);
  const { resume } = useActions();
  // The daemon refused the saved token. Trying it again changes nothing.
  const usable = !!saved && !problem;
  useBack(usable, resume);
  return (
    <Welcome description={tr("Enter your daemon address and access token.")}>
      <ConnectionForm
        problem={problem}
        onCancel={usable ? resume : undefined}
      />
    </Welcome>
  );
}

/**
 * A saved connection waits here for its first snapshot. A network problem
 * keeps it and goes on retrying.
 */
export function Starting() {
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

/** The system closes the app after an error while drawing, and says so. */
export const Guard = (props: { children: ReactNode }) => props.children;

const styles = StyleSheet.create({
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
