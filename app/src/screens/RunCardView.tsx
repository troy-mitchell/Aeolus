import { memo, type ReactNode } from "react";
import { View } from "react-native";
import type {
  Card,
  CardLine,
  CardPart,
  CardRow,
  Outcome,
  Target,
} from "../../../client/card.js";
import type { Head } from "../../../client/run.js";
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
import { RunMark, tones } from "./RunMark";

type Open = (target: Target) => void;

/**
 * A running turn: its state, the latest update, the present step, and its
 * subagents or jobs. The first two lines stay whatever they say, so nothing
 * below them moves while the turn works. It reads no session, so that the
 * gallery and any place that shows a turn can draw it.
 */
export function RunCardView(props: {
  id: string;
  card: Card;
  /** Opens the details of the turn or of a job. */
  onOpen: Open;
  /** Its public reply stands above it already. */
  previewAbove?: boolean;
  /** Buttons for what the user has to decide. */
  children?: ReactNode;
}) {
  const styles = useStyles();
  const { card, onOpen } = props;
  const { head, lines, subagents, jobs, preview } = card;
  return (
    <View testID={"run-" + props.id} style={styles.card}>
      <View>
        {/* Behind its texts, which a screen reader finds one by one. */}
        <Press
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
        <CardRows part={subagents} onMore={() => onOpen(card.open)} />
      )}
      {jobs && (
        <CardRows
          part={jobs}
          onOpen={onOpen}
          onMore={() => onOpen(card.open)}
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

function HeadLine(props: { head: Head; jobs?: string; over?: boolean }) {
  const styles = useStyles();
  const { mark, agent, word, clock } = props.head;
  const quiet = props.over && mark !== "failed";
  return (
    // On a card the button behind it has the same name.
    <View aria-hidden={!props.over} style={styles.head}>
      <View style={styles.mark}>
        <RunMark mark={mark} size={14} />
      </View>
      <Text
        kind={quiet ? "small" : "label"}
        lines={1}
        tone={quiet ? "muted" : undefined}
        style={[styles.shrink, !quiet && styles.strong]}
      >
        {agent}
      </Text>
      <Text kind="small" lines={1} tone={tones[mark]} style={styles.shrink}>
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
export const gutter = 21;

const useStyles = themed((c) => ({
  // Tinted and without a border, so that it reads as a part of the text.
  card: {
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.card,
    backgroundColor: c.raised,
  },
  // All of the head answers a press, up to the edges of the card.
  target: {
    position: "absolute",
    top: -8,
    bottom: -3,
    left: -12,
    right: -12,
    borderRadius: radius.card,
  },
  head: { minHeight: 22, flexDirection: "row", alignItems: "center", gap: 7 },
  mark: { width: gutter - 7, alignItems: "center" },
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
