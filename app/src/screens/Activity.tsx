import { memo } from "react";
import { ScrollView, View } from "react-native";
import { cards } from "../../../client/navigation.js";
import type { Run } from "../../../client/snapshot.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import {
  AgentMark,
  SubjectMark,
  usePanels,
  Badge,
  headerHeight,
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
import { WorkspaceStatus } from "./SidePage";
import { PhoneDock } from "./PhoneDock";
import { useRepaint } from "./RunCardLines";
import { RunMark } from "./RunMark";

/** The right panel: what runs in the open conversation, or everywhere. */
export function Activity() {
  const styles = useStyles();
  const { show, drawer } = useActions();
  const { phone, gutter, right } = usePanels();
  const work = useSession((s) => cards(s.state, s.page, s.subject).map(lean));
  const place = useSession((s) => s.page + s.subject);
  const open = useTurn(useSession((s) => s.subject));
  // What waits is listed too, but the number is about work.
  const working = work.filter((c) => !c.waiting).length;
  const expiry = work.flatMap((c) => c.until ?? []);
  useRepaint(expiry.length ? Math.min(...expiry) : undefined);
  return (
    <View style={[styles.panel, { paddingHorizontal: gutter - 16 }]}>
      <View style={[styles.head, right.docked && styles.tall]}>
        <Text kind={phone ? "hero" : "title"} lines={1} style={styles.shrink}>
          {tr("Activity")}
        </Text>
        <Badge count={working} />
        <View style={styles.fill} />
        {!phone && (
          <IconButton
            glass
            id="activity-history"
            label={tr("Activity history")}
            icon="history"
            onPress={() => show("History")}
          />
        )}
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
      {right.shown && <WorkspaceStatus />}
      {phone && (
        <View style={styles.phone}>
          <PhoneDock
            tab="right"
            action={{
              id: "activity-history",
              label: tr("History"),
              hint: tr("Activity history"),
              icon: "history",
              onPress: () => show("History"),
            }}
          />
        </View>
      )}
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
        {card.mark ? (
          <SubjectMark mark={card.mark} size={34} />
        ) : (
          <AgentMark agent={card.actor} size={21} />
        )}
        <View style={styles.fill}>
          <Text kind="label" lines={1} style={styles.title}>
            {card.title}
          </Text>
          <View style={styles.meta}>
            <Text kind="small" lines={1} style={styles.shrink}>
              {card.caption}
            </Text>
            {(since ?? elapsed) !== undefined && (
              <>
                <Text kind="small">·</Text>
                <View style={styles.clock}>
                  <Elapsed since={since} elapsed={elapsed} />
                </View>
              </>
            )}
          </View>
        </View>
        {waiting ? <RunMark mark="waiting" /> : (
        <Dot tone={since !== undefined ? "live" : "muted"} />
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
  clock: { flexShrink: 0 },
  meta: { flexDirection: "row", alignItems: "center", gap: 4 },
  shrink: { flexShrink: 1 },
  phone: { paddingHorizontal: 16 },
  tall: { minHeight: headerHeight.desktop },
  head: {
    minHeight: headerHeight.compact,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingLeft: 19,
    paddingRight: 8,
  },
  list: { flexGrow: 1, paddingHorizontal: 16, paddingBottom: 16 },
  card: {
    gap: 12,
    padding: 17,
    paddingTop: 10,
    backgroundColor: c.paper,
    borderRadius: radius.card,
  },
  next: { marginTop: 12 },
  line: {
    minHeight: touch,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: -8,
    padding: 8,
    paddingBottom: 4,
    borderRadius: radius.control,
  },
  title: { fontSize: 16, letterSpacing: -0.4, fontWeight: "600" },
  steps: { gap: 4, paddingTop: 11, borderTopWidth: 1, borderColor: c.line },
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
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: c.skyTint,
    alignItems: "center",
    justifyContent: "center",
  },
  tail: { maxWidth: "31%", paddingTop: 2, fontVariant: ["tabular-nums"] },
}));
