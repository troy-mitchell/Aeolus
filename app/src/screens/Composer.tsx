import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import {
  Animated,
  StyleSheet,
  View,
  type TextInputInstance,
} from "react-native";
import { compose, shortcut, type Mode } from "../../../client/compose.js";
import type { drafting } from "../../../client/draft.js";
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
import {
  carry,
  resume,
  useFrame,
  useKeys,
  useRoom,
} from "./ConversationDevice";
import { pinned } from "./ConversationRow";
import type { Cursor } from "./ConversationVisits";

/** Height of a line of the field. */
const LINE = 23;

/**
 * Writes to the open conversation. The draft stays until the daemon has
 * confirmed it. It belongs to the conversation, not to this composer, because
 * the floating and the full one can both be there for a moment. `room` is the
 * height of the conversation with the composer.
 */
export function Composer(props: {
  room: number;
  draft: ReturnType<typeof drafting>;
  /** Where the user writes, kept for a composer that takes the place. */
  cursor: RefObject<Cursor>;
  onSent: () => void;
}) {
  const styles = useStyles();
  const bottom = useBottom();
  const { below } = useRoom();
  const frame = useFrame();
  const { subject } = usePlace();
  const now = useSession((s) => compose(s.state, subject, s.online));
  const { state, perform, show, toast } = useActions();
  const { draft, cursor } = props;
  const { text, sending } = useSyncExternalStore(
    draft.subscribe,
    draft.get,
    draft.get,
  );
  const [focused, setFocused] = useState(false);
  const field = useRef<TextInputInstance>(null);
  useLayoutEffect(() => carry(field.current, cursor.current), [cursor]);

  async function send(mode?: Mode) {
    const sent = await draft.send(mode, {
      say: toast,
      ask: ({ id }) => show("Decision", { id }),
      submit: (request, mode) =>
        perform(request, mode?.label, !!request.confirm),
    });
    if (!sent) return;
    props.onSent();
    resume(field.current);
  }
  function focus(focused: boolean) {
    cursor.current = { ...cursor.current, focused };
    setFocused(focused);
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
        onChangeText={draft.change}
        onFocus={() => focus(true)}
        onBlur={() => focus(false)}
        onSelectionChange={({ nativeEvent: { selection } }) => {
          cursor.current = { ...cursor.current, selection };
        }}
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
