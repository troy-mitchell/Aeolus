import {
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import type { TextInputProps } from "react-native";
import { asked, shortcut, type Name } from "../../client/keys.js";
import type { Does, Sought } from "./keys";
import { useSession } from "./session";
import { store, useCovered } from "./ui";

type Layer = {
  current: {
    does: Does;
    active: boolean;
    single: boolean;
    listed?: () => boolean;
  };
};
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
    sought = undefined;
  } else if (taken !== code) return;
  // Something in the browser was faster, such as an extension.
  if (event.defaultPrevented) return;
  const all = [...layers].map(({ current }) => current);
  const list = all.find(({ active, listed }) => active && listed?.());
  const others = all.filter((layer) => layer !== list);
  const answered = [...(list ? [list] : []), ...others].some((layer) => {
    const { does, active, single } = layer;
    const listed = layer === list;
    const name = active ? asked(event, { typing, single, listed }) : undefined;
    if (!name || (repeat && !moves.includes(name))) return false;
    // At its end a list does nothing. That is no reason to move elsewhere.
    if (list && !listed && moves.includes(name)) return false;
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

export function useShortcuts(
  does: Does,
  active = true,
  listed?: () => boolean,
) {
  const single = useSingle();
  const covered = useCovered();
  const now = { does, active: active && !covered, single, listed };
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

const takers = new Map<Sought, () => boolean>();
/** Another key ends it. */
let sought: Sought | undefined;
export function seek(part: Sought) {
  sought = takers.get(part)?.() ? undefined : part;
}
export function useSought(part: Sought, covered: boolean, take: () => boolean) {
  // Also runs when a panel appears that was hidden.
  useLayoutEffect(() => {
    if (covered) return;
    takers.set(part, take);
    if (sought === part) seek(part);
    return () => {
      if (takers.get(part) === take) takers.delete(part);
    };
  }, [covered]);
}
