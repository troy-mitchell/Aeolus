import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { AppState } from "react-native";
import { offersLive, unanswered, work } from "../../../client/live.js";
import type { Working } from "../../../client/transcript.js";
import { useActions, useSession } from "../session";
import { useFloating } from "../ui";
import type { ListHandle } from "./ConversationList";
import type { RowModel } from "./ConversationRow";
import { WorkView } from "./RunCardView";

/**
 * What the console is doing with a message, or that a message is on its way
 * which starts a turn. The console's turn changes twice a second
 * and is no part of the session's view, so only this row is drawn again.
 */
export const WorkCard = memo(function WorkCard({ row }: { row: Working }) {
  const { turns } = useActions();
  const read = () => turns.get(row.id);
  const turn = useSyncExternalStore(turns.subscribe, read, read);
  return <WorkView id={row.id} work={work(row, turn)} />;
});

// A browser window beside another one is in sight without the focus.
const appears = (change: () => void) => {
  const events = AppState.addEventListener("change", change);
  return () => events.remove();
};
const apparent = () => AppState.currentState !== "background";

/**
 * Ask the daemon what it does while a WorkCard is on the screen, and never
 * otherwise. Only the console has one, and a project above it stops this.
 * Returns what to call when anything on the screen may have moved.
 */
export function useWatching(
  main: boolean,
  rows: RowModel[],
  list: RefObject<ListHandle | null>,
  leaving: boolean,
) {
  const { turns } = useActions();
  const reachable = useSession((s) => s.online && offersLive(s.state));
  const foreground = useSyncExternalStore(appears, apparent, apparent);
  const below = useFloating();
  const active = reachable && foreground && !leaving && !below;
  const latest = useRef({ rows, active });
  latest.current = { rows, active };
  const look = useCallback(() => {
    const { rows, active } = latest.current;
    if (!main) return;
    turns.watch(
      active &&
        rows.some(
          (row) =>
            row.kind === "work" &&
            unanswered(row.status) &&
            list.current?.exposure(row.key),
        ),
    );
  }, [main, turns, list]);
  useEffect(look, [look, rows, active]);
  useEffect(() => {
    if (main) return () => turns.watch(false);
  }, [main, turns]);
  return look;
}
