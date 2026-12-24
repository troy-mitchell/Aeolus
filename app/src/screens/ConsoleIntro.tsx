import { View, useWindowDimensions } from "react-native";
import { tr } from "../../../client/text.js";
import { useActions } from "../session";
import { Brand, Button, Glass, radius, Text, themed, useKeyboard } from "../ui";
import { Orbit } from "./Welcome";

/** Before the first message the console is also the way into a project. */
export function ConsoleIntro() {
  const styles = useStyles();
  const { show } = useActions();
  const { height, fontScale } = useWindowDimensions();
  const small = useKeyboard() || height < 650 || fontScale > 1.4;
  return (
    <View testID="console-intro" style={styles.intro}>
      {small ? <Brand size={48} /> : <Orbit desktop={false} />}
      <Text kind="title" style={styles.head}>
        {tr("What are we working on?")}
      </Text>
      <Text tone="mid" style={styles.detail}>
        {tr("Start a project or send a message to Console.")}
      </Text>
      <View style={styles.buttons}>
        <Button
          id="intro-new"
          icon="add"
          kind="contrast"
          label={tr("New project")}
          onPress={() => show("NewProject")}
        />
        <Glass round={radius.pill}>
          <Button
            id="intro-search"
            icon="search"
            kind="quiet"
            label={tr("Search")}
            onPress={() => show("Search")}
          />
        </Glass>
      </View>
    </View>
  );
}

const useStyles = themed(() => ({
  intro: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 14,
    paddingVertical: 22,
    gap: 10,
  },
  head: { marginTop: 10, fontSize: 25, lineHeight: 31, textAlign: "center" },
  detail: { textAlign: "center", maxWidth: 300, fontSize: 17, lineHeight: 24 },
  buttons: {
    marginTop: 14,
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: 10,
  },
}));
