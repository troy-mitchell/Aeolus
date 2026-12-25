import {
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import type { TextInputProps } from "react-native";
import { asked, shortcut, type Name } from "../../client/keys.js";
import type { Does } from "./keys";
import { useSession } from "./session";
import { store, useCovered } from "./ui";

type Layer = { current: { does: Does; active: boolean; single: boolean } };
const layers = new Set<Layer>();

const fields = "input, textarea, select, [contenteditable]";
/** Whose repetition means more of the same. */
const moves = ["next", "previous"];
/**
 * The key that something here has answered, for as long as it is held down. It
 * goes on in what has opened or got the focus by then, where nobody meant it.
 */
let taken: string | undefined;

const pointer = matchMedia("(pointer: fine)");
const hardware = store(pointer.matches);
pointer.addEventListener("change", () => {
  if (pointer.matches) hardware.set(true);
});

function pressed(event: KeyboardEvent) {
  const { target, repeat } = event;
  const code = event.code || event.key;
  const typing = target instanceof Element && !!target.closest(fields);
  // The keyboard of a touch screen is there only for a field.
  if (!typing && event.key !== "Unidentified") hardware.set(true);
  if (!repeat) {
    taken = undefined;
    sought = false;
  } else if (taken !== code) return;
  // Something in the browser was faster, such as an extension.
  if (event.defaultPrevented) return;
  const answered = [...layers].some(({ current }) => {
    const { does, active, single } = current;
    const name = active ? asked(event, { typing, single }) : undefined;
    if (!name || (repeat && !moves.includes(name))) return false;
    return !!does[name]?.(repeat);
  });
  if (!answered && !repeat) return;
  taken = code;
  event.preventDefault();
  event.stopPropagation();
}
// Before a field, which keeps its keys to itself, and before the way back that
// Escape is elsewhere.
window.addEventListener("keydown", pressed, true);

const useSingle = () => useSession((s) => s.preferences.keys);

export function useShortcuts(does: Does, active = true) {
  const single = useSingle();
  const covered = useCovered();
  const now = { does, active: active && !covered, single };
  const latest = useRef(now);
  latest.current = now;
  useEffect(() => {
    layers.add(latest);
    return () => void layers.delete(latest);
  }, []);
}

export const useHardware = () =>
  useSyncExternalStore(hardware.subscribe, hardware.get, hardware.get);

export function useHint(name: Name) {
  const key = shortcut(name, useSingle());
  return useHardware() ? key : undefined;
}

export const submitKey = (
  send: () => void,
): Pick<TextInputProps, "onKeyPress"> => ({
  onKeyPress(event) {
    const press = event.nativeEvent as unknown as KeyboardEvent;
    if (asked(press, { typing: true, single: true }) !== "answer") return;
    event.preventDefault();
    if (!press.repeat) send();
  },
});

let sought = false;
/** The row of the open place, which every page has except for a deleted one. */
function claim() {
  const panel = document.getElementById("panel-left");
  const row =
    panel?.querySelector<HTMLElement>('[aria-current="page"]') ??
    panel?.querySelector<HTMLElement>('[data-testid="main-link"]');
  if (!row) return;
  // A drawer is still on its way in. The page must not scroll to it.
  row.focus({ preventScroll: true, focusVisible: true });
  if (document.activeElement !== row) return;
  sought = false;
  const list = row.closest('[data-testid="project-list"]');
  if (!list) return;
  const [at, room] = [row, list].map((node) => node.getBoundingClientRect());
  if (at.top < room.top) list.scrollTop += at.top - room.top;
  else if (at.bottom > room.bottom) list.scrollTop += at.bottom - room.bottom;
}
export function seek() {
  sought = true;
  claim();
}
export function useSought(covered: boolean) {
  // Also runs when a panel appears that was hidden.
  useLayoutEffect(() => {
    if (sought && !covered) claim();
  }, [covered]);
}
