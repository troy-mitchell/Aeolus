import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { receipts } from "../../../client/reading.js";
import { read as markRead } from "../../../client/transcript.js";
import { useActions, useSession } from "../session";
import { useCovered } from "../ui";
import { useForeground } from "./ConversationDevice";
import type { ListHandle } from "./ConversationList";
import type { RowModel } from "./ConversationRow";

/**
 * Mark replies as read once the rules of client/reading.js say so, and call
 * `seen` whenever the list stands still in front of the user. Returns
 * what to call when anything on screen may have changed. Nothing counts
 * while the app is away or offline, below a sheet or a drawer, or once
 * another place takes over.
 */
export function useReading(
  reads: ReturnType<typeof receipts>,
  rows: RowModel[],
  list: RefObject<ListHandle | null>,
  leaving: boolean,
  seen: () => void,
) {
  const { state, submit } = useActions();
  const inbox = useSession((s) => s.state.inbox);
  const online = useSession((s) => s.online);
  const drawer = useSession((s) => !!s.drawer);
  const covered = useCovered();
  const foreground = useForeground();
  const visible = online && foreground && !covered && !drawer && !leaving;

  const latest = useRef({ rows, visible });
  latest.current = { rows, visible };
  const frame = useRef<number>(undefined);
  const pause = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Scrolling, layout and snapshots can all arrive within one frame.
  const observe = useCallback(() => {
    frame.current ??= requestAnimationFrame(measure);
    async function acknowledge(id: string) {
      const { path, body } = markRead(id);
      // The user asked for nothing, so a failure is nothing to tell.
      if (!(await submit(path, body, () => {}))) reads.failed(id);
    }
    function measure() {
      frame.current = undefined;
      clearTimeout(pause.current);
      const { rows, visible } = latest.current;
      // The list calls again once it is in place.
      if (!visible || !list.current?.steady()) return;
      seen();
      const entries = new Map(
        rows.flatMap((row) =>
          row.kind === "message" ? [[row.key, row.entry]] : [],
        ),
      );
      const exposures = reads
        .targets(state(), (id) => entries.get(id))
        .flatMap((id) => list.current?.exposure(id) ?? []);
      const { read, wait } = reads.observe(exposures, true, performance.now());
      for (const id of read) void acknowledge(id);
      if (wait !== undefined) pause.current = setTimeout(observe, wait);
    }
  }, [reads, list, seen, state, submit]);

  useEffect(() => {
    if (visible) return observe();
    // The app may draw no other frame.
    clearTimeout(pause.current);
    reads.observe([], false);
  }, [observe, reads, rows, inbox, visible]);
  useEffect(
    () => () => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
      clearTimeout(pause.current);
    },
    [],
  );
  return observe;
}
