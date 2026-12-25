import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { TextInputInstance, ViewProps } from "react-native";
import {
  around,
  beside,
  head,
  named,
  opens,
  stops,
  type Stop,
} from "../../../client/keys.js";
import type { State } from "../../../client/snapshot.js";
import { useShortcuts, useSought } from "../keys";
import { usePlace } from "../place";
import { useActions, useSession } from "../session";
import { useCovered } from "../ui";
import type { Reading } from "./ConversationKeys";
import { useTurn } from "./RunCard";

export const keyed = (key: string) =>
  ({ dataSet: { row: key } }) as unknown as ViewProps;

/** Frames to wait for a row that is far away, and at most for the list. */
const MOUNTS = 10;
const PATIENCE = 120;

type Now = Reading & {
  subject: string;
  state: () => State;
  peek: (subject: string, entry?: string) => void;
  open: ReturnType<typeof useTurn>;
};

const box = (node: Element) => node.getBoundingClientRect();
const focus = (node: HTMLElement) =>
  node.focus({ preventScroll: true, focusVisible: true });

/**
 * One mounted conversation. The row that a key has reached takes the focus
 * itself and has a name as long as it is marked. Nobody else can reach it: the
 * tab key passes it, and a press with a mouse ends the mark.
 */
function reader(now: RefObject<Now>) {
  const root: RefObject<HTMLElement | null> = { current: null };
  let marked: HTMLElement | undefined;
  /** Whether it had the focus before the rows were drawn again. */
  let had = false;
  /** Where a key leads, until the list stands still there with the focus. */
  let goal:
    | { key: string; then?: () => void; rests: number; tries: number }
    | undefined;
  /** The rows that a fold is about to change. */
  let folding: Reading["rows"] | undefined;
  /** A step to make once these rows have changed: by a fold or a new page. */
  let waiting: { rows: Reading["rows"]; forward: boolean } | undefined;
  /** Since the last step nothing was painted yet. */
  let moving = false;
  /** What had the focus when the last key came. */
  let from: Element | null = null;
  let frame: number | undefined;

  const next = (run: () => void) => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(run);
  };
  const index = (key: string | undefined) =>
    key === undefined
      ? -1
      : now.current.rows.findIndex((row) => row.key === key);
  const find = (key: string) =>
    root.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(key)}"]`);
  const focused = () => {
    const row = document.activeElement?.closest<HTMLElement>("[data-row]");
    return row && root.current?.contains(row) ? row.dataset.row : undefined;
  };
  /** Since then the user went on elsewhere, such as to the composer. */
  const left = () => {
    const { activeElement: at, body } = document;
    return at !== from && at !== body && focused() === undefined;
  };
  const key =
    <Rest extends unknown[]>(run: (...rest: Rest) => boolean) =>
    (...rest: Rest) => {
      from = document.activeElement;
      return run(...rest);
    };

  function mark(node: HTMLElement, { at, lines }: Stop) {
    const { rows, state } = now.current;
    const before = marked;
    marked = node;
    node.dataset.stop = String(lines);
    node.setAttribute("role", "group");
    node.setAttribute("aria-label", named(state(), rows[at]));
    if (before === node) return;
    node.tabIndex = -1;
    if (before) unmark(before);
  }
  function unmark(node: HTMLElement) {
    delete node.dataset.stop;
    for (const name of ["role", "aria-label", "tabindex"])
      node.removeAttribute(name);
  }
  function clear() {
    goal = folding = waiting = undefined;
    moving = false;
    const node = marked;
    marked = undefined;
    if (!node) return;
    unmark(node);
    if (document.activeElement === node) node.blur();
  }

  /**
   * The daemon's entry takes the place of a message on its way, in a row of its
   * own. The mark goes there, and the focus with it.
   */
  function follow() {
    const { rows } = now.current;
    const { row: key } = marked!.dataset;
    const at = rows.findIndex((row) => "stands" in row && row.stands === key);
    const stop = at < 0 ? undefined : around(stops(rows), at);
    const node = stop && find(stop.key);
    if (!node) return;
    if (goal?.key === key) goal!.key = stop.key;
    mark(node, stop);
    if (had && document.activeElement === document.body) focus(node);
  }

  /** The row that has the focus, or that is about to have it. */
  function here() {
    const key = goal?.key ?? focused();
    const at = index(key);
    // The reader can have scrolled away from it.
    if (at >= 0 && (goal || now.current.list.current?.exposure(key!)))
      return at;
  }
  /** The row at the upper edge. */
  function edge() {
    const spot = now.current.list.current?.spot(() => true);
    if (!spot) return;
    return { at: index(spot.id), offset: spot.offset, end: spot.end };
  }
  /**
   * Whether the list can go no further. One that follows its end can still be
   * some points above it.
   */
  function ended() {
    const list = root.current?.querySelector('[data-testid="entries"]');
    if (!list) return false;
    return list.scrollHeight - list.clientHeight - list.scrollTop <= 1;
  }
  /** Whether a row begins on the screen, as far as the upper edge goes. */
  function begins(key: string) {
    const node = find(key);
    const list = node?.closest('[data-testid="entries"]');
    return !!node && !!list && box(node).top >= box(list).top - 1;
  }

  /** Focus the goal if it is mounted. */
  function reach() {
    const { rows } = now.current;
    const at = index(goal!.key);
    const stop = at < 0 ? undefined : around(stops(rows), at);
    if (!stop) return false;
    const node = find(stop.key);
    if (!node) return false;
    mark(node, stop);
    if (document.activeElement !== node) focus(node);
    return true;
  }
  /** `move` brings the row to the upper edge. Otherwise it stays in place. */
  function go(key: string, move: boolean, then?: () => void) {
    goal = { key, then, rests: 0, tries: 0 };
    moving = true;
    // In the same frame as the movement if it is there already.
    reach();
    if (move) now.current.list.current!.to(key);
    settle();
  }
  function settle() {
    if (!goal) return;
    if (!left()) {
      const there = reach();
      const steady = !!now.current.list.current?.steady();
      if (steady) goal.rests++;
      const waits = !steady || (!there && goal.rests < MOUNTS);
      if (waits && goal.tries++ < PATIENCE) return next(settle);
    }
    const { then } = goal;
    goal = undefined;
    then?.();
    // Once this was painted.
    next(() => next(() => (moving = false)));
  }

  function step(forward: boolean) {
    const { rows, earlier } = now.current;
    if (folding === rows) {
      waiting = { rows, forward };
      return true;
    }
    const at = here();
    const from = at === undefined ? edge() : { at };
    if (!from) return false;
    const to = beside(stops(rows), from, forward);
    if (to) {
      go(to.key, !(ended() && begins(to.key)));
      return true;
    }
    if (forward || !earlier) return false;
    waiting = { rows, forward };
    moving = true;
    earlier();
    return true;
  }
  function turn() {
    // A second press before the first one was carried out takes it back.
    if (goal?.then) {
      goal.then = folding = waiting = undefined;
      return true;
    }
    const { rows, fold } = now.current;
    const row = head(rows, here() ?? edge()?.at ?? -1);
    if (!row) return false;
    folding = rows;
    // What folds is above the reader if its beginning is. Go there first.
    go(row.key, !begins(row.key), () => fold(row));
    return true;
  }
  function open() {
    const { fold, open, peek, rows, subject } = now.current;
    if (!marked || document.activeElement !== marked) return false;
    const to = opens(subject, rows, index(marked.dataset.row));
    if (to?.place) peek(to.place.id, to.place.entry);
    else if (to?.turn) open(to.turn);
    else if (to?.unfold) fold(to.unfold);
    return !!to;
  }

  return {
    root,
    does: {
      next: key((repeat: boolean) => (repeat && moving) || step(true)),
      previous: key((repeat: boolean) => (repeat && moving) || step(false)),
      fold: key(turn),
      open,
    },
    look: () => void (had = !!marked && document.activeElement === marked),
    /** After every drawing. */
    drawn() {
      const { rows } = now.current;
      if (waiting && waiting.rows !== rows) {
        const { forward } = waiting;
        waiting = undefined;
        moving = false;
        if (!left()) step(forward);
      }
      if (!marked) return;
      if (!marked.isConnected) return follow();
      const at = index(marked.dataset.row);
      const stop = at < 0 ? undefined : around(stops(rows), at);
      if (stop?.at === at) mark(marked, stop);
    },
    listen() {
      const press = ({ target }: Event) => {
        if (root.current?.contains(target as Node)) clear();
      };
      window.addEventListener("pointerdown", press, true);
      return () => {
        window.removeEventListener("pointerdown", press, true);
        goal = undefined;
        if (frame !== undefined) cancelAnimationFrame(frame);
      };
    },
  };
}

/** Below a drawer, and while another place takes over, no key counts. */
function useReached() {
  const drawer = useSession((s) => !!s.drawer);
  return !usePlace().leaving && !drawer;
}

export function useReadingKeys(reading: Reading): ViewProps {
  const { subject } = usePlace();
  const { peek, state } = useActions();
  const open = useTurn(subject);
  const now = useRef<Now>(undefined!);
  now.current = { ...reading, subject, peek, state, open };
  const [own] = useState(() => reader(now));
  own.look();
  useShortcuts(own.does, useReached());
  useLayoutEffect(own.drawn);
  useLayoutEffect(own.listen, [own]);
  return { ref: own.root, dataSet: { reader: "" } } as unknown as ViewProps;
}

/** The message counts while it is still in sight. */
export function returnFocus(within: ParentNode = document) {
  const row = within.querySelector<HTMLElement>("[data-reader] [data-stop]");
  const list = row?.closest('[data-testid="entries"]');
  const seen =
    !!list &&
    box(row!).bottom > box(list).top &&
    box(row!).top < box(list).bottom;
  if (seen) focus(row!);
  else (document.activeElement as HTMLElement | null)?.blur();
  return true;
}

export function useWritingKeys(field: RefObject<TextInputInstance | null>) {
  const node = () => field.current as unknown as HTMLTextAreaElement | null;
  const reached = useReached();
  const covered = useCovered();
  function write() {
    node()?.focus({ preventScroll: true });
    return document.activeElement === node();
  }
  useShortcuts(
    {
      write,
      leave() {
        const at = node();
        if (!at || document.activeElement !== at) return false;
        if (at.selectionStart !== at.selectionEnd) return false;
        return returnFocus(at.closest("[data-reader]") ?? undefined);
      },
    },
    reached,
  );
  useSought("draft", covered || !reached, write);
}
