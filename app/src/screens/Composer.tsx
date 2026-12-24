import { useEffect, useRef, useState } from "react";
import {
  Animated,
  StyleSheet,
  View,
  type TextInputInstance,
} from "react-native";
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
  Appear,
  column,
  CompactButton,
  Field,
  Icon,
  Presence,
  Press,
  radius,
  Spinner,
  Text,
  themed,
  touch,
  useBottom,
  useDrawn,
  useFeedback,
} from "../ui";
import { move } from "../ui/motion";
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

  // Another tab can have stored a text that this field does not show.
  const shown = useRef(text);
  function display(text: string) {
    shown.current = text;
    setText(text);
  }
  useEffect(
    () => drafts.watch(key, () => display(stored()?.text ?? "")),
    [drafts, key],
  );
  function change(text: string) {
    const draft = edit(state(), subject, shown.current ? stored() : null, text);
    if (draft) drafts.set(key, JSON.stringify(draft));
    else drafts.remove(key);
    display(text);
  }
  async function send(mode?: Mode) {
    if (busy.current) return;
    const draft = stored();
    if (draft?.text !== shown.current) return;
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
        <Text kind="small" lines={1} style={styles.recipient}>
          {now.recipient}
        </Text>
        <Presence shown={!!question}>
          <CompactButton
            id="compose-answer"
            label={tr("Answer")}
            onPress={() => question && show("Decision", { id: question.id })}
          />
        </Presence>
        <Presence shown={!!now.modes.length}>
          <Modes modes={now.modes} disabled={!!sending} onPress={send} />
        </Presence>
        {!!now.note && <Text kind="small">{now.note}</Text>}
        <Send
          busy={!!sending}
          ready={now.enabled && !!text.trim()}
          onPress={() => void send()}
        />
      </View>
    </View>
  );
}

/** The other ways to send, beside the button. One that joins later fades in. */
function Modes(props: {
  modes: Mode[];
  disabled: boolean;
  onPress: (mode: Mode) => Promise<void>;
}) {
  const styles = useStyles();
  const drawn = useDrawn();
  return (
    <View style={styles.modes}>
      {props.modes.map((mode) => (
        <Appear key={pinned(mode.key, mode.pins)} still={!drawn}>
          <CompactButton
            id={"mode-" + mode.key}
            label={mode.label}
            disabled={props.disabled}
            onPress={() => void props.onPress(mode)}
          />
        </Appear>
      ))}
    </View>
  );
}

/** Grows once there is something to send, and shows that it is on its way. */
function Send(props: { ready: boolean; busy: boolean; onPress: () => void }) {
  const styles = useStyles();
  const feedback = useFeedback("solid");
  const { busy } = props;
  const ready = props.ready && !busy;
  const at = useRef(new Animated.Value(ready ? 1 : 0)).current;
  useEffect(() => move(at, ready ? 1 : 0, "settle"), [at, ready]);
  const between = (from: number) =>
    at.interpolate({ inputRange: [0, 1], outputRange: [from, 1] });
  return (
    <Press
      id="send"
      tip={tr("Send")}
      accessibilityRole="button"
      accessibilityLabel={tr("Send")}
      aria-disabled={!ready}
      aria-busy={busy}
      disabled={!ready}
      onPress={props.onPress}
      style={styles.target}
    >
      {(state) => (
        <Animated.View
          style={{
            opacity: between(0.45),
            transform: [{ scale: between(0.86) }],
          }}
        >
          <View style={[styles.send, feedback(state)]}>
            <Presence shown={!busy} style={styles.sign}>
              <Icon name="send" size={19} tone="bg" />
            </Presence>
            <Presence shown={busy} style={styles.sign}>
              <Spinner tone="bg" />
            </Presence>
          </View>
        </Animated.View>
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
  // As far from the border as the text of the field.
  recipient: { flexGrow: 1, flexShrink: 1, flexBasis: 90, marginLeft: 4 },
  modes: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  target: {
    width: touch,
    height: touch,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: touch / 2,
  },
  send: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: c.ink,
  },
  sign: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
  },
}));
