import { createContext, memo, useContext } from "react";
import { View } from "react-native";
import { release } from "../../../client/compose.js";
import type {
  Action,
  Message,
  Previous,
  Progress,
} from "../../../client/transcript.js";
import { usePlace } from "../place";
import { useActions } from "../session";
import {
  AgentMark,
  Appear,
  Button,
  Chevron,
  CompactButton,
  CopyButton,
  Icon,
  Markdown,
  Press,
  radius,
  Text,
  themed,
  touch,
  useDrawn,
} from "../ui";
import { folded, useNear } from "./ConversationDevice";
import { RunCard } from "./RunCard";

export type RowModel = Message | Previous | Progress;

/**
 * The key of a button that sends something about one attempt. With another
 * attempt it is another button, so a press that began before is lost.
 */
export const pinned = (key: string, about: object | undefined) =>
  key + JSON.stringify(about);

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
  return row.folded ? (beside(row) ? 56 : 74) : 80 + row.text.length * 0.7;
}

/** One row of transcript() as the browser draws it on a phone. */
export const ConversationRow = memo(function ConversationRow(props: {
  row: RowModel;
  divided: boolean;
}) {
  const { row } = props;
  if (row.kind === "previous") return <Text kind="small">{row.text}</Text>;
  if (row.kind === "progress") return <Work row={row} />;
  return <Written row={row} divided={props.divided} />;
});

function Written({ row, divided }: { row: Message; divided: boolean }) {
  const styles = useStyles();
  const { near, events } = useNear();
  return (
    <View
      testID={row.entry.id && "entry-" + row.entry.id}
      {...events}
      style={divided && styles.divided}
    >
      {/* The button that was pressed stays, and with it the focus. */}
      <Tools row={row} divided={divided} />
      {/* What a press unfolds or folds. A row that only comes into reach of
          the reader is there at once. */}
      <Appear still again={String(row.folded)}>
        {row.folded ? <Folded row={row} /> : <Open row={row} near={near} />}
      </Appear>
      {!!row.reason && (
        <Text
          kind="small"
          selectable
          style={row.folded ? styles.inset : row.mine && styles.right}
        >
          {row.reason}
        </Text>
      )}
      {row.actions.length > 0 && (
        <View style={[styles.actions, row.mine && styles.end]}>
          {row.actions.map((action) => (
            <Act key={pinned(action.key, action.request)} action={action} />
          ))}
        </View>
      )}
      {row.mine && !row.folded && (
        <View style={styles.below}>
          <Time row={row} near={near} />
        </View>
      )}
    </View>
  );
}

function Work({ row }: { row: Progress }) {
  const drawn = useDrawn();
  return (
    <Appear key={String(row.compact)} still={!drawn}>
      <Cards row={row} />
    </Appear>
  );
}

function Cards({ row }: { row: Progress }) {
  const styles = useStyles();
  const { open } = useActions();
  const drawn = useDrawn();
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
      <RunCard
        run={row.run}
        brief={row.compact}
        previewAbove={row.previewAbove}
      />
      {row.children.map((run) => (
        <Appear key={run.id} still={!drawn}>
          <RunCard run={run} />
        </Appear>
      ))}
    </View>
  );
}

function Act({ action }: { action: Action }) {
  const styles = useStyles();
  const { state, show, perform } = useActions();
  const { subject } = usePlace();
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
  return <CompactButton id={id} label={label} onPress={press} />;
}

/** Folds the turn and names the conversation it came from. */
function Tools({ row, divided }: { row: Message; divided: boolean }) {
  const styles = useStyles();
  const fold = useContext(Fold);
  const { turn, folded, source } = row;
  if (!turn) return null;
  return (
    <View
      style={[
        styles.tools,
        beside(row) && styles.beside,
        beside(row) && divided && styles.lower,
      ]}
    >
      <Press
        id={"fold-" + row.key}
        tip={turn.label}
        accessibilityRole="button"
        accessibilityLabel={turn.label}
        aria-expanded={!folded}
        onPress={() => fold(row)}
        style={styles.fold}
      >
        <Chevron open={!folded} tone="mid" />
      </Press>
      {source && <Source source={source} />}
    </View>
  );
}

/** Without a name the mark needs no line of its own. */
const beside = (row: Message) =>
  !!row.turn && !row.source && (row.mine || row.folded);

function Source({ source }: { source: NonNullable<Message["source"]> }) {
  const styles = useStyles();
  const { open } = useActions();
  return (
    <Press
      tip={source.label}
      accessibilityRole="link"
      accessibilityLabel={source.label}
      onPress={() => open(source.open.id, source.open.entry)}
      style={styles.source}
    >
      <Text kind="small" tone="mid" lines={1} style={styles.shrink}>
        {source.label}
      </Text>
      <Icon name="link" size={12} tone="mid" />
    </Press>
  );
}

function Folded({ row }: { row: Message }) {
  const styles = useStyles();
  const fold = useContext(Fold);
  return (
    <Press
      tip={row.time + "\n" + row.excerpt}
      {...folded(row.label + ". " + row.excerpt)}
      // Every row of the turn does the same, so their targets may overlap.
      hitSlop={12}
      onPress={() => fold(row)}
      style={[styles.folded, styles.inset, beside(row) && styles.level]}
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
      {/* The name of a message that was not delivered says that already. */}
      {!!row.receipt && row.receipt !== row.name && (
        <Text kind="small">{row.receipt}</Text>
      )}
    </Press>
  );
}

/** For a mouse. The label of the row has it for a screen reader. */
function Time({ row, near }: { row: Message; near?: boolean }) {
  const styles = useStyles();
  if (near === undefined) return null;
  // Always in the layout, so that nothing moves below the mouse.
  return (
    <Text
      kind="small"
      lines={1}
      aria-hidden
      style={[styles.time, !near && styles.away]}
    >
      {row.time}
    </Text>
  );
}

function Open({ row, near }: { row: Message; near?: boolean }) {
  const styles = useStyles();
  if (row.mine)
    return (
      <>
        <View style={[styles.mine, beside(row) && styles.narrow]}>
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
        <View style={styles.free} />
        <Time row={row} near={near} />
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
  // Below the source of the turn, beside the mark.
  inset: { paddingLeft: 34 },
  // The icons, not their touch targets, line up with the text.
  tools: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: -12,
    marginBottom: -4,
    marginLeft: -14,
  },
  // The middle of the button is that of the first line, folded or not.
  beside: { position: "absolute", zIndex: 1, top: 0, left: 0, marginTop: 0 },
  lower: { top: 18 },
  level: { paddingTop: 10 },
  narrow: { marginLeft: 30 },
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
  folded: { gap: 2, borderRadius: radius.control },
  excerpt: { flexDirection: "row", alignItems: "flex-start", gap: 9 },
  author: { maxWidth: "34%", fontSize: 14, lineHeight: 23, fontWeight: "600" },
  preview: { flex: 1, fontSize: 15, lineHeight: 23 },
  meta: { flexDirection: "row", alignItems: "center", gap: 7 },
  name: { flexShrink: 1, fontWeight: "600" },
  free: { flex: 1 },
  time: { flexShrink: 0 },
  away: { opacity: 0 },
  // In the room between two rows.
  below: { position: "absolute", top: "100%", right: 0 },
  copy: { marginRight: -14 },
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
}));
