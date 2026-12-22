import { ScrollView, View } from "react-native";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import { bar, Icon, IconButton, Row, Text, themed, useDark } from "../ui";

/** The left panel. Placeholder of the projects task. */
export function Navigator() {
  const styles = useStyles();
  const dark = useDark();
  const actions = useActions();
  const page = useSession((s) => s.page);
  const subject = useSession((s) =>
    s.page === "chat" ? s.subject : undefined,
  );
  const usage = useSession((s) => !!s.state.quotaEnabled);
  const subjects = useSession((s) =>
    s.state.subjects.map(({ id, title }) => ({ id, title })),
  );
  return (
    <View style={styles.panel}>
      <View style={styles.brand}>
        <Icon name="wind" size={23} />
        <Text kind="title" style={styles.name}>
          Aeolus
        </Text>
        <IconButton
          label={tr("New project")}
          icon="new"
          onPress={() => actions.show("NewProject")}
        />
      </View>
      <Row
        id="console"
        icon="chat"
        title={tr("Console")}
        selected={subject === "main"}
        onPress={() => actions.open("main")}
      />
      <Row
        icon="inbox"
        title={tr("Inbox")}
        selected={page === "inbox"}
        onPress={() => actions.go("inbox")}
      />
      <ScrollView style={styles.list} contentContainerStyle={styles.rows}>
        {subjects.map((x) => (
          <Row
            key={x.id}
            title={x.title}
            selected={x.id === subject}
            onPress={() => actions.open(x.id)}
          />
        ))}
      </ScrollView>
      <View style={styles.foot}>
        {usage && (
          <Row
            icon="usage"
            title={tr("Usage")}
            selected={page === "usage"}
            onPress={() => actions.go("usage")}
          />
        )}
        <View style={styles.line}>
          <View style={styles.grow}>
            <Row
              id="settings-link"
              icon="settings"
              title={tr("Settings")}
              selected={page === "settings"}
              onPress={() => actions.go("settings")}
            />
          </View>
          <IconButton
            label={dark ? tr("Light") : tr("Dark")}
            icon={dark ? "sun" : "moon"}
            onPress={() => actions.setTheme(dark ? "light" : "dark")}
          />
        </View>
      </View>
    </View>
  );
}

const useStyles = themed((c) => ({
  panel: { flex: 1, paddingHorizontal: 12 },
  brand: {
    minHeight: bar,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingLeft: 10,
  },
  name: { flex: 1 },
  list: { flex: 1, marginTop: 10 },
  rows: { paddingBottom: 16 },
  foot: { paddingTop: 6, borderTopWidth: 1, borderTopColor: c.line },
  line: { flexDirection: "row", alignItems: "center" },
  grow: { flex: 1 },
}));
