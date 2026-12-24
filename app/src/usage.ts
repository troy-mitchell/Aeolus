import { useEffect, useRef, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { tr } from "../../client/text.js";
import {
  level,
  overview,
  quotaReader,
  type Source,
} from "../../client/usage.js";
import { useActions, useSession, type Actions } from "./session";
import { store } from "./ui";

// One reader for each connection. It outlives the strip and the sheet, which
// can close during a request, and has its last answer when they open again.
function createReader(api: Actions["api"]) {
  const reader = quotaReader({
    read: api,
    changed: () => shown.set(reader.view()),
    after(ms, run) {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  });
  const shown = store(reader.view());
  return { reader, shown };
}
const readers = new WeakMap<object, ReturnType<typeof createReader>>();
function readerOf(connection: object, api: Actions["api"]) {
  const current = readers.get(connection) ?? createReader(api);
  readers.set(connection, current);
  return current;
}

const visible = () => AppState.currentState !== "background";

/**
 * What the architects and the executors have left. While the calling view is
 * there, usage is read again from time to time.
 */
export function useUsage(view: "strip" | "sheet") {
  const { api, toast } = useActions();
  const online = useSession((s) => s.online);
  const connection = useSession((s) => s.connection)!;
  const { reader, shown } = readerOf(connection, api);
  const reading = useSyncExternalStore(shown.subscribe, shown.get, shown.get);
  const { quota, now, answered } = reading;
  const roles = useSession((s) =>
    overview(quota, { state: s.state, online: s.online, now, answered }),
  );
  // Also after an answer without any source. The next one can have some.
  const open = useSession((s) => !!s.state.quotaEnabled);
  useEffect(() => {
    reader.watch({ [view]: open, online, visible: visible() });
  }, [reader, view, open, online]);
  useEffect(() => {
    const events = AppState.addEventListener("change", () =>
      reader.watch({ visible: visible() }),
    );
    return () => {
      events.remove();
      reader.watch({ [view]: false });
    };
  }, [reader, view]);

  const latest = useRef({ online, mounted: true });
  latest.current.online = online;
  useEffect(() => {
    latest.current.mounted = true;
    return () => void (latest.current.mounted = false);
  }, []);
  // For a press. Only a check that somebody asked for tells that it failed.
  // It stays the same, so that a card is only drawn for its own changes.
  const refresh = useRef(async (target: string) => {
    if (!latest.current.online)
      return toast(tr("Offline. Try again after reconnecting."));
    if ((await reader.ask(target)) === false && latest.current.mounted)
      toast(tr("Refresh failed"));
  }).current;
  return { ...reading, roles, refresh };
}

/** A segment for each source, for `Shares`. */
export const segments = (sources: Source[]) =>
  sources.map(({ id, left, state }) => ({
    key: id,
    ratio: left,
    low: level(left) === "low",
    dim: state === "stale",
  }));
