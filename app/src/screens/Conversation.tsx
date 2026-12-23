import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { View } from "react-native";
import { receipts } from "../../../client/reading.js";
import { tr } from "../../../client/text.js";
import { transcript, type Message } from "../../../client/transcript.js";
import { usePlace } from "../place";
import { useActions, useSession, type View as Session } from "../session";
import type { Store } from "../storage";
import { Button, Empty, IconButton, themed, useReducedMotion } from "../ui";
import { Composer } from "./Composer";
import { useRoom } from "./ConversationDevice";
import { ConversationList, type ListHandle } from "./ConversationList";
import { useReading } from "./ConversationReading";
import { Fold, type RowModel } from "./ConversationRow";

/** What outlives a visit to another conversation, for one connection. */
type Memory = {
  pages: Map<string, ReturnType<typeof transcript>>;
  reads: ReturnType<typeof receipts>;
  /** The last request of open() that was shown. */
  seq?: number;
};
const memories = new WeakMap<Store, Memory>();
function remember(store: Store) {
  let memory = memories.get(store);
  if (!memory) {
    memory = { pages: new Map(), reads: receipts() };
    memories.set(store, memory);
  }
  return memory;
}

const lastMessage = (rows: RowModel[]) =>
  rows.findLast((row) => row.kind === "message")?.key;

/** The console or a project: its messages and work, and the composer. */
export function Conversation() {
  const styles = useStyles();
  const actions = useActions();
  const still = useReducedMotion();
  const { above } = useRoom();
  const { subject } = usePlace();
  const entry = useSession((s) => s.entry);
  const [memory] = useState(() => remember(actions.drafts));
  const [pages] = useState(() => {
    const pages = memory.pages.get(subject) ?? transcript();
    memory.pages.set(subject, pages);
    return pages;
  });
  const { reads } = memory;
  const list = useRef<ListHandle>(null);
  // Folding and paging change the rows without a snapshot.
  const [changes, changed] = useReducer((n: number) => n + 1, 0);
  const [room, setRoom] = useState(0);
  // The last message the reader has followed, once the list leaves the end.
  const [left, setLeft] = useState<{ last?: string }>();

  // Page back to an entry before the rows are drawn.
  const shown = useMemo(() => {
    if (!entry || entry.seq === memory.seq) return;
    memory.seq = entry.seq;
    if (pages.show(actions.state(), subject, entry.id))
      return { key: entry.id, seq: entry.seq };
  }, [entry]);

  // The rows on display stay while the reader is not at the end.
  const display = useRef<Set<string>>(undefined);
  const select = useCallback(
    (s: Session) => pages.view(s.state, subject, display.current),
    [pages, subject, changes, shown],
  );
  const { rows, more, empty } = useSession(select);
  const latest = useRef(rows);
  useLayoutEffect(() => {
    latest.current = rows;
    display.current = left && new Set(rows.map((row) => row.key));
  });
  const follow = useCallback(
    (follows: boolean) =>
      setLeft(follows ? undefined : { last: lastMessage(latest.current) }),
    [],
  );

  const observe = useReading(reads, rows, list);
  useLayoutEffect(() => {
    if (shown) reads.visit(entry?.visit ? shown.key : undefined);
  }, [shown]);
  useLayoutEffect(
    () => () => {
      reads.leave();
      pages.leave();
    },
    [reads, pages],
  );

  const fold = useCallback(
    (row: Message) =>
      list.current?.keep(row.key, () => {
        pages.toggle(row.turn ? row.turn.key : row.entry.turn);
        changed();
      }),
    [pages],
  );

  const news = !!left && lastMessage(rows) !== left.last;
  return (
    <View
      style={styles.screen}
      onLayout={(event) => setRoom(event.nativeEvent.layout.height)}
    >
      <Fold.Provider value={fold}>
        <View style={styles.reader}>
          <ConversationList
            ref={list}
            rows={rows}
            shown={shown}
            onFollow={follow}
            onMove={observe}
            head={
              <View style={[{ paddingTop: above }, empty && styles.alone]}>
                {more && (
                  <View style={styles.earlier}>
                    <Button
                      id="earlier"
                      kind="quiet"
                      label={tr("Earlier messages")}
                      onPress={() => {
                        pages.earlier();
                        changed();
                      }}
                    />
                  </View>
                )}
                {empty && (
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
          {left && (
            <Latest news={news} onPress={() => list.current?.end(!still)} />
          )}
        </View>
      </Fold.Provider>
      <Composer room={room} onSent={() => list.current?.end()} />
    </View>
  );
}

function Latest(props: { news: boolean; onPress: () => void }) {
  const styles = useStyles();
  const label = tr("Jump to the latest message");
  return (
    <View pointerEvents="box-none" style={styles.jump}>
      <View style={styles.latest}>
        <IconButton
          id="latest"
          icon="down"
          mark={props.news ? "accent" : undefined}
          label={props.news ? tr("New messages") + ". " + label : label}
          onPress={props.onPress}
        />
      </View>
    </View>
  );
}

const useStyles = themed((c) => ({
  screen: { flex: 1 },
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
}));
