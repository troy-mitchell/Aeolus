import { useState } from "react";
import { View } from "react-native";
import {
  delivered,
  draftKey,
  edit,
  prepare,
  type Draft,
} from "../../../client/compose.js";
import { title } from "../../../client/model.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import {
  column,
  Field,
  IconButton,
  radius,
  Text,
  themed,
  useBottom,
} from "../ui";

/** Below the conversation. Placeholder of the conversation task. */
export function Composer() {
  const styles = useStyles();
  const bottom = useBottom();
  const subject = useSession((s) => s.subject);
  const online = useSession((s) => s.online);
  const name = useSession((s) => title(s.state, s.subject));
  const { state, perform, drafts, toast } = useActions();
  const key = draftKey(subject);
  const stored = (): Draft | null => JSON.parse(drafts.get(key) ?? "null");
  const [text, setText] = useState(() => stored()?.text ?? "");
  const [sending, setSending] = useState(false);
  function change(text: string) {
    const draft = edit(state(), subject, stored(), text);
    if (draft) drafts.set(key, JSON.stringify(draft));
    else drafts.remove(key);
    setText(text);
  }
  async function send() {
    const draft = stored();
    const { request, note } = prepare(state(), subject, draft);
    if (note) toast(note);
    if (!request || !draft) return;
    setSending(true);
    const receipt = await perform(request);
    setSending(false);
    // Text typed in the meantime stays.
    if (receipt && delivered(stored(), draft)) change("");
  }
  return (
    <View style={[styles.composer, { marginBottom: Math.max(10, bottom) }]}>
      <Field
        bare
        multiline
        id="draft"
        label={tr("Message")}
        placeholder={
          subject === "main"
            ? tr("What would you like to work on?")
            : tr("Message") + " " + name + "…"
        }
        minLines={1}
        value={text}
        onChangeText={change}
      />
      <View style={styles.line}>
        <Text kind="small" lines={1} style={styles.recipient}>
          {name}
        </Text>
        <IconButton
          id="send"
          kind="primary"
          icon="send"
          label={tr("Send")}
          busy={sending}
          disabled={!text.trim() || !online}
          onPress={() => void send()}
        />
      </View>
    </View>
  );
}

const useStyles = themed((c) => ({
  composer: {
    width: "95%",
    maxWidth: column.reading + 24,
    alignSelf: "center",
    marginTop: 6,
    paddingHorizontal: 10,
    paddingTop: 9,
    paddingBottom: 3,
    borderWidth: 1,
    borderColor: c.edge,
    borderRadius: radius.bubble,
    backgroundColor: c.sheet,
  },
  line: { flexDirection: "row", alignItems: "center", gap: 6 },
  recipient: { flex: 1, paddingLeft: 4 },
}));
