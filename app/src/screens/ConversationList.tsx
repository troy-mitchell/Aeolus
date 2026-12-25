import {
  memo,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import {
  Animated,
  Easing,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  type ScrollEvent,
  type ScrollViewInstance,
} from "react-native";
import type { Spot } from "../../../client/position.js";
import type { Exposure } from "../../../client/reading.js";
import { Appear, column, side, themed, useReducedMotion } from "../ui";
import { move } from "../ui/motion";
import { nativeDriver } from "../ui/platform";
import {
  complete,
  holdAlways,
  holdChild,
  offset,
  selecting,
} from "./ConversationDevice";
import { places, type Range } from "./ConversationPlaces";
import {
  ConversationRow,
  divider,
  guess,
  spacing,
  starts,
  type RowModel,
} from "./ConversationRow";

/** Closer than this to the end the list follows it. The browser's distance. */
const NEAR = 60;
/** Free room below the last row. */
const TAIL = 28;
/** Room above a long entry that was opened. */
const MARGIN = 15;
/** Above the name in the first line of a message. Nothing to read there. */
const BLANK = 10;
/** Of a row on the screen, so that its first line can be read. */
const LINE = 32;
/** Screens to keep mounted on each side, and when to mount more. */
const AHEAD = 1.5;
const ENOUGH = 0.75;

/** Where to go: a row, or the end without one. */
type Goal = {
  key?: string;
  /** Keep the row this far below the upper edge instead of centering it. */
  offset?: number;
  /**
   * For the place of a reader: the fraction of the message above the edge,
   * which counts instead. Both begin below the line between two turns, because
   * the first row of a page has none.
   */
  part?: number;
  /** The rows before a change. The goal is not reached while they are drawn. */
  before?: RowModel[];
  /** Which row to hold instead, once the rows after the change are known. */
  choose?: (stays: (key: string) => boolean) => Place | undefined;
  /** The scroll view moves there by itself. */
  animated?: boolean;
  want?: number;
  y?: number;
  still?: number;
  tries?: number;
};

/** A row, and how far below the upper edge of the screen it is. */
type Place = { key: string; offset: number; part?: number };

export type ListHandle = {
  /** Go to the end and stay there. */
  end(animated?: boolean): void;
  /** Go to the beginning of a row. */
  to(key: string, animated?: boolean): void;
  /** Hold a row in place through a change of the rows, even at the end. */
  keep(key: string, change: () => void): void;
  /**
   * Hold the reader's place through a change after which rows can be missing.
   * The end stays the end.
   */
  regroup(change: () => void): void;
  /**
   * Where the reader is, by one of the rows that `may` name it. Undefined
   * without such a row and before the list has opened.
   */
  spot(may: (row: RowModel) => boolean): (Spot & { end: boolean }) | undefined;
  /** The last row that begins on the screen or above it. */
  reached(): number;
  /** What is on screen of a message, once nothing moves by itself. */
  exposure(key: string): Exposure | undefined;
  steady(): boolean;
};

/**
 * The rows of a conversation. It opens at `shown`, at `start` or at the end,
 * and follows the end while the reader is there. Only a new message whose
 * beginning would leave the screen that way ends this. Otherwise the visible
 * text stays where it is, whatever is added, folded, replaced or measured
 * around it.
 *
 * The children of the scroll view are the head, the room of the rows above,
 * the mounted rows, the room of the rows below and the tail. The scroll view
 * holds one of them in the frame in which the content changes: the tail at
 * the end, else a visible row. A FlatList hides which child that would be.
 */
export function ConversationList(props: {
  rows: RowModel[];
  /** Above the rows. */
  head: ReactNode;
  /** An entry to show. A new `seq` asks again. */
  shown?: { key: string; seq: number };
  /** Where to open it instead of at the end, if the row is there. */
  start?: Place;
  /** The rows of new messages that the reader has not seen. */
  unseen: { row: string }[];
  /** Whether the list follows the end, whenever it changes. */
  onFollow: (follows: boolean) => void;
  /** Something on screen may have changed or moved. */
  onMove: () => void;
  ref: Ref<ListHandle>;
}) {
  const { rows, shown } = props;
  const styles = useStyles();
  const window = useWindowDimensions();
  const still = useReducedMotion();
  const list = useRef<ScrollViewInstance>(null);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [marked, mark] = useState<{ key: string; seq: number }>();
  // Drawn, but not visible before it is in place.
  const visible = useRef(new Animated.Value(0)).current;

  const latest = useRef(props);
  latest.current = props;
  const state = useRef<ReturnType<typeof create>>(undefined);
  const live = (state.current ??= create());

  function create() {
    const at = places();
    let rows: RowModel[] | undefined;
    let { start } = latest.current;
    let seq: number | undefined;
    // From the last scroll event, and what has moved the content since then.
    let y = 0;
    let shift = 0;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    let height = 0;
    let width = 0;
    let head = 0;
    let content = 0;
    // The content is at least this high. See level().
    let floor = 0;
    let lower: ReturnType<typeof setTimeout> | undefined;
    let follows = true;
    let told = true;
    let held: string | undefined;
    /** The list went from the end to a new message, and nobody moved since. */
    let brought = false;
    let goal: Goal | undefined = {};
    /** The place of a reader who has not moved since. */
    let line: Goal | undefined;
    // keep() has told the scroll view which row to hold and waits for it.
    let keeping = false;
    let frame: number | undefined;
    let landing: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    let gone = false;
    /** The rows that fade in, from draw() until they are mounted. */
    let fresh = new Set<string>();
    /** What is mounted, by key, and which child is held. */
    let drawn = { first: "", last: "", anchor: "" };
    let next = { range: { first: 0, end: 0 } as Range, anchor: "" };
    /** The new messages of the last drawing, and those that joined the end. */
    let unseen = latest.current.unseen;
    let joined: string[] = [];

    /** The card of a turn takes the place of what the console did for it. */
    const stands = (row: RowModel) =>
      row.kind === "progress" &&
      row.stands !== undefined &&
      at.index(row.stands) !== undefined;
    const size = () => head + at.total + TAIL;
    const end = () => Math.max(0, size() - height);
    /**
     * Whether the scroll view has not reported its content yet. It does so on
     * its own, also long after a change or after the next one.
     */
    const due = () => Math.abs(content - Math.max(size(), height)) > BLANK;
    /** Whether to follow the end from here. The report would lead there. */
    const close = (y: number) =>
      end() - y < (brought || (held !== undefined && due()) ? 1 : NEAR);
    /** The upper edge of the screen in the content. */
    function position() {
      if (goal?.key !== undefined) return want(goal);
      return goal || follows ? end() : y + shift;
    }
    function want({ key, offset: below, part }: Goal) {
      const i = key === undefined ? undefined : at.index(key);
      if (i === undefined) return end();
      const free = height - at.height(i);
      if (part !== undefined)
        below =
          (part && part < 1 ? -part * (text(i) - lead(i)) : below!) - lead(i);
      const wish = head + at.top(i) - (below ?? (free < 0 ? MARGIN : free / 2));
      return Math.max(0, Math.min(end(), wish));
    }
    /** The height of a row without the room below it. */
    const text = (i: number) =>
      at.height(i) - spacing(rows![i], rows![i + 1]).after;
    /** The room of the line above a row. */
    const lead = (i: number) =>
      i > 0 && spacing(rows![i - 1], rows![i]).divided ? divider : 0;
    function around(screens: number) {
      const tall = height || window.height;
      const from = position() - head;
      return at.range(
        (goal?.animated ? Math.min(y - head, from) : from) - screens * tall,
        from + (1 + screens) * tall,
      );
    }
    /** The rows to mount. */
    function wanted(): Range {
      const have = mounted();
      if (have && covers(have, around(ENOUGH))) return have;
      const near = around(settled ? AHEAD : ENOUGH);
      if (!have || !selecting()) return near;
      return {
        first: Math.min(have.first, near.first),
        end: Math.max(have.end, near.end),
      };
    }
    /** The row to hold, or nothing for the tail. */
    function anchor() {
      if (follows) return "";
      if (held !== undefined && at.index(held) !== undefined) return held;
      return at.key(at.anchor(position() - head, height)) ?? "";
    }
    function mounted(): Range | undefined {
      const first = at.index(drawn.first);
      const last = at.index(drawn.last);
      if (first !== undefined && last !== undefined && first <= last)
        return { first, end: last + 1 };
    }
    const covers = (a: Range | undefined, b: Range) =>
      b.first === b.end || (!!a && a.first <= b.first && a.end >= b.end);

    // The scroll view holds the drawn row. Until its event arrives, know by
    // how much the content above the reader has changed.
    function change(edit: () => void) {
      const top = () => {
        const i = at.index(drawn.anchor);
        return i === undefined ? undefined : head + at.top(i);
      };
      const before = top();
      edit();
      const after = top();
      if (follows || before === undefined || after === undefined) return;
      moved(shift + after - before);
    }
    function moved(by: number) {
      clearTimeout(expiry);
      // Sums of heights are not exact.
      shift = Math.abs(by) < 0.5 ? 0 : by;
      if (!shift) return;
      // Without an event the scroll view has not moved.
      expiry = setTimeout(() => {
        shift = 0;
        check();
        latest.current.onMove();
      }, 150);
    }
    // A scroll view that becomes shorter moves to its new end first and then
    // by the change of the row it holds, which is twice as far. So keep the
    // height until the row was moved.
    function level() {
      clearTimeout(lower);
      if (size() > floor) {
        floor = size();
        redraw();
      } else if (size() < floor)
        lower = setTimeout(() => {
          floor = size();
          redraw();
        }, 150);
    }
    /** Draw again if the reader needs other rows or another one is held. */
    function check() {
      if (height && !covers(mounted(), around(ENOUGH))) redraw();
      else if (anchor() !== drawn.anchor) redraw();
    }
    function follow(value: boolean) {
      line = undefined;
      if (value) {
        held = undefined;
        brought = false;
      } else joined = [];
      if (follows === value) return;
      follows = value;
      tell();
      redraw();
    }
    function tell() {
      if (told === follows) return;
      told = follows;
      latest.current.onFollow(follows);
    }

    // Move until the scroll view is there. It can execute a command before
    // it has laid out what was committed earlier, so look again.
    function go(next: Goal) {
      clearTimeout(landing);
      goal = next;
      frame ??= requestAnimationFrame(chase);
    }
    /**
     * The first message that joined the end and does not fit on the screen
     * with what follows it.
     */
    function tall() {
      if (!settled || keeping || goal?.animated || goal?.key !== undefined)
        return;
      return joined.find((key) => {
        const i = at.index(key);
        return i !== undefined && head + at.top(i) < end() - 1;
      });
    }
    /** To the end, without a frame in between. */
    function hurry() {
      if (goal?.animated) return;
      goal ??= {};
      chase();
    }
    function chase() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      if (!goal || goal.animated || gone) return;
      y = offset(list.current!) ?? y;
      const to = want(goal);
      const there = Math.abs(y - to) <= 1;
      const same =
        !!height && goal.want === to && goal.y === y && goal.before !== rows;
      goal.still = same ? (goal.still ?? 0) + 1 : 0;
      goal.tries = (goal.tries ?? 0) + 1;
      goal.want = to;
      goal.y = y;
      if (goal.still >= (there ? 1 : 5) || goal.tries > 90) return arrive(goal);
      if (!there && height) list.current?.scrollTo({ y: to, animated: false });
      frame = requestAnimationFrame(chase);
    }
    function arrive({ key, offset: below, part }: Goal) {
      goal = undefined;
      moved(0);
      if (key !== undefined) {
        held = key;
        follow(close(y));
        if (part) line = { key, offset: below, part };
        if (below === undefined && seq !== undefined) mark({ key, seq });
      }
      if (!settled) {
        settled = true;
        move(visible, 1, "appear");
      }
      check();
      latest.current.onMove();
    }

    /** The reader scrolls. Returns whether the list was moving by itself. */
    function touched() {
      if (!settled) return false;
      const moving = !!goal?.animated;
      clearTimeout(landing);
      goal = undefined;
      brought = false;
      follow(close(y));
      return moving;
    }

    return {
      touched,
      /** While rendering: which rows to mount and which one to hold. */
      draw(next_: RowModel[]) {
        const { shown } = latest.current;
        const edge = at.key(at.at(position() - head));
        if (rows !== next_) {
          if (goal?.choose && goal.before === rows) {
            const keys = new Set(next_.map((row) => row.key));
            goal = { ...goal, ...goal.choose((key) => keys.has(key)) };
            goal.choose = undefined;
            held = goal.key;
          }
          // What arrives for a reader at the end, or what a press unfolds.
          const joins = settled && (follows || goal?.before === rows);
          fresh = new Set(
            next_.flatMap((row) =>
              joins && at.index(row.key) === undefined && !stands(row)
                ? row.key
                : [],
            ),
          );
          rows = next_;
          change(() =>
            at.set(next_.map((row) => ({ key: row.key, guess: guess(row) }))),
          );
        }
        if (unseen !== latest.current.unseen) {
          const old = new Set(unseen.map(({ row }) => row));
          unseen = latest.current.unseen;
          const now = new Set(unseen.map(({ row }) => row));
          // The console adds a late reply further up, which moves nothing. A
          // preview that is finished can fill the screen already.
          const above = edge === undefined ? -1 : (at.index(edge) ?? -1);
          const joins = (key: string) => {
            const i = at.index(key)!;
            const row = rows![i];
            return i >= above && row.kind === "message" && !row.folded;
          };
          joined = [
            ...joined.filter((key) => now.has(key)),
            ...[...now].filter(
              (key) => settled && follows && !old.has(key) && joins(key),
            ),
          ];
        }
        if (shown && shown.seq !== seq) {
          seq = shown.seq;
          held = shown.key;
          brought = false;
          follows = false;
          go({ key: shown.key });
        } else if (start && at.index(start.key) !== undefined) {
          held = start.key;
          follows = false;
          go({ ...start });
        }
        start = undefined;
        const range =
          rows.length > complete ? wanted() : { first: 0, end: rows.length };
        next = { range, anchor: anchor() };
        const { first, end } = range;
        const i = next.anchor
          ? at.index(next.anchor)! - first
          : end - first + 1;
        return {
          range,
          above: at.top(first),
          below: at.total - at.top(end),
          // Without rows the head fills the screen.
          floor: rows.length ? floor : 0,
          hold: 2 + i,
        };
      },
      /** After React has committed what draw() returned. */
      commit(hold: number) {
        const view = list.current!;
        const nodes = view.getInnerViewRef()!.children;
        // Android creates its screen again for a new font or window size. React
        // can draw the old one once more after its views are gone.
        if (!nodes.length) return;
        const { range } = next;
        fresh.clear();
        change(() => {
          head = nodes[0].getBoundingClientRect().height;
          for (let i = range.first; i < range.end; i++)
            at.measure(
              at.key(i)!,
              nodes[2 + i - range.first].getBoundingClientRect().height,
            );
        });
        drawn = {
          first: at.key(range.first) ?? "",
          last: at.key(range.end - 1) ?? "",
          anchor: next.anchor,
        };
        tell();
        holdChild(view, hold);
        const now = offset(view);
        if (now !== undefined) {
          y = now;
          moved(0);
        }
        const key = follows ? tall() : undefined;
        if (key !== undefined) {
          held = key;
          follow(false);
          brought = true;
          goal = { key, offset: 0 };
          // Before the end is painted.
          chase();
        }
        level();
        check();
      },
      /** While a row mounts: whether it is there without a movement. */
      known: (key: string) => !fresh.has(key),
      open() {
        const off = holdAlways(list.current!, touched, (hold, now) => {
          this.commit(hold);
          // Other letters break the lines elsewhere. Keep the one at the edge.
          const place = now === width ? (goal ?? line) : undefined;
          if (!place?.part || held !== place.key || drawn.anchor !== held)
            return;
          const to = want(place);
          if (Math.abs(y - to) <= 0.5) return;
          list.current!.scrollTo({ y: to, animated: false });
          y = offset(list.current!)!;
        });
        return () => {
          gone = true;
          off();
          clearTimeout(expiry);
          clearTimeout(landing);
          clearTimeout(lower);
          if (frame !== undefined) cancelAnimationFrame(frame);
        };
      },
      scrolled({ nativeEvent }: ScrollEvent) {
        const to = nativeEvent.contentOffset.y;
        const before = y + shift;
        // An event can still describe the content from before the change.
        if (Math.abs(to - y) >= Math.abs(to - before)) moved(0);
        y = to;
        const by = y + shift - before;
        if (!goal && !keeping) {
          if (Math.abs(by) > 1) {
            held = undefined;
            brought = false;
          }
          if (close(to)) follow(true);
          // Only the reader leaves the end. A keyboard does not.
          else if (by < -1) follow(false);
        }
        check();
        latest.current.onMove();
      },
      resized({ nativeEvent: { layout } }: LayoutChangeEvent) {
        if (layout.width !== width) {
          if (width) change(at.forget);
          line = undefined;
          width = layout.width;
        }
        if (layout.height === height) return;
        height = layout.height;
        if (follows) hurry();
        check();
        latest.current.onMove();
      },
      grown(_: number, height: number) {
        // The same height can arrive with another rounding.
        if (Math.abs(height - content) < 1) return;
        content = height;
        if (goal || keeping) return;
        if (follows) hurry();
        // Something short was added or unfolded. Follow what comes next.
        else if (settled && close(y + shift)) follow(true);
      },
      measured(key: string, height: number) {
        if (at.index(key) === undefined) return;
        change(() => at.measure(key, height));
        level();
        check();
        latest.current.onMove();
      },
      handle: {
        to(key: string, animated = false) {
          const next = { key, offset: 0 };
          const near = Math.abs(want(next) - y) < 3 * height;
          held = key;
          brought = false;
          follow(false);
          if (!animated || !near) return go(next);
          go({ ...next, animated: true });
          list.current?.scrollTo({ y: want(next), animated: true });
          landing = setTimeout(() => go(next), 600);
          redraw();
        },
        end(animated = false) {
          held = undefined;
          joined = [];
          const near = end() - y < 3 * height;
          follow(true);
          if (!animated || !near) return go({});
          go({ animated: true });
          list.current?.scrollTo({ y: end(), animated: true });
          landing = setTimeout(() => go({}), 600);
          redraw();
        },
        keep(key: string, change: () => void) {
          const i = at.index(key);
          if (i === undefined) return change();
          const below = head + at.top(i) - (offset(list.current!) ?? y);
          goal = undefined;
          keeping = true;
          held = key;
          brought = false;
          follow(false);
          redraw();
          // The scroll view must know the row before the content changes.
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              keeping = false;
              if (gone) return;
              const before = rows;
              change();
              // React may take some frames. Until then the list still ends
              // near the row, which looks as if the reader followed the end.
              go({ key, offset: below, before });
            }),
          );
        },
        regroup(change: () => void) {
          if (follows || goal || !rows?.length) return change();
          const now = offset(list.current!) ?? y;
          const top = now - head;
          const spots = rows.map(({ key }, i) => ({
            key,
            offset: head + at.top(i) - now,
          }));
          const first = at.anchor(top, height);
          const seen = spots.filter(
            (spot) => spot.offset >= 0 && spot.offset < height,
          );
          const turn = spots
            .slice(0, first + 1)
            .findLast((_, i) => starts(rows![i]));
          keeping = true;
          held = spots[first].key;
          redraw();
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              keeping = false;
              if (gone) return;
              const before = rows;
              change();
              go({
                ...spots[first],
                before,
                // A row that begins on the screen and stays does not move at
                // all. If one turn fills the screen, its request stands for
                // what is gone.
                choose: (stays) =>
                  seen.find((spot) => stays(spot.key)) ??
                  (turn && stays(turn.key)
                    ? { key: turn.key, offset: 0 }
                    : undefined),
              });
            }),
          );
        },
        steady: () => settled && !goal && !keeping && !shift,
        spot(may: (row: RowModel) => boolean) {
          if (!settled || !rows?.length) return;
          y = offset(list.current!) ?? y;
          const edge = position() - head;
          const begin = (i: number) => at.top(i) + lead(i);
          const first = at.at(edge);
          // The message at the edge, the next one that begins on the screen or
          // the last one above it.
          const cut =
            may(rows[first]) &&
            begin(first) <= edge &&
            edge < at.top(first) + text(first);
          const found = [
            cut ? first : -1,
            rows.findIndex(
              (row, i) =>
                begin(i) >= edge && at.top(i) < edge + height && may(row),
            ),
            rows.findLastIndex((row, i) => i <= first && may(row)),
            rows.findIndex(may),
          ].find((i) => i >= 0);
          if (found === undefined) return;
          const below = begin(found) - edge;
          const part = -below / (text(found) - lead(found));
          return {
            id: rows[found].key,
            offset: below,
            part: Math.max(0, Math.min(1, part)),
            end: goal ? goal.key === undefined : follows,
          };
        },
        reached() {
          y = offset(list.current!) ?? y;
          const edge = y + height - head - LINE;
          const i = at.at(edge);
          return at.top(i) <= edge ? i : -1;
        },
        exposure(key: string) {
          const i = at.index(key);
          const have = mounted();
          if (i === undefined || !have || i < have.first || i >= have.end)
            return;
          y = offset(list.current!) ?? y;
          const top = head + at.top(i);
          const total = text(i);
          const first = y - top < BLANK ? 0 : y - top;
          const end = Math.min(total, y + height - top);
          if (end > first) return { id: key, first, end, total };
        },
      } satisfies ListHandle,
    };
  }

  const { range, above, below, floor, hold } = live.draw(rows);
  useLayoutEffect(() => live.commit(hold));
  useLayoutEffect(() => live.open(), [live]);
  useImperativeHandle(props.ref, () => live.handle, [live]);
  useEffect(() => {
    if (!marked) return;
    const timer = setTimeout(() => mark(undefined), 4000);
    return () => clearTimeout(timer);
  }, [marked]);

  return (
    <Animated.View style={[styles.list, { opacity: visible }]}>
      <ScrollView
        ref={list}
        testID="entries"
        style={styles.list}
        contentContainerStyle={[styles.content, { minHeight: floor }]}
        keyboardShouldPersistTaps="handled"
        // Selecting text moves the focus into it. That is no reason to scroll.
        scrollsChildToFocus={false}
        maintainVisibleContentPosition={{ minIndexForVisible: hold }}
        scrollEventThrottle={16}
        onScroll={live.scrolled}
        onScrollBeginDrag={live.touched}
        onLayout={live.resized}
        onContentSizeChange={live.grown}
      >
        <View style={!rows.length && styles.alone}>{props.head}</View>
        <View style={{ height: above }} />
        {rows.slice(range.first, range.end).map((row, i) => {
          const at = range.first + i;
          const { after } = spacing(row, rows[at + 1]);
          return (
            <Slot
              key={row.key}
              row={row}
              divided={at > 0 && spacing(rows[at - 1], row).divided}
              after={after}
              marked={marked?.key === row.key ? marked.seq : undefined}
              still={still}
              known={live.known}
              onHeight={live.measured}
            />
          );
        })}
        <View style={{ height: below }} />
        <View style={styles.tail} />
      </ScrollView>
    </Animated.View>
  );
}

const Slot = memo(function Slot(props: {
  row: RowModel;
  divided: boolean;
  after: number;
  marked: number | undefined;
  still: boolean;
  known: (key: string) => boolean;
  onHeight: (key: string, height: number) => void;
}) {
  const { row, after, marked } = props;
  const styles = useStyles();
  const [known] = useState(() => props.known(row.key));
  return (
    <View
      style={[styles.row, { paddingBottom: after }]}
      onLayout={(event) =>
        props.onHeight(row.key, event.nativeEvent.layout.height)
      }
    >
      {marked !== undefined && (
        <Highlight key={marked} still={props.still} bottom={after} />
      )}
      <Appear still={known}>
        <ConversationRow row={row} divided={props.divided} />
      </Appear>
    </View>
  );
});

/** Fades out behind the entry that was opened. */
function Highlight(props: { still: boolean; bottom: number }) {
  const styles = useStyles();
  const opacity = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (props.still) return;
    Animated.timing(opacity, {
      toValue: 0,
      duration: 1900,
      easing: Easing.out(Easing.ease),
      useNativeDriver: nativeDriver,
    }).start();
  }, [opacity, props.still]);
  return (
    <Animated.View
      testID="highlight"
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFill,
        styles.highlight,
        props.still && styles.bar,
        { opacity, bottom: props.bottom },
      ]}
    />
  );
}

const useStyles = themed((c) => ({
  list: { flex: 1 },
  content: {
    flexGrow: 1,
    width: "100%",
    maxWidth: column.reading + 2 * side,
    alignSelf: "center",
    paddingHorizontal: side,
  },
  alone: { flexGrow: 1 },
  row: { width: "100%" },
  tail: { height: TAIL },
  highlight: {
    marginHorizontal: -8,
    borderRadius: 8,
    backgroundColor: c.active,
  },
  bar: { borderLeftWidth: 2, borderLeftColor: c.accent },
}));
