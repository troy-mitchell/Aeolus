import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { View } from "react-native";
import { LINE } from "../../../client/position.js";
import { number, tr } from "../../../client/text.js";
import type { Folded, Message } from "../../../client/transcript.js";
import { usePlace } from "../place";
import { useActions, useSession, type View as Session } from "../session";
import {
  Badge,
  Button,
  radius,
  Empty,
  IconButton,
  Presence,
  themed,
  useReducedMotion,
  usePanels,
} from "../ui";
import { Composer } from "./Composer";
import { ConsoleIntro } from "./ConsoleIntro";
import { useRoom } from "./ConversationDevice";
import { useReadingKeys } from "./ConversationKeys";
import { ConversationList, type ListHandle } from "./ConversationList";
import { useOpening, usePosition } from "./ConversationPosition";
import { useReading } from "./ConversationReading";
import { Fold } from "./ConversationRow";
import { useVisit, type Cursor } from "./ConversationVisits";
import { useWatching } from "./WorkCard";

/** The console or a project: its messages and work, and the composer. */
export function Conversation() {
  const styles = useStyles();
  const actions = useActions();
  const still = useReducedMotion();
  const { subject, entry, leaving, floating } = usePlace();
  const { above } = useRoom(floating);
  const { memory, shared, own, handed } = useVisit(subject);
  const { pages, reads, draft } = shared;
  const cursor = useRef<Cursor>(handed?.cursor ?? { focused: false });
  const { left: projects } = usePanels();
  const list = useRef<ListHandle>(null);
  // Folding and paging change the rows without a snapshot.
  const all = useSession((s) => s.fold);
  const [changes, changed] = useReducer((n: number) => n + 1, 0);
  const [room, setRoom] = useState(0);
  // It opens where the reader left it, unless something else was asked for.
  const opened = useOpening(subject, pages, handed);
  const [reader, setReader] = useState(opened.reader);
  // Whether the list has left its end.
  const [left, setLeft] = useState(!!opened.start);

  // Page back to an entry before the rows are drawn.
  const shown = useMemo(() => {
    if (!entry || entry.seq <= memory.seq) return;
    memory.seq = entry.seq;
    const key = pages.show(actions.state(), subject, entry.id);
    if (key) return { key, seq: entry.seq };
  }, [entry]);

  // The rows on display stay while the reader is not at the end.
  const display = useRef(handed?.display);
  const select = useCallback(
    (s: Session) =>
      pages.view(s.state, subject, display.current, reader, s.sent[subject]),
    [pages, subject, changes, shown, reader],
  );
  const { rows, news, last, more, empty, previousAt } = useSession(select);
  const enabled = useSession((s) => !!s.state.mainstage);
  const intro = !!empty && !rows.length && subject === "main" && enabled;
  useLayoutEffect(() => {
    display.current = left ? new Set(rows.map((row) => row.key)) : undefined;
  });
  const follow = useCallback((follows: boolean) => setLeft(!follows), []);
  const { seen, moved } = usePosition(
    subject,
    own,
    list,
    { rows, news, last, end: !left },
    useCallback(
      (ids) =>
        setReader(({ seen, ...reader }) => ({
          ...reader,
          seen: new Set([...seen, ...ids]),
        })),
      [],
    ),
  );

  const observe = useReading(reads, rows, list, leaving, seen);
  const look = useWatching(subject === "main", rows, list, leaving);
  const move = useCallback(() => {
    observe();
    moved();
    look();
    // What still covers the place can go now.
    if (!own.replaced && list.current?.steady())
      for (const shown of [...shared.waiting]) shown();
  }, [observe, moved, look, own, shared]);
  useLayoutEffect(() => {
    if (shown) reads.visit(entry?.visit ? shown.key : undefined);
  }, [shown]);

  const fold = useCallback(
    (row: Message | Folded) =>
      list.current?.keep(row.key, () => {
        pages.toggle(row.kind === "message" ? row.entry.turn : row.turn.key);
        changed();
      }),
    [pages],
  );
  function earlier() {
    pages.earlier();
    changed();
  }
  const keys = useReadingKeys({
    list,
    rows,
    fold,
    earlier: more ? earlier : undefined,
  });
  const asked = useRef(all?.seq);
  useEffect(() => {
    if (!all || all.seq === asked.current) return;
    asked.current = all.seq;
    list.current!.regroup(() => {
      pages.foldAll(actions.state(), subject, all.folded);
      changed();
    });
  }, [all]);

  // A press leads to the first new message and from there to the end.
  const first = useRef(opened.first);
  if (!news.length) first.current = undefined;
  else first.current ??= news[0].id;
  // For the full conversation that takes the place of this floating one.
  useLayoutEffect(() => {
    own.hand = () => {
      const spot = list.current?.spot(() => true);
      if (!spot) return;
      const { id: key, end, ...place } = spot;
      return {
        start: end ? undefined : { key, ...place },
        reader,
        first: opened.first,
        display: display.current,
        cursor: cursor.current,
      };
    };
  });
  const next = news.find(({ id }) => id === first.current);
  const pressed = useRef<string>(undefined);
  function jump() {
    const now = list.current;
    if (!now) return;
    // The next press leads on, also on the way there or just after it.
    const there =
      !next ||
      rows.findIndex((row) => row.key === next.row) <= now.reached() ||
      (next.id === pressed.current && !now.steady());
    pressed.current = next?.id;
    if (there) return now.end(!still);
    const line = next.id === opened.first && rows.some((r) => r.key === LINE);
    now.to(line ? LINE : next.row, !still);
  }
  return (
    <View
      {...keys}
      style={[styles.screen, projects.docked && styles.pane]}
      onLayout={(event) => setRoom(event.nativeEvent.layout.height)}
    >
      <Fold.Provider value={fold}>
        <View style={styles.reader}>
          <ConversationList
            ref={list}
            rows={rows}
            previousAt={previousAt}
            shown={shown}
            start={opened.start}
            instant={!!handed}
            unseen={news}
            onFollow={follow}
            onMove={move}
            head={
              <View style={[{ paddingTop: above }, empty && styles.alone]}>
                {more && (
                  <View style={styles.earlier}>
                    <Button
                      id="earlier"
                      kind="quiet"
                      label={tr("Earlier messages")}
                      onPress={earlier}
                    />
                  </View>
                )}
                {intro && <ConsoleIntro />}
                {empty && !intro && (
                  <Empty
                    icon="wind"
                    title={empty.title}
                    detail={empty.text}
                    action={{
                      label: tr("New project"),
                      icon: "add",
                      onPress: () => actions.show("NewProject"),
                    }}
                  />
                )}
              </View>
            }
          />
          <Presence shown={left} style={styles.jump}>
            <Latest news={news.length} next={!!next} onPress={jump} />
          </Presence>
        </View>
      </Fold.Provider>
      <Composer
        room={room}
        draft={draft}
        cursor={cursor}
        onSent={() => list.current?.end()}
      />
    </View>
  );
}

/** Leads to the end, or to the first of the new messages below. */
function Latest(props: {
  /** How many of them there are. */
  news: number;
  /** Whether it leads to the first one. */
  next: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  const { news, next } = props;
  const label = next
    ? tr("Jump to the first new message")
    : tr("Jump to the latest message");
  return (
    <View style={styles.latest}>
      <IconButton
        id="latest"
        icon="down"
        label={
          news
            ? tr("New messages: {count}").replace("{count}", number(news)) +
              ". " +
              label
            : label
        }
        onPress={props.onPress}
      />
      {news > 0 && (
        <View pointerEvents="none" testID="news-count" style={styles.count}>
          <Badge count={news} tone="accent" />
        </View>
      )}
    </View>
  );
}

const useStyles = themed((c) => ({
  screen: { flex: 1 },
  pane: {
    backgroundColor: c.paper,
    borderRadius: radius.pane,
    overflow: "hidden",
    marginBottom: 18,
    boxShadow: "0 3px 10px " + c.lift,
  },
  reader: { flex: 1 },
  alone: { flexGrow: 1 },
  earlier: { alignItems: "center", paddingBottom: 14 },
  jump: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 8,
    alignItems: "center",
  },
  latest: {
    borderWidth: 1,
    borderColor: c.edge,
    borderRadius: 23,
    backgroundColor: c.sheet,
    boxShadow: `0 2px 9px ${c.shade}`,
  },
  // On the edge of the button, in the middle of its width.
  count: {
    position: "absolute",
    top: -9,
    left: 0,
    right: 0,
    alignItems: "center",
  },
}));
