import { memo, useEffect, useRef, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import {
  activityHistory,
  details,
  type Event,
} from "../../../client/activity.js";
import { reuse } from "../../../client/reuse.js";
import type { Run } from "../../../client/snapshot.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession, type Sheets } from "../session";
import {
  CompactButton,
  Elapsed,
  Emphasis,
  Markdown,
  Sheet,
  Span,
  Text,
  themed,
  type,
  useTip,
} from "../ui";
import { Origin } from "./Origin";
import { JobName, RunActions, useDetails } from "./RunCard";
import { Lines, LineView, still, Subagents, useRepaint } from "./RunCardLines";
import { CardRows } from "./RunCardView";
import { RunMark } from "./RunMark";

/** One attempt with its history, followed until another one replaces it. */
export function AttemptDetail(
  props: Sheets["AttemptDetail"] & { close: () => void },
) {
  const { run: id, attempt, close } = props;
  const { state } = useActions();
  // The run may have moved on since the row was drawn.
  const [shown] = useState(() => {
    const run = state().runs.find((r) => r.id === id);
    return { ...run, id, attempt } as Run;
  });
  // Nothing can be done about an attempt that was replaced.
  const { title, actions } = useSession((s) => {
    const now = details(s.state, shown);
    return {
      title: now.title,
      actions: now.notice === undefined ? now.actions : [],
    };
  });
  return (
    <Sheet
      title={title}
      onClose={close}
      steady
      footer={
        actions.length > 0 && <RunActions run={shown.id} actions={actions} />
      }
    >
      <Details shown={shown} />
    </Sheet>
  );
}

// Its parts are children of the sheet itself, which holds the visible one in
// place while live lines above it come and go.
function Details({ shown }: { shown: Run }) {
  const styles = useStyles();
  const open = useDetails();
  const view = useSession((s) => {
    const now = details(s.state, shown);
    return now.notice === undefined
      ? {
          ...now,
          head: { ...now.head, clock: now.head.clock && still(now.head.clock) },
          live: now.live.map(still),
          facts: now.facts.map(still),
        }
      : now;
  });
  const here = useSession(
    (s) => s.float?.subject ?? (s.page === "chat" && s.subject),
  );
  useRepaint(view.notice === undefined ? view.children?.until : undefined);
  const { notice, tools, note, events } = useHistory(shown);
  if (view.notice !== undefined || notice !== undefined)
    return (
      <Text tone="mid" accessibilityLiveRegion="polite">
        {view.notice ?? notice}
      </Text>
    );
  const { head, evidence, result } = view;
  // It heads the sheet of a run that failed, so say which text is the cause.
  const failed = head.mark === "failed";
  return (
    <>
      <Origin open={here === view.place.id ? undefined : view.place}>
        <RunMark mark={head.mark} size={16} />
        <Text testID="attempt" kind="heading" style={styles.state}>
          {head.agent} · <Span style={styles[head.mark]}>{view.status}</Span>
        </Text>
        {head.clock && (
          <Elapsed since={head.clock.since} elapsed={head.clock.ms} />
        )}
      </Origin>
      <JobName name={view.job} category={view.category} />
      {!!view.state && <Text kind="small">{view.state}</Text>}
      {!!view.reason && (
        <Text testID="reason" tone="amber" selectable>
          {view.reason}
        </Text>
      )}
      {!!result &&
        (failed ? (
          <Text testID="reason" tone="red" selectable>
            {result}
          </Text>
        ) : (
          <Markdown text={result} />
        ))}
      {evidence && (
        <>
          <Text kind="heading">{evidence.label}</Text>
          <Text selectable>{evidence.text}</Text>
        </>
      )}
      <Lines lines={view.live} />
      <Subagents view={view.children} />
      {view.jobs && <CardRows part={view.jobs} onOpen={open} />}
      <Text kind="heading">{tr("Request")}</Text>
      <Request text={view.text} />
      <View style={styles.facts}>
        <Lines lines={view.facts} />
        {tools && <LineView line={tools} />}
      </View>
      {(!!note || events.length > 0) && (
        <Text kind="heading">{tr("Activity history")}</Text>
      )}
      {!!note && <Text kind="small">{note}</Text>}
      {events.map((event) => (
        <EventRow key={event.key} event={event} />
      ))}
    </>
  );
}

const lines = 3;
/** The start of a request, which can be pages long. */
function Request({ text }: { text: string }) {
  const styles = useStyles();
  const { fontScale } = useWindowDimensions();
  const [height, setHeight] = useState(0);
  const [all, setAll] = useState(false);
  const limit = Math.ceil(lines * type.body.lineHeight * fontScale);
  const long = height > limit + 1;
  return (
    <View style={styles.request}>
      <View
        testID="request"
        style={!all && { maxHeight: limit, overflow: "hidden" }}
      >
        <View
          style={styles.whole}
          onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
        >
          <Text selectable>{text}</Text>
        </View>
      </View>
      {long && (
        <CompactButton
          id="whole-request"
          kind="quiet"
          label={all ? tr("Show less") : tr("Show all")}
          onPress={() => setAll(!all)}
        />
      )}
    </View>
  );
}

function useHistory(shown: Run) {
  const { api, state } = useActions();
  const [history] = useState(() => activityHistory(shown));
  const [view, setView] = useState(history.view);
  const newest = (runs: Run[]) => runs.find((r) => r.id === shown.id);
  const latest = useSession((s) => newest(s.state.runs));
  const online = useSession((s) => s.online);
  const open = useRef(true);
  const paint = () => setView((last) => reuse(last, history.view()));
  async function read() {
    const path = open.current && history.begin();
    if (!path) return;
    const data = await api(path).catch(() => undefined);
    history.settle(data, newest(state().runs));
    if (!open.current) return;
    paint();
    void read();
  }
  useEffect(() => {
    if (online) history.again();
    history.observe(latest);
    paint();
    void read();
  }, [latest, online]);
  useEffect(() => {
    open.current = true;
    return () => void (open.current = false);
  }, []);
  return view;
}

const EventRow = memo(function EventRow({ event }: { event: Event }) {
  const styles = useStyles();
  const { time, date, text, nodes, state } = event;
  return (
    <View
      accessible
      accessibilityLabel={[date || time, text, state]
        .filter(Boolean)
        .join(" · ")}
      style={styles.event}
    >
      <Text {...useTip(date)} kind="small" style={styles.time}>
        {time}
      </Text>
      <Text style={styles.text}>
        {nodes ? <Emphasis nodes={nodes} /> : text}
      </Text>
      {!!state && <Text kind="small">{state}</Text>}
    </View>
  );
});

const useStyles = themed((c) => ({
  state: { flex: 1 },
  running: { color: c.green },
  waiting: { color: c.amber },
  alert: { color: c.amber },
  failed: { color: c.red },
  done: { color: c.muted },
  stopped: { color: c.muted },
  unknown: { color: c.muted },
  request: { alignItems: "flex-start" },
  facts: { gap: 6 },
  // As high as all of the text, also while only its start shows.
  whole: { flexShrink: 0 },
  event: { flexDirection: "row", alignItems: "baseline", gap: 10 },
  time: { fontVariant: ["tabular-nums"] },
  text: { flex: 1 },
}));
