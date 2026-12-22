import { memo } from "react";
import { FlatList, View } from "react-native";
import { agentName } from "../../../client/model.js";
import type { Entry } from "../../../client/snapshot.js";
import { tr } from "../../../client/text.js";
import { useSession } from "../session";
import {
  AgentMark,
  column,
  CopyButton,
  Empty,
  Markdown,
  radius,
  side,
  Text,
  themed,
} from "../ui";
import { Composer } from "./Composer";

/** The console or a project. Placeholder of the conversation task. */
export function Conversation() {
  const styles = useStyles();
  const entries = useSession((s) =>
    s.state.entries.filter((e) => e.subject === s.subject).reverse(),
  );
  return (
    <>
      <FlatList
        testID="entries"
        style={styles.list}
        contentContainerStyle={styles.thread}
        inverted={entries.length > 0}
        data={entries}
        keyExtractor={(entry, i) => entry.id ?? String(entries.length - i)}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={8}
        renderItem={({ item }) => <Message entry={item} />}
        ListEmptyComponent={
          <Empty icon="wind" title={tr("What would you like to work on?")} />
        }
      />
      <Composer />
    </>
  );
}

const Message = memo(function Message(props: { entry: Entry }) {
  const styles = useStyles();
  const { role, text, architect } = props.entry;
  if (role === "You" && !architect)
    return (
      <View style={styles.mine}>
        <View style={styles.bubble}>
          <Text kind="reading" selectable>
            {text}
          </Text>
        </View>
      </View>
    );
  const agent = architect?.replace(/^architect-/i, "").toLowerCase();
  return (
    <View style={styles.message}>
      <View style={styles.meta}>
        <AgentMark agent={agent} size={16} />
        <Text kind="label" style={styles.name}>
          {agent ? agentName(agent) : tr(role)}
        </Text>
        <View style={styles.copy}>
          <CopyButton text={text} />
        </View>
      </View>
      <Markdown text={text} />
    </View>
  );
});

const useStyles = themed((c) => ({
  list: { flex: 1 },
  thread: {
    flexGrow: 1,
    width: "100%",
    maxWidth: column.reading + 2 * side,
    alignSelf: "center",
    paddingHorizontal: side,
    paddingVertical: 12,
  },
  message: { paddingBottom: 20 },
  meta: { flexDirection: "row", alignItems: "center", gap: 7 },
  name: { flex: 1, fontWeight: "600" },
  // The icon, not its touch target, ends with the text.
  copy: { marginRight: -14 },
  mine: { alignItems: "flex-end", paddingBottom: 16 },
  bubble: {
    maxWidth: "90%",
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.bubble,
    backgroundColor: c.bubble,
  },
}));
