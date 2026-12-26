import {
  memo,
  useCallback,
  useLayoutEffect,
  useRef,
  type ComponentRef,
  type ReactNode,
} from "react";
import { Animated, StyleSheet, useWindowDimensions, View } from "react-native";
import type {
  Card,
  CardLine,
  CardPart,
  CardRow,
  Outcome,
  Target,
} from "../../../client/card.js";
import type { Work } from "../../../client/live.js";
import type { Head } from "../../../client/run.js";
import { tr } from "../../../client/text.js";
import {
  Elapsed,
  Emphasis,
  Markdown,
  Press,
  radius,
  Text,
  themed,
  touch,
} from "../ui";
import { usePlace } from "../place";
import { announcement } from "../ui/platform";
import { docked } from "../ui/sizes";
import { move } from "../ui/motion";
import { RunMark, tones } from "./RunMark";

type Open = (target: Target) => void;

function useCard() {
  const styles = useStyles();
  const { floating } = usePlace();
  const { width } = useWindowDimensions();
  return [styles.card, (floating || width < docked.left) && styles.paper];
}

/**
 * A running turn: its state, the latest update, the present step, and its
 * subagents or jobs. The first two lines stay whatever they say, so nothing
 * below them moves while the turn works. It reads no session, so that the
 * gallery and any place that shows a turn can draw it.
 */
export function RunCardView(props: {
  id: string;
  card: Card;
  /** What a press on the turn itself opens. */
  onOpen: Open;
  /** Opens the details of a job, or of the turn for what has no line. */
  onDetails: Open;
  /** Its public reply stands above it already. */
  previewAbove?: boolean;
  /** Buttons for what the user has to decide. */
  children?: ReactNode;
}) {
  const styles = useStyles();
  const surface = useCard();
  const { card, onOpen, onDetails } = props;
  const { head, lines, subagents, jobs, preview } = card;
  return (
    <View testID={"run-" + props.id} style={surface}>
      <View>
        {/* Behind its texts, which a screen reader finds one by one. */}
        <Press
          id={"open-" + props.id}
          tip={[head.label, ...lines.map((l) => l.text)]
            .filter(Boolean)
            .join("\n")}
          accessibilityRole="button"
          accessibilityLabel={head.label}
          onPress={() => onOpen(card.open)}
          style={styles.target}
        />
        <View pointerEvents="none">
          <HeadLine head={head} />
          {lines.map((line) => (
            <LineView key={line.key} line={line} />
          ))}
        </View>
      </View>
      {subagents && (
        <CardRows part={subagents} onMore={() => onDetails(card.open)} />
      )}
      {jobs && (
        <CardRows
          part={jobs}
          onOpen={onDetails}
          onMore={() => onDetails(card.open)}
        />
      )}
      {preview && !props.previewAbove && (
        <View style={styles.preview}>
          <Text kind="small">{preview.label}</Text>
          <Markdown text={preview.text} />
        </View>
      )}
      {props.children}
    </View>
  );
}

/**
 * What the console does with a message, or that a message is on its way, in
 * the shape of a card. The card of the turn that it begins stands in the same
 * place, so this one is built from its lines and has its height.
 */
export function WorkView({ id, work }: { id: string; work: Work }) {
  const styles = useStyles();
  const surface = useCard();
  const { head, waits, said, text, count } = work;
  return (
    <View testID={"work-" + id} style={surface}>
      {/* A screen reader says this once. Everything else changes all the time.
          Android repeats a region whose content does, so it is none of that. */}
      <Text
        accessibilityLiveRegion="polite"
        selectable={false}
        style={styles.said}
        {...announcement(said)}
      />
      <View aria-hidden pointerEvents="none">
        <HeadLine head={head} still={waits} />
        <View>
          {lines.map((line) => (
            <LineView key={line.key} line={line} />
          ))}
          <View testID="thinking" style={styles.thinking}>
            {count ? (
              <Text kind="small">{count + "\n" + blank}</Text>
            ) : (
              <Tail text={text} />
            )}
          </View>
        </View>
      </View>
    </View>
  );
}

/** The last two lines of a text that grows. What is above them rolls away. */
function Tail({ text }: { text: string }) {
  const styles = useStyles();
  const room = useRef<ComponentRef<typeof View>>(null);
  const words = useRef<ComponentRef<typeof View>>(null);
  const at = useRef(new Animated.Value(0)).current;
  const place = useRef(0);
  const follow = useCallback(() => {
    const height = room.current!.getBoundingClientRect().height;
    const to = Math.min(
      0,
      height - words.current!.getBoundingClientRect().height,
    );
    const lines = (place.current - to) / (height / 2);
    if (Math.abs(lines) < 0.1) return;
    place.current = to;
    // Another text, or a long one at once, has no way to go.
    if (lines > 0 && lines < 4) move(at, to, "settle");
    else at.setValue(to);
  }, [at]);
  useLayoutEffect(follow, [follow, text]);
  return (
    <View ref={room} style={styles.tail}>
      <Text kind="small">{blank + "\n" + blank}</Text>
      <Animated.View
        style={[styles.words, { transform: [{ translateY: at }] }]}
      >
        <View ref={words} onLayout={follow}>
          <Text kind="small">{text}</Text>
        </View>
      </Animated.View>
    </View>
  );
}

/** A turn that is over, in one line, and why it failed unless `told`. */
export function OutcomeView(props: {
  id?: string;
  outcome: Outcome;
  /** The text below says why. */
  told?: boolean;
  onOpen: Open;
}) {
  const styles = useStyles();
  const { outcome, onOpen } = props;
  const { head, jobs, reason } = outcome;
  return (
    <View testID={props.id}>
      <Press
        // The card had the same. If it ends under the focus, the line has it.
        id={"open-" + outcome.open.run}
        accessibilityRole="button"
        accessibilityLabel={[head.label, jobs].filter(Boolean).join(" · ")}
        onPress={() => onOpen(outcome.open)}
        style={styles.outcome}
      >
        <HeadLine head={head} jobs={jobs} over />
      </Press>
      {!!reason && !props.told && (
        <Text
          tone={tones[head.mark]}
          selectable
          lines={2}
          style={styles.reason}
        >
          {reason}
        </Text>
      )}
    </View>
  );
}

function HeadLine(props: {
  head: Head;
  jobs?: string;
  over?: boolean;
  /** It has not begun. */
  still?: boolean;
}) {
  const styles = useStyles();
  const { mark, agent, word, clock } = props.head;
  const quiet = props.over && mark !== "failed";
  return (
    // On a card the button behind it has the same name.
    <View aria-hidden={!props.over} style={styles.head}>
      <View
        style={[
          styles.mark,
          !props.over && styles.badge,
          !props.over && !props.still && mark === "running" && styles.live,
        ]}
      >
        <RunMark mark={mark} size={props.over ? 14 : 16} still={props.still} />
      </View>
      <Text
        kind={quiet ? "small" : "label"}
        lines={1}
        tone={quiet ? "muted" : undefined}
        style={[styles.shrink, !quiet && styles.strong]}
      >
        {agent}
      </Text>
      <Text
        kind="small"
        lines={1}
        tone={props.still ? "muted" : tones[mark]}
        style={styles.shrink}
      >
        {word}
      </Text>
      {!!props.jobs && (
        <Text kind="small" lines={1}>
          {props.jobs}
        </Text>
      )}
      {!props.over && <View style={styles.fill} />}
      {clock && <Elapsed since={clock.since} elapsed={clock.ms} />}
    </View>
  );
}

// A line without a text still has the height of one.
const blank = "\u00a0";
/** The two lines of a card that has nothing to say. */
const lines: CardLine[] = [
  { key: "update", text: "" },
  { key: "step", text: "" },
];

const LineView = memo(function LineView({ line }: { line: CardLine }) {
  const styles = useStyles();
  const { key, text, nodes, tone, at, since } = line;
  return (
    <View testID={key} style={styles.line}>
      <Text
        kind={key === "update" ? "body" : "small"}
        tone={tone ?? (key === "update" ? "body" : "mid")}
        lines={1}
        style={styles.text}
      >
        {nodes ? <Emphasis nodes={nodes} /> : text || blank}
      </Text>
      {!!at && <Elapsed ago since={at} />}
      {!!since && <Elapsed since={since} />}
    </View>
  );
});

/** Subagents, or jobs whose details open with `onOpen`. */
export function CardRows(props: {
  part: CardPart;
  onOpen?: Open;
  onMore?: () => void;
}) {
  const styles = useStyles();
  const { part, onOpen, onMore } = props;
  return (
    <View style={styles.rows}>
      {!!part.label && (
        <Text kind="small" lines={1} style={styles.caption}>
          {part.label}
        </Text>
      )}
      {part.rows.map((row) =>
        row.open && onOpen ? (
          <JobRow key={row.key} row={row} onOpen={onOpen} />
        ) : (
          <SubagentRow key={row.key} row={row} />
        ),
      )}
      {!!part.more && onMore && (
        <Press
          accessibilityRole="button"
          onPress={onMore}
          style={[styles.row, styles.more]}
        >
          <Text kind="small" tone="mid">
            {part.more}
          </Text>
        </Press>
      )}
    </View>
  );
}

const JobRow = memo(function JobRow(props: { row: CardRow; onOpen: Open }) {
  const styles = useStyles();
  const { row, onOpen } = props;
  const { mark, name, detail, clock, step } = row;
  return (
    <Press
      id={"job-" + row.key}
      tip={row.label}
      accessibilityRole="button"
      accessibilityLabel={row.label}
      onPress={() => onOpen(row.open!)}
      style={[styles.row, styles.job]}
    >
      <View style={styles.main}>
        <View style={styles.mark}>
          <RunMark mark={mark} size={12} />
        </View>
        <Text lines={1} style={styles.text}>
          {name}
        </Text>
        <Text
          kind="small"
          lines={1}
          tone={mark === "running" ? undefined : tones[mark]}
          style={styles.detail}
        >
          {detail}
        </Text>
        {clock && <Elapsed since={clock.since} elapsed={clock.ms} />}
      </View>
      {step && (
        <View style={styles.step}>
          <Text
            kind="small"
            lines={1}
            tone={step.tone === "amber" ? "amber" : undefined}
            style={styles.text}
          >
            {step.text || blank}
          </Text>
          {!!step.since && <Elapsed since={step.since} />}
        </View>
      )}
    </Press>
  );
});

const SubagentRow = memo(function SubagentRow({ row }: { row: CardRow }) {
  const styles = useStyles();
  return (
    <View
      accessible
      accessibilityLabel={row.label}
      style={[styles.row, styles.main]}
    >
      <View style={styles.mark}>
        <RunMark mark={row.mark} size={12} />
      </View>
      <Text kind="small" tone="mid" lines={1} style={styles.text}>
        {row.name}
      </Text>
      <Text kind="small" lines={1} style={styles.number}>
        {row.detail}
      </Text>
    </View>
  );
});

/** The width of a sign and the room beside it. */
export const gutter = 31;

const useStyles = themed((c) => ({
  // Use paper over the sky and a single tint on the desktop reading pane.
  card: {
    gap: 4,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: radius.card,
    backgroundColor: c.soft,
  },
  paper: { backgroundColor: c.paper },
  // All of the head answers a press, up to the edges of the card.
  target: {
    position: "absolute",
    top: -12,
    bottom: -3,
    left: -16,
    right: -16,
    borderRadius: radius.card,
  },
  head: { minHeight: 22, flexDirection: "row", alignItems: "center", gap: 7 },
  mark: { width: 14, alignItems: "center" },
  badge: {
    width: gutter - 7,
    height: gutter - 7,
    borderRadius: radius.pill,
    justifyContent: "center",
    backgroundColor: c.chip,
  },
  live: { backgroundColor: c.positive },
  strong: { fontWeight: "600" },
  shrink: { flexShrink: 1 },
  fill: { flex: 1 },
  // The sign stands alone at the edge, and all texts begin below each other.
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingLeft: gutter,
  },
  // It covers the card for a screen reader and draws nothing.
  said: { ...StyleSheet.absoluteFill, color: "transparent" },
  // On the lines of the card, which keep the height.
  thinking: { position: "absolute", bottom: 0, left: gutter, right: 0 },
  tail: { overflow: "hidden" },
  words: { position: "absolute", top: 0, left: 0, right: 0 },
  caption: { paddingLeft: gutter },
  text: { flex: 1, minWidth: 0 },
  rows: { gap: 1 },
  row: { marginHorizontal: -6, paddingHorizontal: 6 },
  main: { minHeight: 19, flexDirection: "row", alignItems: "center", gap: 7 },
  // The whole width answers a press.
  job: {
    minHeight: 28,
    justifyContent: "center",
    borderRadius: radius.control,
  },
  step: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingLeft: gutter,
  },
  detail: { flexShrink: 1, maxWidth: "58%" },
  number: { fontVariant: ["tabular-nums"] },
  more: {
    minHeight: 28,
    justifyContent: "center",
    paddingLeft: 6 + gutter,
    borderRadius: radius.control,
  },
  preview: { gap: 4, paddingTop: 4 },
  // The target reaches into the free room around the line.
  outcome: {
    minHeight: touch,
    alignSelf: "flex-start",
    maxWidth: "100%",
    justifyContent: "center",
    marginVertical: -10,
    marginHorizontal: -6,
    paddingHorizontal: 6,
    borderRadius: radius.control,
  },
  reason: { paddingLeft: gutter },
}));
