import { memo, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import type { Job, Workers } from "../../../client/job.js";
import { card, type Action, type Head } from "../../../client/run.js";
import type { Run } from "../../../client/snapshot.js";
import { useActions, useSession } from "../session";
import {
  Button,
  Card,
  Elapsed,
  Icon,
  Markdown,
  radius,
  Text,
  themed,
  touch,
} from "../ui";
import { Lines, LineView, still, Subagents, useRepaint } from "./RunCardLines";

/**
 * One attempt of a run in a conversation or the history. A press on its head
 * opens the details. The `brief` form has no border and no actions.
 */
export const RunCard = memo(function RunCard(props: {
  run: Run;
  brief?: boolean;
}) {
  const { run, brief } = props;
  const styles = useStyles();
  const view = useSession((s) => {
    const { head, live, lines, ...rest } = card(s.state, run, brief);
    const clock = head.clock && still(head.clock);
    return {
      ...rest,
      head: { ...head, clock },
      live: live.map(still),
      lines: lines.map(still),
    };
  });
  const { workers, children, facts, job, preview, action } = view;
  useRepaint(children?.until);
  const head = <CardHead run={run} head={view.head} brief={brief} />;
  if (brief)
    return (
      <View testID={"run-" + run.id} style={styles.brief}>
        {head}
        <Lines lines={view.live} />
        <Lines lines={view.lines} />
        {workers && <WorkerCounts workers={workers} />}
      </View>
    );
  return (
    <Card id={"run-" + run.id} tone={job && "accent"}>
      {head}
      {workers && <WorkerCounts workers={workers} />}
      <Lines lines={view.live} />
      <Subagents view={children} />
      <Lines lines={facts} />
      {job && <JobView run={run.id} job={job} />}
      {view.lines.map((line) =>
        line.key === "wait" ? (
          <Text key={line.key}>{line.text}</Text>
        ) : (
          <LineView key={line.key} line={line} />
        ),
      )}
      {preview && (
        <>
          <Text kind="small">{preview.label}</Text>
          <Markdown text={preview.text} />
        </>
      )}
      {action && (
        <Buttons>
          <ActionButton run={run.id} action={action} />
        </Buttons>
      )}
    </Card>
  );
});

function CardHead(props: { run: Run; head: Head; brief?: boolean }) {
  const styles = useStyles();
  const { show } = useActions();
  const { id, attempt } = props.run;
  const { label, clock } = props.head;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => show("AttemptDetail", { run: id, attempt })}
      style={({ pressed }) => [
        styles.head,
        props.brief && styles.bare,
        pressed && styles.pressed,
      ]}
    >
      <Icon name="pulse" size={17} tone="mid" />
      <Text
        kind="label"
        tone={props.brief ? "mid" : undefined}
        style={[styles.label, props.brief ? styles.plain : styles.fill]}
      >
        {label}
      </Text>
      {clock && <Elapsed since={clock.since} elapsed={clock.ms} />}
    </Pressable>
  );
}

function WorkerCounts({ workers }: { workers: Workers }) {
  const styles = useStyles();
  return (
    <View style={styles.workers}>
      <Text kind="label" style={styles.number}>
        {workers.total}
      </Text>
      <Lines lines={workers.notes} />
    </View>
  );
}

function JobView({ run, job }: { run: string; job: Job }) {
  const styles = useStyles();
  return (
    <>
      <View style={styles.job}>
        <Text kind="label" style={styles.name}>
          {job.name}
        </Text>
        {!!job.category && <Text kind="small">{job.category}</Text>}
      </View>
      <Text lines={2}>{job.goal}</Text>
      {!!job.state && <Text kind="small">{job.state}</Text>}
      <Lines lines={job.facts} />
      {job.actions.length > 0 && (
        <Buttons>
          {job.actions.map((action) => (
            <ActionButton key={action.key} run={run} action={action} />
          ))}
        </Buttons>
      )}
    </>
  );
}

function Buttons({ children }: { children: ReactNode }) {
  return <View style={useStyles().buttons}>{children}</View>;
}

function ActionButton({ run, action }: { run: string; action: Action }) {
  const { perform, show } = useActions();
  const [busy, setBusy] = useState(false);
  const { label, danger, input, confirm, request } = action;
  async function press() {
    if (input) return show("JobMessage", { run, action });
    setBusy(true);
    try {
      await perform({ ...request, confirm }, label, danger);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button
      id={action.key + "-" + run}
      kind={danger ? "danger" : "default"}
      label={label}
      busy={busy}
      onPress={() => void press()}
    />
  );
}

const useStyles = themed((c) => ({
  // The target reaches into the padding of the card.
  head: {
    minHeight: touch,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: -8,
    marginVertical: -8,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: radius.control,
  },
  bare: { alignSelf: "flex-start", marginVertical: 0, maxWidth: "100%" },
  pressed: { backgroundColor: c.active },
  label: { flexShrink: 1 },
  fill: { flexGrow: 1 },
  plain: { fontWeight: "400" },
  brief: { gap: 4 },
  workers: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: 14,
    rowGap: 4,
  },
  number: { fontWeight: "600", fontVariant: ["tabular-nums"] },
  name: { flexShrink: 1, fontWeight: "600" },
  job: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 10,
  },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 4 },
}));
