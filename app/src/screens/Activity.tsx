import { memo } from "react";
import { ScrollView, View } from "react-native";
import { cards } from "../../../client/navigation.js";
import type { Run } from "../../../client/snapshot.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import {
  AgentMark,
  Badge,
  bar,
  Dot,
  Elapsed,
  Empty,
  Emphasis,
  Icon,
  IconButton,
  LiveRows,
  PanelButton,
  Press,
  radius,
  Spinner,
  Text,
  themed,
  touch,
  useTip,
} from "../ui";
import { useTurn } from "./RunCard";
import { useRepaint } from "./RunCardLines";
import { RunMark } from "./RunMark";

/** The right panel: what runs in the open conversation, or everywhere. */
export function Activity() {
  const styles = useStyles();
  const { show, drawer } = useActions();
  const work = useSession((s) => cards(s.state, s.page, s.subject).map(lean));
  const place = useSession((s) => s.page + s.subject);
  const open = useTurn(useSession((s) => s.subject));
  // What waits is listed too, but the number is about work.
  const working = work.filter((c) => !c.waiting).length;
  const expiry = work.flatMap((c) => c.until ?? []);
  useRepaint(expiry.length ? Math.min(...expiry) : undefined);
  return (
    <View style={styles.panel}>
      <View style={styles.head}>
        <Icon name="pulse" tone="mid" />
        <Text kind="heading">{tr("Activity")}</Text>
        <Badge count={working} />
        <View style={styles.fill} />
        <IconButton
          id="activity-history"
          label={tr("Activity history")}
          icon="history"
          onPress={() => show("History")}
        />
        <PanelButton
          close
          side="right"
          id="hide-activity"
          label={tr("Hide activity")}
          icon="panel"
          onDrawer={() => drawer(undefined)}
        />
      </View>
      <ScrollView testID="work" contentContainerStyle={styles.list}>
        {/* Only news moves, not the work of another conversation. */}
        <LiveRows
          key={place}
          rows={work}
          empty={<Empty icon="pulse" title={tr("No active work")} />}
        >
          {(card, i) => (
            <WorkCard
              card={card}
              first={!i}
              heads={i === working}
              onOpen={open}
            />
          )}
        </LiveRows>
      </ScrollView>
    </View>
  );
}

// A press opens the conversation of a turn, or the details of an attempt that
// a row shows. The rest of a run changes
// with every token and is in the row's text.
type Card = ReturnType<typeof cards>[number];
type Part = NonNullable<Card["workers"]>;
const target = ({ id, attempt }: Run) => ({ run: id, attempt });
const steps = (part: Part | undefined) =>
  part && {
    label: part.label,
    rows: part.rows.map(({ run, ...row }) => ({ ...row, open: target(run) })),
  };
const lean = ({ run, children, workers, ...card }: Card) => ({
  ...card,
  open: target(run),
  children: steps(children),
  workers: steps(workers),
});
type Work = ReturnType<typeof lean>;
type Step = NonNullable<Work["workers"]>["rows"][number];

const WorkCard = memo(function WorkCard(props: {
  card: Work;
  first: boolean;
  /** The first of those that wait. */
  heads: boolean;
  onOpen: ReturnType<typeof useTurn>;
}) {
  const styles = useStyles();
  const { card, onOpen } = props;
  const { since, elapsed, children, earlier, workers, waiting } = card;
  return (
    <View
      testID={"work-" + card.key}
      style={[styles.card, !props.first && styles.next]}
    >
      {waiting && props.heads && (
        <Text kind="small" accessibilityRole="header">
          {tr("Waiting")}
        </Text>
      )}
      <Press
        id={"activity-" + card.key}
        accessibilityRole="button"
        accessibilityLabel={card.label}
        onPress={() => onOpen(card.open)}
        style={styles.line}
      >
        <AgentMark agent={card.actor} size={17} />
        <View style={styles.fill}>
          <Text kind="label" lines={1} style={styles.title}>
            {card.title}
          </Text>
          <Text kind="small" lines={1}>
            {card.caption}
          </Text>
        </View>
        {waiting && <RunMark mark="waiting" />}
        {(since ?? elapsed) !== undefined && (
          <Elapsed since={since} elapsed={elapsed} />
        )}
      </Press>
      <Text tone={waiting ? "amber" : "mid"} lines={4}>
        {card.nodes ? <Emphasis nodes={card.nodes} /> : card.text}
      </Text>
      {children && <Steps {...children} />}
      {!!earlier && <Text kind="small">{earlier}</Text>}
      {workers && <Steps {...workers} />}
    </View>
  );
});

function Steps({ label, rows }: { label: string; rows: Step[] }) {
  const styles = useStyles();
  return (
    <View style={styles.steps}>
      <Text kind="small" accessibilityRole="header">
        {label}
      </Text>
      {rows.map((step) => (
        <StepRow key={step.key} step={step} />
      ))}
    </View>
  );
}

const StepRow = memo(function StepRow({ step }: { step: Step }) {
  const styles = useStyles();
  const { show } = useActions();
  return (
    <Press
      id={"step-" + step.key}
      tip={step.label}
      accessibilityRole="button"
      accessibilityLabel={step.label}
      onPress={() => show("AttemptDetail", step.open)}
      style={styles.step}
    >
      <View style={styles.mark}>
        {step.running ? <Spinner size={10} /> : <Dot tone="muted" />}
      </View>
      <View style={styles.fill}>
        <Text kind="label" lines={1}>
          {step.title}
        </Text>
        <Text kind="small" lines={2}>
          {step.text}
        </Text>
      </View>
      {/* `lines` would replace the tip with the text that is cut off. */}
      <Text
        kind="small"
        numberOfLines={1}
        style={styles.tail}
        {...useTip(step.tailLabel)}
      >
        {step.tail}
      </Text>
    </Press>
  );
});

const useStyles = themed((c) => ({
  panel: { flex: 1 },
  fill: { flex: 1, minWidth: 0 },
  head: {
    minHeight: bar,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 19,
    paddingRight: 8,
  },
  list: { flexGrow: 1, paddingHorizontal: 19, paddingBottom: 16 },
  card: { gap: 10, paddingTop: 8, paddingBottom: 20 },
  next: { paddingTop: 16, borderTopWidth: 1, borderTopColor: c.line },
  line: {
    minHeight: touch,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    marginHorizontal: -8,
    padding: 8,
    paddingBottom: 4,
    borderRadius: radius.control,
  },
  title: { fontWeight: "600" },
  steps: { gap: 2, paddingTop: 4 },
  step: {
    minHeight: touch,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    marginHorizontal: -8,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: radius.control,
  },
  // Beside the first line of text.
  mark: {
    width: 12,
    height: 21,
    alignItems: "center",
    justifyContent: "center",
  },
  tail: { maxWidth: "31%", paddingTop: 2, fontVariant: ["tabular-nums"] },
}));
