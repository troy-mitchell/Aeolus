import { createContext, memo, useContext } from "react";
import { View } from "react-native";
import { stamp } from "../../../client/text.js";
import { release } from "../../../client/compose.js";
import type {
  Action,
  Folded as FoldedTurn,
  Item,
  Message,
  Progress,
} from "../../../client/transcript.js";
import { useHint } from "../keys";
import { usePlace } from "../place";
import { useActions } from "../session";
import {
  AgentMark,
  Appear,
  Button,
  Chevron,
  CompactButton,
  CopyButton,
  Elapsed,
  Icon,
  Markdown,
  Press,
  SubjectMark,
  radius,
  Text,
  themed,
  touch,
  useDrawn,
  useTip,
} from "../ui";
import { folded, useNear } from "./ConversationDevice";
import { RunCard, RunOutcome } from "./RunCard";
import { gutter } from "./RunCardView";
import { RunMark, tones } from "./RunMark";
import { WorkCard } from "./WorkCard";

export type RowModel = Item;

/**
 * The key of a button that sends something about one attempt. With another
 * attempt it is another button, so a press that began before is lost.
 */
export const pinned = (key: string, about: object | string | undefined) =>
  key + JSON.stringify(about);

/** Folds or unfolds the turn of a row. Set by the conversation. */
export const Fold = createContext<(row: Message | FoldedTurn) => void>(
  () => {},
);

/** Whether a turn begins with the row, which stays when it is folded. */
export const starts = (row: RowModel | undefined) =>
  row?.kind === "message" && !!row.turn;

/** The height that the line above a turn adds to its first row. */
export const divider = 19;
/** The room below a row, and whether a line separates it from the next one. */
export function spacing(row: RowModel, next: RowModel | undefined) {
  // The line above what is new stands in place of the one between two turns.
  if (row.kind === "news") return { after: 12, divided: false };
  if (next?.kind === "news") return { after: 14, divided: false };
  const divided = starts(next);
  const message = row.kind === "message";
  const after = divided
    ? row.kind === "folded" || (message && row.folded)
      ? 12
      : 20
    : !message
      ? 24
      : row.folded
        ? 0
        : row.mine
          ? next?.kind === "progress" || next?.kind === "work"
            ? 12
            : 16
          : next && next.kind !== "message"
            ? 8
            : 25;
  return { after, divided };
}

/** About how high a row is before anyone has seen it, on a phone. */
export function guess(row: RowModel) {
  if (row.kind === "previous") return 42;
  if (row.kind === "news") return 30;
  if (row.kind === "progress") return row.outcome ? 46 : 150;
  if (row.kind === "work") return 101;
  if (row.kind === "folded") return touch;
  return row.folded ? touch : 80 + row.text.length * 0.7;
}

/** One row of transcript() as the browser draws it on a phone. */
export const ConversationRow = memo(function ConversationRow(props: {
  row: RowModel;
  paired: boolean;
  divided: boolean;
  paper: boolean;
}) {
  const { row } = props;
  if (row.kind === "previous") return <Text kind="small">{row.text}</Text>;
  if (row.kind === "news") return <News text={row.text} />;
  if (row.kind === "progress") return <Work row={row} />;
  if (row.kind === "work") return <WorkCard row={row} />;
  // A reply has the key of the line that stood for its turn.
  return (
    <Appear still again={row.kind}>
      {row.kind === "folded" ? (
        <Result row={row} paper={props.paper} paired={props.paired} />
      ) : (
        <Written
          row={row}
          paired={props.paired}
          paper={props.paper}
          divided={props.divided}
        />
      )}
    </Appear>
  );
});

/** Above the first message that is new since the last visit. */
function News({ text }: { text: string }) {
  const styles = useStyles();
  return (
    <View testID="news" style={styles.news}>
      <View style={styles.rule} />
      <Text kind="small" tone="accent" style={styles.strong}>
        {text}
      </Text>
      <View style={styles.rule} />
    </View>
  );
}

function Written({
  row,
  paired,
  divided,
  paper,
}: {
  row: Message;
  paired: boolean;
  divided: boolean;
  paper: boolean;
}) {
  const styles = useStyles();
  const { near, events } = useNear();
  return (
    <View
      testID={row.entry.id && "entry-" + row.entry.id}
      {...events}
      style={[
        divided && styles.divided,
        row.folded && styles.noRule,
        row.folded && level(row, divided),
        paper && !row.mine && !row.folded && styles.reply,
      ]}
    >
      {row.folded && (
        <View
          pointerEvents="none"
          style={[
            styles.surface,
            paper && styles.paper,
            paired && styles.first,
            divided && { top: row.source ? 6 : divider - 1 },
          ]}
        />
      )}
      {/* The button that was pressed stays, and with it the focus. */}
      <Tools row={row} divided={divided} near={near} />
      {/* What a press unfolds or folds. A row that only comes into reach of
          the reader is there at once. */}
      <Appear still again={String(row.folded)}>
        {row.folded ? (
          <Folded row={row} />
        ) : (
          <Open row={row} near={near} paper={paper} />
        )}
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
            <Act
              key={pinned(action.key, action.request ?? action.pending)}
              action={action}
            />
          ))}
        </View>
      )}
    </View>
  );
}

function Work({ row }: { row: Progress }) {
  const drawn = useDrawn();
  return (
    <Appear key={String(!!row.outcome)} still={!drawn}>
      <Cards row={row} />
    </Appear>
  );
}

function Cards({ row }: { row: Progress }) {
  const styles = useStyles();
  return (
    <View style={styles.work}>
      {row.source && <Source source={row.source} />}
      <RunCard run={row.run} previewAbove={row.previewAbove} />
    </View>
  );
}

function Act({ action }: { action: Action }) {
  const styles = useStyles();
  const { state, show, perform, draft } = useActions();
  const { subject } = usePlace();
  const { key, question, input, request, label, pending } = action;
  function press() {
    if (pending && key === "again") return draft(subject).again(pending);
    if (pending) return draft(subject).edit(pending);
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
function Tools({
  row,
  divided,
  near,
}: {
  row: Message;
  divided: boolean;
  near?: boolean;
}) {
  const styles = useStyles();
  const fold = useContext(Fold);
  const hint = useHint("fold");
  const { turn, folded, source } = row;
  const author = row.mine && !folded;
  if (!turn && !author) return null;
  return (
    <View
      style={[
        styles.tools,
        !!turn && styles.turnTools,
        beside(row) && !author && styles.beside,
        author && styles.byline,
        author && beside(row) && styles.levelByline,
        beside(row) && !author && place(row, divided),
      ]}
    >
      {turn && (
        <Press
          id={"fold-" + row.key}
          tip={turn.label + (hint ? ` (${hint})` : "")}
          accessibilityRole="button"
          accessibilityLabel={turn.label}
          aria-expanded={!folded}
          onPress={() => fold(row)}
          style={styles.fold}
        >
          {folded && source?.mark ? (
            <SubjectMark mark={source.mark} size={30} />
          ) : (
            <Chevron open={!folded} tone="mid" />
          )}
        </Press>
      )}
      {source && !folded && <Source source={source} />}
      {author && (
        <>
          <View style={styles.free} />
          <View style={[styles.copyMine, near === false && styles.away]}>
            <CopyButton text={row.text} />
          </View>
          <Text kind="small" tone="mid" lines={1}>
            {row.name}
          </Text>
          <Time row={row} />
        </>
      )}
    </View>
  );
}

/** Folded, or without a name, the mark needs no line of its own. */
const beside = (row: Message) =>
  !!row.turn && (row.folded || (!row.source && !row.unplaced && row.mine));

// The mark that folds a turn stays where it is. With a source it stood on a
// line of its own above the text, so the folded line moves up to it.
const level = (row: Message, divided: boolean) =>
  row.source && (divided ? { paddingTop: 6 } : { marginTop: -12 });
const place = (row: Message, divided: boolean) => ({
  top: divided ? (row.source ? 6 : 18) : 0,
});

function Source(props: {
  source: NonNullable<Message["source"]>;
  /** Beside the excerpt of a folded request. */
  short?: boolean;
}) {
  const { source } = props;
  const styles = useStyles();
  const { peek } = useActions();
  return (
    <Press
      tip={source.label}
      accessibilityRole="link"
      accessibilityLabel={source.label}
      onPress={() => peek(source.open.id, source.open.entry)}
      style={[styles.source, props.short && styles.short]}
    >
      <View style={styles.chip}>
        <Text kind="small" tone="mid" lines={1} style={styles.shrink}>
          {props.short ? (source.title ?? source.label) : source.label}
        </Text>
        <Icon name="link" size={11} tone="mid" />
      </View>
    </Press>
  );
}

/** The request of a folded turn, beside the mark that unfolds it. */
function Folded({ row }: { row: Message }) {
  const styles = useStyles();
  const fold = useContext(Fold);
  return (
    <View style={styles.request}>
      <Press
        tip={row.time + "\n" + row.excerpt}
        {...folded(row.label + ". " + row.excerpt)}
        onPress={() => fold(row)}
        style={[styles.folded, styles.level]}
      >
        {!row.mine && (
          <Text kind="label" lines={1} style={styles.author}>
            {row.name}
          </Text>
        )}
        <Text kind="label" lines={1} style={[styles.excerpt, styles.title]}>
          {row.excerpt}
        </Text>
        {!!row.unread && (
          <Text kind="small" tone="accent">
            {row.unread}
          </Text>
        )}
        {/* The name of a message that was not delivered says that already. */}
        {!!row.receipt && row.receipt !== row.name && (
          <Text kind="small" lines={1} style={styles.shrink}>
            {row.receipt}
          </Text>
        )}
      </Press>
      {row.source && <Source short source={row.source} />}
    </View>
  );
}

/**
 * What came of a folded turn, or where it is. A press opens its project at
 * that reply. Without a project it unfolds the turn, as its request does.
 */
function Result({
  row,
  paper,
  paired,
}: {
  row: FoldedTurn;
  paper: boolean;
  paired: boolean;
}) {
  const styles = useStyles();
  const fold = useContext(Fold);
  const { peek } = useActions();
  const { mark, name, word, text, tone, jobs, clock, unread, open } = row;
  const press = open
    ? {
        id: "open-" + (row.run ?? row.key),
        // The text of a button cannot be selected.
        accessibilityRole: "link" as const,
        accessibilityLabel: row.label,
        onPress: () => peek(open.id, open.entry),
      }
    : { ...folded(row.label), onPress: () => fold(row) };
  return (
    <View
      testID={row.run ? "run-" + row.run : "entry-" + row.key}
      style={[styles.tile, paper && styles.paper, paired && styles.last]}
    >
      <Press
        tip={[row.time, row.label].filter(Boolean).join("\n")}
        {...press}
        style={[styles.folded, styles.result]}
      >
        {mark && (
          <View style={styles.mark}>
            <RunMark mark={mark} />
          </View>
        )}
        <Text kind="small" tone="mid" lines={1} style={styles.author}>
          {name}
        </Text>
        {!!word && (
          <Text kind="small" lines={1} tone={mark && tones[mark]}>
            {word}
          </Text>
        )}
        <Text
          kind="small"
          lines={1}
          tone={tone ?? "mid"}
          style={styles.excerpt}
        >
          {text}
        </Text>
        {!!unread && (
          <Text kind="small" tone="accent">
            {unread}
          </Text>
        )}
        {!!jobs && <Text kind="small">{jobs}</Text>}
        {clock && <Elapsed since={clock.since} elapsed={clock.ms} />}
      </Press>
      {row.actions.length > 0 && (
        <View style={[styles.actions, styles.inset]}>
          {row.actions.map((action) => (
            <Act
              key={pinned(action.key, action.request ?? action.question)}
              action={action}
            />
          ))}
        </View>
      )}
    </View>
  );
}

/** The full date is also part of the spoken label. */
function Time({ row }: { row: Message }) {
  if (row.plain)
    return (
      <Text kind="small" lines={1}>
        {row.receipt}
      </Text>
    );
  // Older snapshots may omit the time. Only attach a tip to a mounted label.
  return row.time ? (
    <Clock text={stamp(row.entry.at)} label={row.time} />
  ) : null;
}

function Clock({ text, label }: { text: string; label: string }) {
  const styles = useStyles();
  return (
    <Text
      {...useTip(label)}
      kind="small"
      numberOfLines={1}
      aria-hidden
      style={styles.time}
    >
      {text}
    </Text>
  );
}

function Open({
  row,
  near,
  paper,
}: {
  row: Message;
  near?: boolean;
  paper: boolean;
}) {
  const styles = useStyles();
  if (row.mine)
    return (
      <>
        <View style={styles.mine}>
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
        {!!row.receipt && !row.plain && (
          <Text
            kind="small"
            // What becomes of a message on its way is said nowhere else.
            accessibilityLiveRegion={row.still ? "polite" : undefined}
            style={[styles.right, styles.receipt]}
          >
            {row.receipt}
          </Text>
        )}
      </>
    );
  // The daemon says why the turn ended. Its state stands instead of a name.
  if (row.outcome)
    return (
      <>
        <RunOutcome outcome={row.outcome} told />
        {!!row.text && (
          <Text tone="mid" selectable style={styles.told}>
            {row.text}
          </Text>
        )}
      </>
    );
  return (
    <>
      <View style={styles.meta}>
        <AgentMark agent={row.actor} size={20} />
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
        <View style={styles.free} />
        <Time row={row} />
        <View style={[styles.copy, near === false && styles.away]}>
          <CopyButton text={row.text} />
        </View>
      </View>
      <View style={!paper && styles.indent}>
        {!!row.receipt && <Text kind="small">{row.receipt}</Text>}
        <Markdown text={row.text} />
      </View>
    </>
  );
}

const useStyles = themed((c) => ({
  divided: {
    paddingTop: divider - 1,
    borderTopWidth: 1,
    borderTopColor: c.line,
  },
  noRule: { borderTopColor: "transparent" },
  tile: { backgroundColor: c.soft, borderRadius: radius.card },
  surface: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: c.soft,
    borderRadius: radius.card,
  },
  paper: { backgroundColor: c.paper },
  first: { borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
  last: { borderTopLeftRadius: 0, borderTopRightRadius: 0 },
  work: { gap: 8 },
  news: {
    minHeight: 18,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingTop: 10,
  },
  rule: { flex: 1, minWidth: 12, height: 1, backgroundColor: c.accent + "66" },
  strong: { flexShrink: 1, fontWeight: "600", textAlign: "center" },
  reply: {
    paddingHorizontal: 18,
    paddingTop: 8,
    paddingBottom: 18,
    backgroundColor: c.paper,
    borderRadius: radius.card,
  },
  indent: { paddingLeft: 28 },
  byline: { gap: 6, marginBottom: 0 },
  levelByline: { marginTop: 0 },
  copyMine: { marginRight: -8 },
  chip: {
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flexShrink: 1,
    backgroundColor: c.chip,
    borderRadius: radius.control,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  shrink: { flexShrink: 1, minWidth: 0 },
  end: { justifyContent: "flex-end" },
  right: { textAlign: "right" },
  // Below the source of the turn, beside the mark.
  inset: { paddingLeft: touch + 4 },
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
  turnTools: { marginLeft: 2 },
  request: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingRight: 8,
  },
  result: { paddingLeft: 17, paddingRight: 15, gap: 7 },
  title: { fontWeight: "600" },
  level: { flex: 1 },
  narrow: { marginLeft: 30 },
  fold: {
    width: touch,
    height: touch,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: touch / 2,
  },
  source: {
    minWidth: 0,
    minHeight: touch,
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 4,
    borderRadius: radius.control,
  },
  short: { minWidth: touch, maxWidth: "38%", justifyContent: "center" },
  folded: {
    minHeight: touch,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: touch + 4,
    borderRadius: radius.control,
  },
  mark: { width: 14, alignItems: "center" },
  author: { flexShrink: 0, maxWidth: "34%", fontWeight: "600" },
  excerpt: { flex: 1, minWidth: 0 },
  told: { paddingLeft: gutter, paddingTop: 2 },
  meta: { flexDirection: "row", alignItems: "center", gap: 7 },
  name: { flexShrink: 0, maxWidth: "43%", fontWeight: "600" },
  free: { flex: 1 },
  time: { flexShrink: 0, fontVariant: ["tabular-nums"] },
  away: { opacity: 0 },
  copy: { marginRight: -14 },
  mine: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "flex-end",
  },
  bubble: {
    flexShrink: 1,
    maxWidth: "90%",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: radius.bubble,
    borderBottomRightRadius: 6,
    backgroundColor: c.bubble,
  },
  receipt: { marginTop: 3 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  answer: { marginTop: 9 },
}));
