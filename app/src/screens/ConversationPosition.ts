import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { lasting, LINE, opening } from "../../../client/position.js";
import type { transcript } from "../../../client/transcript.js";
import { useActions } from "../session";
import { useAway } from "./ConversationDevice";
import type { ListHandle } from "./ConversationList";
import type { RowModel } from "./ConversationRow";
import type { Handed } from "./ConversationVisits";

/** How long the list has to stand still before its place is written down. */
const REST = 300;

/** A row that a position can name. */
const named = (row: RowModel) => row.kind === "message" && lasting(row.entry);

/**
 * Where a conversation opens: `start`, or the end without it. `first` is the
 * first new message then, and `reader` what was seen before. One that was
 * `handed` over continues where the floating one stands.
 */
export function useOpening(
  subject: string,
  pages: ReturnType<typeof transcript>,
  handed?: Handed,
) {
  const { state, places } = useActions();
  const [opened] = useState(() => {
    if (handed) return handed;
    const now = state();
    const left = places()?.get(subject);
    const { at, last, line, first } = opening(now, subject, left);
    // Page back before the rows are drawn.
    if (line) pages.reach(now, subject, line, true);
    const key =
      at &&
      (at.id === LINE
        ? LINE
        : pages.reach(now, subject, at.id, at.id !== left?.id));
    const { offset = 0, part } = key === at?.id ? { ...at } : {};
    return {
      start: key ? { key, offset, part } : undefined,
      first,
      reader: { last, line, seen: new Set<string>() },
    };
  });
  return opened;
}

/**
 * Follows the reader through a visit. Call `seen` when the list stands still
 * in front of the user and `moved` whenever anything on it moves. The place is
 * written down after that, on leaving and before the app can end.
 */
export function usePosition(
  subject: string,
  visit: { replaced: boolean },
  list: RefObject<ListHandle | null>,
  now: {
    rows: RowModel[];
    news: { id: string; row: string }[];
    last?: string;
    /** Whether the list follows its end. */
    end: boolean;
  },
  onSeen: (ids: string[]) => void,
) {
  const { places } = useActions();
  const latest = useRef(now);
  const written = useRef("");
  const rest = useRef<ReturnType<typeof setTimeout>>(undefined);
  useLayoutEffect(() => {
    latest.current = now;
  });

  const seen = useCallback(() => {
    const { rows, news, end } = latest.current;
    if (!news.length) return;
    // At the end nothing is left below. Further up it is what begins on the
    // screen, and what the reader has passed.
    const last = end ? rows.length : list.current!.reached();
    const index = new Map(rows.map(({ key }, i) => [key, i]));
    const found = news.filter(({ row }) => index.get(row)! <= last);
    if (found.length) onSeen(found.map(({ id }) => id));
  }, [list, onSeen]);

  const write = useCallback(() => {
    clearTimeout(rest.current);
    const { last } = latest.current;
    const spot = list.current?.spot(named);
    // The one that took over writes from now on.
    if (!spot || !last || visit.replaced) return;
    const place = { ...spot, last };
    written.current = JSON.stringify(place);
    // Whoever signed out leaves nothing behind.
    places()?.set(subject, place);
  }, [list, subject, places, visit]);
  const moved = useCallback(() => {
    clearTimeout(rest.current);
    rest.current = setTimeout(() => {
      const { last } = latest.current;
      const spot = list.current?.steady() && list.current.spot(named);
      if (spot && written.current !== JSON.stringify({ ...spot, last }))
        write();
    }, REST);
  }, [list, write]);
  useAway(write);
  useLayoutEffect(() => write, [write]);
  useEffect(() => () => clearTimeout(rest.current), []);
  return { seen, moved };
}
