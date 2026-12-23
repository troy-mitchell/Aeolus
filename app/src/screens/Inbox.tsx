import { memo, useState } from "react";
import { Pressable, View } from "react-native";
import { inbox, type InboxRow } from "../../../client/decision.js";
import { useActions, useSession } from "../session";
import { Button, Card, Page, radius, Text, themed, touch } from "../ui";

/** What waits for the user, what is new and what runs. */
export function Inbox() {
  const sections = useSession((s) => inbox(s.state));
  return (
    <Page id="inbox">
      {sections.map(({ key, label, empty, rows }) => (
        <Card key={key} id={"inbox-" + key}>
          <Text kind="heading">{label}</Text>
          {!!empty && <Text kind="small">{empty}</Text>}
          {rows.map((row, i) => (
            <Item key={row.key} row={row} first={!i} />
          ))}
        </Card>
      ))}
    </Page>
  );
}

const Item = memo(function Item(props: { row: InboxRow; first: boolean }) {
  const styles = useStyles();
  const { open, show, submit } = useActions();
  const [busy, setBusy] = useState<string>();
  const { key, title, text, time, reminder, decide, actions } = props.row;
  const { subject, entry } = props.row.open;
  const read = () => open(subject, entry, true);
  async function send(key: string, path: string, body: object) {
    setBusy(key);
    await submit(path, body);
    setBusy(undefined);
  }
  return (
    <View style={!props.first && styles.next}>
      <Pressable
        testID={"item-" + key}
        accessibilityRole="button"
        onPress={decide ? () => show("Decision", { id: decide.id }) : read}
        style={({ pressed }) => [styles.summary, pressed && styles.pressed]}
      >
        <Text kind="label">{title}</Text>
        <Text kind="small" lines={2}>
          {text}
        </Text>
        {!!time && <Text kind="small">{time}</Text>}
        {!!reminder && (
          <Text kind="small" tone="amber">
            {reminder}
          </Text>
        )}
      </Pressable>
      {actions.length > 0 && (
        <View style={styles.actions}>
          {actions.map(({ key: action, label, request }) => (
            <Button
              key={action}
              id={action + "-" + key}
              label={label}
              busy={busy === action}
              disabled={!!busy}
              onPress={() =>
                request ? void send(action, request.path, request.body) : read()
              }
            />
          ))}
        </View>
      )}
    </View>
  );
});

const useStyles = themed((c) => ({
  next: { paddingTop: 8, borderTopWidth: 1, borderTopColor: c.line },
  summary: {
    minHeight: touch,
    gap: 3,
    marginHorizontal: -8,
    padding: 8,
    borderRadius: radius.control,
  },
  pressed: { backgroundColor: c.active },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 6,
    paddingBottom: 4,
  },
}));
