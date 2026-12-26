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
  Pressable,
  Keyboard,
  StyleSheet,
  View,
  type TextInputInstance,
} from "react-native";
import {
  answered,
  bare,
  compose,
  shortcut,
  type Mode,
  type Press as Ending,
} from "../../../client/compose.js";
import type { Drafting } from "../../../client/draft.js";
import { tr } from "../../../client/text.js";
import { useHint } from "../keys";
import { usePlace } from "../place";
import { useActions, useSession } from "../session";
import {
  Appear,
  column,
  CompactButton,
  Field,
  Frost,
  IconButton,
  usePanels,
  useKeyboard,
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
  useFieldLineHeight,
} from "../ui";
import { move } from "../ui/motion";
import { unfocusing } from "../ui/platform";
import {
  carry,
  resume,
  useFrame,
  useKeys,
  useRoom,
} from "./ConversationDevice";
import { useWritingKeys } from "./ConversationKeys";
import { PhoneDock, useWriting } from "./PhoneDock";
import { pinned } from "./ConversationRow";
import type { Cursor } from "./ConversationVisits";

/**
 * Writes to the open conversation. A press empties the field at once, and the
 * list shows the message on its way. The draft belongs to the conversation, not
 * to this composer, because the floating and the full one can both be there for
 * a moment. `room` is the height of the conversation with the composer.
 */
export function Composer(props: {
  room: number;
  draft: Drafting;
  /** Where the user writes, kept for a composer that takes the place. */
  cursor: RefObject<Cursor>;
  onSent: () => void;
}) {
  const styles = useStyles();
  const bottom = useBottom();
  const line = useFieldLineHeight();
  const frame = useFrame();
  const { subject, floating } = usePlace();
  const { below } = useRoom(floating);
  const now = useSession((s) =>
    compose(answered(s.state, s.sent[subject]?.messages), subject, s.online),
  );
  const online = useSession((s) => s.online);
  // A second click on the button would otherwise stop the turn.
  const sending = useSession((s) =>
    s.sent[subject]?.messages.some(({ status }) => status === "sending"),
  );
  const { state, perform, agree, show, toast } = useActions();
  const { draft, cursor } = props;
  const { text, back } = useSyncExternalStore(
    draft.subscribe,
    draft.get,
    draft.get,
  );
  const [focused, setFocused] = useState(false);
  const field = useRef<TextInputInstance>(null);
  useLayoutEffect(() => carry(field.current, cursor.current), [cursor]);
  // A message that the user took back is there to be changed.
  const known = useRef(back);
  useEffect(() => {
    if (back !== known.current) field.current?.focus();
    known.current = back;
  }, [back]);
  useWritingKeys(field);
  const hints = { queue: useHint("queue"), interrupt: useHint("interrupt") };
  const hint = (button: string) => hints[now.keys[button]];

  async function send(mode?: Mode) {
    const sent = await draft.send(mode, {
      ask: ({ id }) => show("Decision", { id }),
      agree: (question, mode) =>
        agree(question, mode?.label ?? tr("Send"), true),
    });
    if (!sent) return;
    props.onSent();
    resume(field.current);
  }
  // From the press until the snapshot shows that the turn stops.
  const [ending, setEnding] = useState(false);
  async function end({ request, label, danger }: Ending) {
    setEnding(true);
    await perform(request, label, danger);
    setEnding(false);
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
        if (!text) {
          const now = key === "x" && online && !sending && !ending;
          const press = now ? bare(state(), subject) : undefined;
          if (press) void end(press);
          return !!press;
        }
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
  const { phone } = usePanels();
  const keyboard = useKeyboard();
  const [editing, setEditing] = useState(!!text);
  const compact = phone && !floating && !editing && !sending;
  const [wasUp, setWasUp] = useState(false);
  // The Android back action hides the keyboard and can leave an empty
  // field focused. Return to the navigation controls in that case too.
  useEffect(() => {
    if (keyboard && focused) setWasUp(true);
    if (!keyboard && wasUp) {
      setWasUp(false);
      if (phone && !text && !sending) close();
    }
  }, [keyboard, focused, phone, wasUp]);
  useWriting(phone && !floating && !compact);
  function close() {
    Keyboard.dismiss();
    field.current?.blur();
    focus(false);
    setEditing(false);
  }
  const extra =
    subject !== "main" || !!question || !!now.modes.length || !!now.note;
  return (
    <View
      style={[
        styles.place,
        phone && styles.narrow,
        { marginBottom: Math.max(below, bottom) },
      ]}
    >
      {compact && <PhoneDock tab="chat" />}
      {compact && now.stop && !text && (
        <Send
          shortcut={hint("stop")}
          busy={ending}
          ready={false}
          stop={now.stop.label}
          onPress={() => now.stop && void end(now.stop)}
        />
      )}
      <View
        testID="message-composer"
        style={[
          styles.composer,
          compact ? styles.launcher : styles.expanded,
          !compact && focused && frame,
        ]}
      >
        <Frost round={compact ? radius.pill : 32} />
        <View style={styles.input}>
          {!compact && !floating && (
            <IconButton
              id="composer-actions"
              icon={phone ? "down" : "add"}
              label={phone ? tr("Close composer") : tr("Quick actions")}
              kind="default"
              onPress={() => (phone ? close() : show("Actions"))}
            />
          )}
          <View style={styles.grow}>
            {compact && (
              <View pointerEvents="none" style={styles.pencil}>
                <Icon name="new" size={22} />
                <Text
                  kind="small"
                  tone="ink"
                  lines={1}
                  style={styles.write}
                  maxFontSizeMultiplier={1.5}
                >
                  {text ? tr("Draft") : tr("Write")}
                </Text>
              </View>
            )}
            <Field
              ref={field}
              bare
              multiline
              id="draft"
              launcher={compact}
              label={
                compact
                  ? text
                    ? tr("Continue draft")
                    : tr("Write a message")
                  : tr("Message")
              }
              placeholder={now.placeholder}
              minLines={1}
              // A third of the screen, also above a keyboard.
              maxLines={Math.max(
                2,
                Math.min(9, Math.floor(props.room / 3 / line)),
              )}
              // A parked draft remains private and belongs to its original
              // address. Focus expands this same native field in one gesture.
              value={compact ? "" : text}
              onChangeText={(value) => {
                setEditing(true);
                draft.change(value);
              }}
              onFocus={() => {
                setEditing(true);
                focus(true);
              }}
              onBlur={() => focus(false)}
              onSelectionChange={({ nativeEvent: { selection } }) => {
                cursor.current = { ...cursor.current, selection };
              }}
              {...keys}
            />
          </View>
          {!compact && (
            <Send
              busy={ending}
              ready={now.enabled && !!text.trim()}
              stop={text || sending ? undefined : now.stop?.label}
              shortcut={hint("stop")}
              onPress={() => {
                if (text || !now.stop) void send();
                else void end(now.stop);
              }}
            />
          )}
        </View>
        {!compact && extra && (
          <View style={styles.line}>
            <Pressable
              accessible={false}
              focusable={false}
              {...unfocusing}
              onPress={() => field.current?.focus()}
              style={styles.recipient}
              testID="compose-recipient"
            >
              <Text kind="small" lines={1}>
                {now.recipient}
              </Text>
            </Pressable>
            <Presence key={String(!!sending)} shown={!!question}>
              <CompactButton
                id="compose-answer"
                label={tr("Answer")}
                onPress={() =>
                  question && show("Decision", { id: question.id })
                }
              />
            </Presence>
            <Presence shown={!!now.modes.length}>
              <Modes modes={now.modes} hint={hint} onPress={send} />
            </Presence>
            {!!now.note && <Text kind="small">{now.note}</Text>}
          </View>
        )}
      </View>
    </View>
  );
}

/** The other ways to send, beside the button. One that joins later fades in. */
function Modes(props: {
  modes: Mode[];
  /** The key that does the same. */
  hint: (key: string) => string | undefined;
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
            shortcut={props.hint(mode.key)}
            keepsFocus
            onPress={() => void props.onPress(mode)}
          />
        </Appear>
      ))}
    </View>
  );
}

/**
 * Grows once there is something to send. Without a draft it can `stop` the
 * turn, and shows that this is under way. It stays the same button, so the
 * focus stays on it. A mouse or a finger leaves the focus in the field.
 */
function Send(props: {
  ready: boolean;
  busy: boolean;
  /** What it is called then. */
  stop?: string;
  /** The key that stops it. */
  shortcut?: string;
  onPress: () => void;
}) {
  const styles = useStyles();
  const feedback = useFeedback("solid");
  const { busy, stop, shortcut } = props;
  const ready = (props.ready || !!stop) && !busy;
  const label = stop ?? tr("Send");
  const at = useRef(new Animated.Value(ready ? 1 : 0)).current;
  useEffect(() => move(at, ready ? 1 : 0, "settle"), [at, ready]);
  const between = (from: number) =>
    at.interpolate({ inputRange: [0, 1], outputRange: [from, 1] });
  return (
    <Press
      id={stop ? "stop" : "send"}
      tip={stop && shortcut ? `${stop} (${shortcut})` : label}
      accessibilityRole="button"
      accessibilityLabel={label}
      aria-disabled={!ready}
      aria-busy={busy}
      {...unfocusing}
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
            <Presence shown={!busy && !stop} style={styles.sign}>
              <Icon name="up" size={23} tone="onPrimary" />
            </Presence>
            <Presence shown={!busy && !!stop} style={styles.sign}>
              <Icon name="stop" size={15} tone="bg" />
            </Presence>
            <Presence shown={busy} style={styles.sign}>
              <Spinner tone="onPrimary" />
            </Presence>
          </View>
        </Animated.View>
      )}
    </Press>
  );
}

const useStyles = themed((c) => ({
  place: {
    width: "92%",
    maxWidth: column.reading + 24,
    alignSelf: "center",
    marginTop: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  narrow: { width: "100%", paddingHorizontal: 18 },
  expanded: { flex: 1 },
  composer: {
    minWidth: 0,
    minHeight: 66,
    padding: 10,
    borderWidth: 1,
    borderColor: "transparent",
    borderRadius: 32,
  },
  // A zero flex basis would leave the field only the room left over
  // from the minimum height, even when a multiline draft needs more.
  input: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexGrow: 1,
    minHeight: touch,
  },
  launcher: {
    width: 66,
    minHeight: 66,
    flexShrink: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: 33,
  },
  grow: { flex: 1, minWidth: 0 },
  pencil: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
  },
  write: { fontSize: 12, lineHeight: 16, fontWeight: "500" },
  line: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    columnGap: 6,
    paddingHorizontal: 8,
    paddingTop: 4,
  },
  // As far from the border as the text of the field.
  recipient: {
    // Leave a full target even before Queue and Interrupt arrive. A send
    // acknowledgement must not move the conversation up by a line.
    minHeight: touch,
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 90,
    alignSelf: "stretch",
    justifyContent: "center",
    marginLeft: 4,
  },
  modes: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  target: {
    width: touch,
    height: touch,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: touch / 2,
  },
  send: { width: 42, height: 42, borderRadius: 21, backgroundColor: c.primary },
  sign: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
  },
}));
