import { StyleSheet, useWindowDimensions, View } from "react-native";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import { Icon, Page, Text, useBack, useKeyboard } from "../ui";
import { ConnectionForm } from "./Connection";

/** The first start, and any start without a working token. */
export function Setup() {
  const saved = useSession((s) => s.connection);
  const problem = useSession((s) => s.problem);
  const { resume } = useActions();
  const { height } = useWindowDimensions();
  // Next to the keyboard the whole form needs the height.
  const top = useKeyboard()
    ? 0
    : Math.min(170, Math.max(14, (height - 560) / 2));
  // The daemon refused the saved token. Trying it again changes nothing.
  const usable = !!saved && !problem;
  useBack(usable, resume);
  return (
    <Page id="setup">
      <View style={[styles.form, { paddingTop: top }]}>
        <View style={styles.brand}>
          <Icon name="wind" size={32} />
          <Text kind="hero">Aeolus</Text>
        </View>
        <Text tone="mid" style={styles.about}>
          {tr("Enter the web listener of your daemon and its token.")}
        </Text>
        <ConnectionForm
          problem={problem}
          onCancel={usable ? resume : undefined}
        />
      </View>
    </Page>
  );
}

const styles = StyleSheet.create({
  form: {
    width: "100%",
    maxWidth: 400,
    alignSelf: "center",
    gap: 14,
    paddingHorizontal: 6,
  },
  brand: { flexDirection: "row", alignItems: "center", gap: 12 },
  about: { marginBottom: 6 },
});
