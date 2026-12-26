import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { details, ended } from "../../../client/archive.js";
import { deletable } from "../../../client/deletion.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import { Button, Icon, radius, Sheet, Text, themed } from "../ui";
import { ConversationTarget } from "./Origin";

/** What is known of an archived conversation, and the ways back and out. */
export function ArchivedConversation(props: {
  subject: string;
  close: () => void;
}) {
  const { subject, close } = props;
  const styles = useStyles();
  const { restore, show, state, toast } = useActions();
  const [busy, setBusy] = useState(false);
  const online = useSession((s) => s.online);
  // Below the question that deletes it, which says itself what happened.
  const front = useSession(
    (s) => s.sheets.at(-1)?.name === "ArchivedConversation",
  );
  const view = useSession(({ state }) => details(state, subject));
  const removable = useSession((s) => deletable(s.state, subject));
  const own = useRef(false);
  useEffect(() => {
    if (view) return;
    if (front && !own.current) toast(ended(state(), subject));
    // Its own restore opens the conversation, which closes every sheet.
    if (!own.current) close();
  }, [!view]);
  if (!view) return null;

  async function back() {
    own.current = true;
    setBusy(true);
    const done = await restore(subject, true);
    own.current = false;
    setBusy(false);
    if (done) close();
  }
  return (
    <Sheet
      title={tr("Archived conversation")}
      onClose={close}
      footer={
        <>
          {removable && (
            <Button
              id="delete"
              kind="danger"
              label={tr("Delete conversation")}
              disabled={busy}
              onPress={() => show("DeleteConversation", { subject })}
            />
          )}
          <Button
            id="restore"
            kind="primary"
            label={tr("Restore and open")}
            busy={busy}
            disabled={!online}
            onPress={() => void back()}
          />
        </>
      }
    >
      <ConversationTarget
        mark={view.mark}
        title={view.title}
        directory={view.directory}
      />
      <View testID="archive-facts" style={styles.facts}>
        {view.facts.map(({ key, text }) => (
          <View key={key} style={styles.fact}>
            <Icon
              name={
                key === "activity"
                  ? "clock"
                  : key === "reason"
                    ? "archive"
                    : "inbox"
              }
              tone="mid"
              size={17}
            />
            <Text tone="body" style={styles.detail}>
              {text}
            </Text>
          </View>
        ))}
      </View>
      <Text kind="small">{view.note}</Text>
    </Sheet>
  );
}

const useStyles = themed((c) => ({
  facts: {
    gap: 12,
    backgroundColor: c.paper,
    borderRadius: radius.card,
    padding: 16,
  },
  fact: { flexDirection: "row", alignItems: "center", gap: 10 },
  detail: { flex: 1 },
}));
