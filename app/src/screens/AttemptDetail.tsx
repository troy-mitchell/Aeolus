import { memo, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import {
  activityHistory,
  details,
  type Event,
} from "../../../client/activity.js";
import { reuse } from "../../../client/reuse.js";
import type { Run } from "../../../client/snapshot.js";
import { useActions, useSession, type Sheets } from "../session";
import { Emphasis, Markdown, Sheet, Text, themed, useTip } from "../ui";
import { Origin } from "./Origin";
import { JobName, RunActions } from "./RunCard";
import { Lines, LineView, still, Subagents, useRepaint } from "./RunCardLines";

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
  const view = useSession((s) => {
    const now = details(s.state, shown);
    return now.notice === undefined
      ? { ...now, live: now.live.map(still) }
      : now;
  });
  const here = useSession((s) => s.page === "chat" && s.subject);
  useRepaint(view.notice === undefined ? view.children?.until : undefined);
  const { notice, tools, note, events } = useHistory(shown);
  if (view.notice !== undefined || notice !== undefined)
    return (
      <Text tone="mid" accessibilityLiveRegion="polite">
        {view.notice ?? notice}
      </Text>
    );
  const { evidence, result } = view;
  return (
    <>
      <Origin open={here === view.place.id ? undefined : view.place}>
        <Text testID="attempt" kind="heading">
          {view.agent} · {view.status}
        </Text>
      </Origin>
      <JobName name={view.job} category={view.category} />
      <Text selectable>{view.text}</Text>
      <Lines lines={view.live} />
      <Subagents view={view.children} />
      <Lines lines={view.facts} />
      {evidence && (
        <>
          <Text kind="heading">{evidence.label}</Text>
          <Text selectable>{evidence.text}</Text>
        </>
      )}
      {!!result && <Markdown text={result} />}
      {tools && <LineView line={tools} />}
      {!!note && <Text kind="small">{note}</Text>}
      {events.map((event) => (
        <EventRow key={event.key} event={event} />
      ))}
    </>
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

const useStyles = themed(() => ({
  event: { flexDirection: "row", alignItems: "baseline", gap: 10 },
  time: { fontVariant: ["tabular-nums"] },
  text: { flex: 1 },
}));
