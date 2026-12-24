import { useEffect, useReducer, useState, type ReactNode } from "react";
import { View } from "react-native";
import { archivable } from "../../../client/archive.js";
import { refusal } from "../../../client/commands.js";
import { delegationSwitch } from "../../../client/delegation.js";
import { deletable } from "../../../client/deletion.js";
import { configurable, facts } from "../../../client/navigation.js";
import { tr } from "../../../client/text.js";
import { newRequestId } from "../platform";
import { useActions, useSession } from "../session";
import { AgentMark, Button, Fact, Sheet, Switch, Text, themed } from "../ui";
import { useFirst } from "./ConversationDevice";
import { Appearance } from "./Appearance";

/** What a conversation runs with, whether it may delegate, and its end. */
export function ConversationSettings(props: {
  subject: string;
  close: () => void;
}) {
  const { subject, close } = props;
  const styles = useStyles();
  const { api, archive, show, state } = useActions();
  const [change] = useState(() => delegationSwitch(subject));
  const [, repaint] = useReducer((n: number) => n + 1, 0);
  const online = useSession((s) => s.online);
  const view = useSession(({ state, online }) => {
    if (!configurable(state, subject)) return;
    // Settles only what this snapshot already contains. It may run again.
    change.observe(state);
    return {
      ...facts(state, subject),
      delegation: change.describe(state, online),
      archivable: archivable(state, subject),
      deletable: deletable(state, subject),
    };
  });
  useEffect(() => {
    if (!view) close();
  }, [!view]);
  if (!view) return null;
  const { on, enabled, label, effect, note } = view.delegation;

  async function toggle() {
    const request = change.begin(state(), online, newRequestId);
    if (!request) return;
    repaint();
    await api(change.path, request).then(
      (receipt) => change.accept(state(), receipt),
      (error) => change.fail(state(), refusal(error)),
    );
    repaint();
  }
  return (
    <Sheet title={tr("Conversation settings")} onClose={close}>
      <View style={styles.facts}>
        <Text kind="label" style={styles.name}>
          {view.title}
        </Text>
        {view.rows.map((row) => (
          <Fact key={row.key} label={row.label}>
            {row.key === "architect" ? (
              <>
                <AgentMark agent={row.actor} size={16} />
                <Text kind="small">{row.text}</Text>
              </>
            ) : (
              row.text
            )}
          </Fact>
        ))}
      </View>
      <First>
        <Switch
          id="delegation"
          label={tr("Delegation")}
          detail={tr(label)}
          value={on}
          disabled={!enabled}
          onChange={() => void toggle()}
        />
      </First>
      <Text kind="small">{tr(effect)}</Text>
      {!!note && (
        <Text kind="small" tone="red" accessibilityRole="alert">
          {tr(note)}
        </Text>
      )}
      <Appearance key={subject} subject={subject} />
      {(view.archivable || view.deletable) && (
        <View style={styles.end}>
          {view.archivable && (
            <Button
              id="archive"
              icon="archive"
              label={tr("Archive conversation")}
              onPress={() => {
                close();
                void archive(subject);
              }}
            />
          )}
          {view.deletable && (
            <Button
              id="delete"
              kind="danger"
              icon="trash"
              label={tr("Delete conversation")}
              onPress={() => show("DeleteConversation", { subject })}
            />
          )}
        </View>
      )}
    </Sheet>
  );
}

// The sheet draws its content by itself, so only a part of it can tell when
// it is there.
const First = ({ children }: { children: ReactNode }) => (
  <View {...useFirst()}>{children}</View>
);

const useStyles = themed((c) => ({
  facts: {
    gap: 4,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: c.line,
  },
  name: { fontWeight: "600" },
  end: {
    gap: 8,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: c.line,
  },
}));
