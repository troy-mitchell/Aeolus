import { useRef, useState } from "react";
import { View, type TextInputInstance } from "react-native";
import {
  compose,
  delivered,
  draftKey,
  edit,
  prepare,
  shortcut,
  type Draft,
  type Mode,
} from "../../../client/compose.js";
import { tr } from "../../../client/text.js";
import { usePlace } from "../place";
import { useActions, useSession } from "../session";
import {
  column,
  Field,
  IconButton,
  Press,
  radius,
  Text,
  themed,
  touch,
  useBottom,
  useFeedback,
} from "../ui";
import { resume, useFrame, useKeys, useRoom } from "./ConversationDevice";
import { pinned } from "./ConversationRow";

/** Height of a line of the field. */
const LINE = 23;

/**
 * Writes to the open conversation. The draft stays until the daemon has
 * confirmed it. `room` is the height of the conversation with the composer.
 */
export function Composer(props: { room: number; onSent: () => void }) {
  const styles = useStyles();
  const bottom = useBottom();
  const { below } = useRoom();
  const frame = useFrame();
  const { subject } = usePlace();
  const now = useSession((s) => compose(s.state, subject, s.online));
  const { state, perform, show, drafts, toast } = useActions();
  const key = draftKey(subject);
  const stored = (): Draft | null => JSON.parse(drafts.get(key) ?? "null");
  const [text, setText] = useState(() => stored()?.text ?? "");
  const [focused, setFocused] = useState(false);
  const field = useRef<TextInputInstance>(null);
  const [sending, setSending] = useState<string>();
  const busy = useRef(false);

  function change(text: string) {
    const draft = edit(state(), subject, stored(), text);
    if (draft) drafts.set(key, JSON.stringify(draft));
    else drafts.remove(key);
    setText(text);
  }
  async function send(mode?: Mode) {
    if (busy.current) return;
    const draft = stored();
    const { request, question, note } = prepare(state(), subject, draft, mode);
    if (note) toast(note);
    if (question) show("Decision", { id: question.id });
    if (!request || !draft) return;
    busy.current = true;
    setSending(mode?.key ?? "send");
    const receipt = await perform(request, mode?.label, !!request.confirm);
    busy.current = false;
    setSending(undefined);
    // Text typed in the meantime stays.
    if (!receipt || !delivered(stored(), draft)) return;
    change("");
    props.onSent();
    resume(field.current);
  }
  const keys = useKeys(
    {
      send: () => void send(),
      enabled: now.enabled,
      shortcut(key) {
        if (!text.trim()) return false;
        const { mode, note } = shortcut(state(), subject, key);
        if (mode) void send(mode);
        if (note) toast(note);
        return !!(mode || note);
      },
    },
    focused,
  );

  const { question } = now;
  return (
    <View
      style={[
        styles.composer,
        { marginBottom: Math.max(below, bottom) },
        focused && frame,
      ]}
    >
      <Field
        ref={field}
        bare
        multiline
        id="draft"
        label={tr("Message")}
        placeholder={now.placeholder}
        minLines={1}
        // A third of the screen, also above a keyboard.
        maxLines={Math.max(2, Math.min(9, Math.floor(props.room / 3 / LINE)))}
        value={text}
        onChangeText={change}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        {...keys}
      />
      <View style={styles.line}>
        <View style={styles.first}>
          <IconButton
            id="compose-new"
            icon="add"
            label={tr("New project")}
            onPress={() => show("NewProject")}
          />
        </View>
        <Text kind="small" lines={1} style={styles.recipient}>
          {now.recipient}
        </Text>
        {question && (
          <Choice
            id="compose-answer"
            label={tr("Answer")}
            onPress={() => show("Decision", { id: question.id })}
          />
        )}
        {now.modes.map((mode) => (
          <Choice
            key={pinned(mode.key, mode.pins)}
            id={"mode-" + mode.key}
            label={mode.label}
            disabled={!!sending}
            onPress={() => void send(mode)}
          />
        ))}
        {!!now.note && <Text kind="small">{now.note}</Text>}
        <IconButton
          id="send"
          kind="primary"
          icon="send"
          label={tr("Send")}
          busy={!!sending}
          disabled={!now.enabled || !text.trim()}
          onPress={() => void send()}
        />
      </View>
    </View>
  );
}

/** A small button with the full touch target. Only the inner part shows a press. */
function Choice(props: {
  id: string;
  label: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  const feedback = useFeedback("tint");
  return (
    <Press
      id={props.id}
      accessibilityRole="button"
      aria-disabled={props.disabled}
      disabled={props.disabled}
      onPress={props.onPress}
      style={styles.target}
    >
      {(press) => (
        <View
          style={[
            styles.choice,
            feedback(press),
            props.disabled && styles.disabled,
          ]}
        >
          <Text kind="small" tone="ink">
            {props.label}
          </Text>
        </View>
      )}
    </Press>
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
  line: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    columnGap: 6,
  },
  // The icon, not its touch target, ends with the text.
  first: { marginLeft: -9 },
  recipient: { flexGrow: 1, flexShrink: 1, flexBasis: 90 },
  target: {
    minWidth: touch,
    minHeight: touch,
    alignItems: "center",
    justifyContent: "center",
  },
  choice: {
    minHeight: 34,
    justifyContent: "center",
    paddingHorizontal: 9,
    borderRadius: radius.control,
    backgroundColor: c.raised,
  },
  disabled: { opacity: 0.45 },
}));
