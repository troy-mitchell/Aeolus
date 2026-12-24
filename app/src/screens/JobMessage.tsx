import { useEffect, useState } from "react";
import { View } from "react-native";
import { withText } from "../../../client/job.js";
import { tr } from "../../../client/text.js";
import { useActions, type Sheets } from "../session";
import { Button, Field, Icon, Sheet, Text, radius, themed } from "../ui";

/** The message to a delegated job, for the actions of a card that need one. */
export function JobMessage(
  props: Sheets["JobMessage"] & { close: () => void },
) {
  const { run, action, close } = props;
  const styles = useStyles();
  const { recipient, input } = action;
  const { drafts, submit } = useActions();
  const key = ["aeolus.job", run, action.key].join(".");
  // It outlives the sheet. A refusal names a newer state of the job, and
  // opening the sheet again addresses that one.
  const stored = () => drafts.get(key) ?? "";
  const [text, setText] = useState(stored);
  useEffect(() => drafts.watch(key, () => setText(stored())), [drafts, key]);
  const [busy, setBusy] = useState(false);
  const request = withText(action, text);
  async function send() {
    if (!request) return;
    setBusy(true);
    try {
      if (!(await submit(request.path, request.body))) return;
      drafts.remove(key);
      close();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet
      title={action.label}
      onClose={close}
      footer={
        <View style={styles.action}>
          <Button
            id="job-send"
            kind="primary"
            large
            wide
            icon="send"
            label={tr("Send")}
            disabled={!request}
            busy={busy}
            onPress={() => void send()}
          />
        </View>
      }
    >
      {recipient && (
        <View testID="job-recipient" style={styles.recipient}>
          <View style={styles.badge}>
            <Icon name="branch" tone="violet" />
          </View>
          <View style={styles.name}>
            {!!input?.title && <Text kind="heading">{input.title}</Text>}
            <Text kind="small">{recipient.detail}</Text>
          </View>
          <View
            style={[
              styles.state,
              recipient.queued ? styles.waiting : styles.active,
            ]}
          >
            <Text kind="small" tone={recipient.queued ? "amber" : "green"}>
              {recipient.queued ? tr("Queued") : tr("Running")}
            </Text>
          </View>
        </View>
      )}
      {!!recipient?.task && (
        <View style={styles.task}>
          <Text kind="label">{tr("Selected task")}</Text>
          <Text tone="body" selectable>
            {recipient.task}
          </Text>
        </View>
      )}
      <Field
        id="job-text"
        label={tr("Instructions")}
        hint={action.input?.hint}
        multiline
        minLines={4}
        autoFocus
        editable={!busy}
        maxLength={action.input?.limit}
        value={text}
        onChangeText={(next) => {
          setText(next);
          if (next) drafts.set(key, next);
          else drafts.remove(key);
        }}
      />
    </Sheet>
  );
}

const useStyles = themed((c) => ({
  action: { flex: 1 },
  recipient: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 10,
  },
  badge: {
    width: 38,
    height: 38,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.violetTint,
    borderRadius: 12,
  },
  name: { flexBasis: 112, flexGrow: 1, gap: 2 },
  state: {
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
  },
  waiting: { backgroundColor: c.caution },
  active: { backgroundColor: c.positive },
  task: {
    padding: 16,
    gap: 6,
    backgroundColor: c.soft,
    borderRadius: radius.control,
  },
}));
