import { StyleSheet, View } from "react-native";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import { Button, Icon, Page, Text } from "../ui";
import { ConnectionForm } from "./Connection";

/** The first start, and any start without a working token. */
export function Setup() {
  const saved = useSession((s) => s.connection);
  const problem = useSession((s) => s.problem);
  const { resume } = useActions();
  return (
    <Page>
      <View style={styles.form}>
        <View style={styles.brand}>
          <Icon name="wind" size={32} />
          <Text kind="hero">Aeolus</Text>
        </View>
        <Text tone="mid">
          {tr("Enter the web listener of your daemon and its token.")}
        </Text>
        <ConnectionForm problem={problem} />
        {saved && !problem && (
          <Button kind="quiet" label={tr("Cancel")} onPress={resume} />
        )}
      </View>
    </Page>
  );
}

const styles = StyleSheet.create({
  form: {
    width: "100%",
    maxWidth: 400,
    alignSelf: "center",
    gap: 18,
    paddingTop: 28,
  },
  brand: { flexDirection: "row", alignItems: "center", gap: 12 },
});
