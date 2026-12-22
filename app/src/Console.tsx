import { useRef, useState } from "react";
import { FlatList, StyleSheet, Text, TextInput, View } from "react-native";
import type { State } from "../../client/snapshot.js";
import { Button } from "./Button";
import type { Translate } from "./language";
import { colors, shared } from "./theme";

// Resolves to false when the daemon has not confirmed the message.
export type Send = (text: string) => Promise<boolean>;

export function Console(props: {
  tr: Translate;
  state: State;
  online: boolean;
  send: Send;
}) {
  const { tr } = props;
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const latest = useRef("");
  latest.current = draft;
  const entries = props.state.entries.filter((e) => e.subject === "main");
  const text = draft.trim();
  async function send() {
    const sent = draft;
    setSending(true);
    setFailed(false);
    const confirmed = await props.send(text);
    setSending(false);
    setFailed(!confirmed);
    if (confirmed && latest.current === sent) setDraft("");
  }
  return (
    <View style={shared.screen}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>
          {tr("Console")}
        </Text>
        <Text testID="status" style={shared.muted}>
          {props.online ? tr("Connected") : tr("Offline")}
        </Text>
      </View>
      <FlatList
        testID="entries"
        style={styles.list}
        inverted
        data={entries.reverse()}
        keyExtractor={(entry, i) => entry.id ?? String(entries.length - i)}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => (
          <View style={styles.entry}>
            <Text style={shared.muted}>{tr(item.role)}</Text>
            <Text selectable style={shared.text}>
              {item.text}
            </Text>
          </View>
        )}
      />
      {failed && (
        <Text accessibilityRole="alert" style={[shared.error, styles.notice]}>
          {tr("Response not confirmed")}
        </Text>
      )}
      <View style={styles.composer}>
        <TextInput
          testID="draft"
          accessibilityLabel={tr("Message")}
          style={[shared.input, styles.draft]}
          placeholder={tr("What would you like to work on?")}
          placeholderTextColor={colors.muted}
          multiline
          value={draft}
          onChangeText={setDraft}
        />
        <Button
          id="send"
          label={sending ? tr("Sending") : tr("Send")}
          disabled={!text || sending || !props.online}
          onPress={() => void send()}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  title: { fontSize: 20, fontWeight: "700", color: colors.text },
  list: { flex: 1 },
  entry: { paddingHorizontal: 16, paddingVertical: 8, gap: 2 },
  notice: { paddingHorizontal: 16, paddingBottom: 4 },
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    padding: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  draft: { flex: 1, maxHeight: 140 },
});
