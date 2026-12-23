import { createContext, memo, useContext } from "react";
import { Pressable, View } from "react-native";
import { release } from "../../../client/compose.js";
import type {
  Action,
  Message,
  Previous,
  Progress,
} from "../../../client/transcript.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import {
  AgentMark,
  Button,
  CopyButton,
  Icon,
  Markdown,
  radius,
  Text,
  themed,
  touch,
} from "../ui";
import { RunCard } from "./RunCard";

export type RowModel = Message | Previous | Progress;

/** Folds or unfolds the turn of a row. Set by the conversation. */
export const Fold = createContext<(row: Message) => void>(() => {});

const starts = (row: RowModel | undefined) =>
  row?.kind === "message" && !!row.turn;

/** The room below a row, and whether a line separates it from the next one. */
export function spacing(row: RowModel, next: RowModel | undefined) {
  const divided = starts(next);
  const message = row.kind === "message";
  const after = divided
    ? 20
    : !message
      ? 24
      : row.folded
        ? next?.kind === "message" && next.folded
          ? 5
          : 18
        : row.mine
          ? 16
          : next && next.kind !== "message"
            ? 8
            : 25;
  return { after, divided };
}

/** About how high a row is before anyone has seen it, on a phone. */
export function guess(row: RowModel) {
  if (row.kind === "previous") return 42;
  if (row.kind === "progress")
    return row.compact ? 70 : 170 * (1 + row.children.length);
  return row.folded ? 74 : 80 + row.text.length * 0.7;
}

/** One row of transcript() as the browser draws it on a phone. */
export const ConversationRow = memo(function ConversationRow(props: {
  row: RowModel;
  divided: boolean;
}) {
  const { row } = props;
  const styles = useStyles();
  if (row.kind === "previous") return <Text kind="small">{row.text}</Text>;
  if (row.kind === "progress") return <Work row={row} />;
  return (
    <View
      testID={row.entry.id && "entry-" + row.entry.id}
      style={props.divided && styles.divided}
    >
      {/* The button that was pressed stays, and with it the focus. */}
      <Tools row={row} />
      {row.folded ? <Folded row={row} /> : <Open row={row} />}
      {!!row.reason && (
        <Text kind="small" selectable style={row.mine && styles.right}>
          {row.reason}
        </Text>
      )}
      {row.actions.length > 0 && (
        <View style={[styles.actions, row.mine && styles.end]}>
          {row.actions.map((action) => (
            <Act key={action.key} action={action} />
          ))}
        </View>
      )}
    </View>
  );
});

function Work({ row }: { row: Progress }) {
  const styles = useStyles();
  const { open } = useActions();
  const { source } = row;
  return (
    <View style={styles.work}>
      {source && (
        <Button
          kind="quiet"
          label={source.label}
          onPress={() => open(source.open.id, source.open.entry)}
        />
      )}
      <RunCard run={row.run} brief={row.compact} />
      {row.children.map((run) => (
        <RunCard key={run.id} run={run} />
      ))}
    </View>
  );
}

function Act({ action }: { action: Action }) {
  const styles = useStyles();
  const { state, show, perform } = useActions();
  const subject = useSession((s) => s.subject);
  const { question, input, request, label } = action;
  function press() {
    if (question) return show("Decision", { id: question.id });
    // Another message may be the next one since this row was drawn.
    const now = input ? release(state(), subject, input, request) : request;
    if (now) void perform(now, label, !!now.confirm);
  }
  const id = "action-" + action.key;
  if (question)
    return (
      <View style={styles.answer}>
        <Button id={id} kind="primary" label={label} onPress={press} />
      </View>
    );
  return (
    <Pressable
      testID={id}
      accessibilityRole="button"
      onPress={press}
      style={({ pressed }) => [styles.quiet, pressed && styles.pressed]}
    >
      <Text kind="small">{label}</Text>
    </Pressable>
  );
}

/** Folds the turn and names the conversation it came from. */
function Tools({ row }: { row: Message }) {
  const styles = useStyles();
  const fold = useContext(Fold);
  const { turn, folded, source, mine } = row;
  if (!turn) return null;
  return (
    <View style={[styles.tools, mine && !folded && styles.end]}>
      <Pressable
        testID={"fold-" + row.key}
        accessibilityRole="button"
        accessibilityLabel={turn.label}
        aria-expanded={!folded}
        onPress={() => fold(row)}
        style={({ pressed }) => [styles.fold, pressed && styles.pressed]}
      >
        <Icon name={folded ? "right" : "down"} size={16} tone="mid" />
      </Pressable>
      {source && <Source source={source} />}
    </View>
  );
}

function Source({ source }: { source: NonNullable<Message["source"]> }) {
  const styles = useStyles();
  const { open } = useActions();
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={source.label}
      onPress={() => open(source.open.id, source.open.entry)}
      style={({ pressed }) => [styles.source, pressed && styles.pressed]}
    >
      <Text kind="small" tone="mid" lines={1} style={styles.shrink}>
        {source.label}
      </Text>
      <Icon name="link" size={12} tone="mid" />
    </Pressable>
  );
}

function Folded({ row }: { row: Message }) {
  const styles = useStyles();
  const fold = useContext(Fold);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={row.label + ". " + row.excerpt}
      accessibilityHint={tr("Expand turn")}
      // Every row of the turn does the same, so their targets may overlap.
      hitSlop={12}
      onPress={() => fold(row)}
      style={({ pressed }) => [styles.folded, pressed && styles.pressed]}
    >
      <View style={styles.excerpt}>
        <Text
          kind="label"
          tone={row.mine ? "accent" : "ink"}
          lines={1}
          style={styles.author}
        >
          {row.name}
        </Text>
        <Text lines={2} style={styles.preview}>
          {row.excerpt}
        </Text>
        {!!row.unread && (
          <Text kind="small" tone="accent">
            {row.unread}
          </Text>
        )}
      </View>
      {!!row.receipt && <Text kind="small">{row.receipt}</Text>}
    </Pressable>
  );
}

function Open({ row }: { row: Message }) {
  const styles = useStyles();
  if (row.mine)
    return (
      <>
        <View style={styles.mine}>
          {/* Beside the bubble, where nothing else is. */}
          <CopyButton text={row.text} />
          <View style={styles.bubble}>
            <Text
              kind="reading"
              selectable
              accessibilityLabel={row.label + ". " + row.text}
            >
              {row.text}
            </Text>
          </View>
        </View>
        {!!row.receipt && (
          <Text kind="small" style={[styles.right, styles.receipt]}>
            {row.receipt}
          </Text>
        )}
      </>
    );
  return (
    <>
      <View style={styles.meta}>
        <AgentMark agent={row.actor} size={16} />
        <Text
          kind="label"
          lines={1}
          accessibilityRole="header"
          accessibilityLabel={row.label}
          style={styles.name}
        >
          {row.name}
        </Text>
        {!row.turn && row.source && <Source source={row.source} />}
        {!!row.receipt && <Text kind="small">{row.receipt}</Text>}
        <View style={styles.copy}>
          <CopyButton text={row.text} />
        </View>
      </View>
      <Markdown text={row.text} />
    </>
  );
}

const useStyles = themed((c) => ({
  divided: { paddingTop: 18, borderTopWidth: 1, borderTopColor: c.edge },
  work: { gap: 8 },
  shrink: { flexShrink: 1 },
  end: { justifyContent: "flex-end" },
  right: { textAlign: "right" },
  pressed: { backgroundColor: c.active },
  // The icons, not their touch targets, line up with the text.
  tools: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: -12,
    marginBottom: -4,
    marginLeft: -14,
  },
  fold: {
    width: touch,
    height: touch,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: touch / 2,
  },
  source: {
    minHeight: touch,
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 4,
    borderRadius: radius.control,
  },
  folded: { gap: 2, paddingLeft: 27, borderRadius: radius.control },
  excerpt: { flexDirection: "row", alignItems: "flex-start", gap: 9 },
  author: { maxWidth: "34%", fontSize: 14, lineHeight: 23, fontWeight: "600" },
  preview: { flex: 1, fontSize: 15, lineHeight: 23 },
  meta: { flexDirection: "row", alignItems: "center", gap: 7 },
  name: { flexShrink: 1, fontWeight: "600" },
  copy: { marginLeft: "auto", marginRight: -14 },
  mine: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "flex-end",
    marginLeft: -14,
  },
  bubble: {
    flexShrink: 1,
    maxWidth: "90%",
    paddingHorizontal: 13,
    paddingVertical: 9,
    borderRadius: radius.bubble,
    backgroundColor: c.bubble,
  },
  receipt: { marginTop: 3 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  answer: { marginTop: 9 },
  quiet: {
    minHeight: touch,
    justifyContent: "center",
    paddingHorizontal: 8,
    borderRadius: radius.control,
  },
}));
