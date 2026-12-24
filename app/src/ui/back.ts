import { useEffect, useRef, useSyncExternalStore } from "react";
import { useSystemBack } from "./platform";
import { store } from "./store";

const stack: { current: () => void }[] = [];
const waits = store(false);
const changed = () => waits.set(stack.length > 0);
const press = () => {
  const top = stack.at(-1);
  top?.current();
  return !!top;
};

/**
 * While `active`, let the system back action run `handler` instead of
 * leaving the app. The handler activated last is asked first, so a sheet
 * closes before the drawer that opened it.
 */
export function useBack(active: boolean, handler: () => void) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (!active) return;
    stack.push(latest);
    changed();
    return () => {
      stack.splice(stack.indexOf(latest), 1);
      changed();
    };
  }, [active]);
}

/** Whether a handler waits for the back action, and how to call it. */
export const useBackHandler = () => ({
  waits: useSyncExternalStore(waits.subscribe, waits.get, waits.get),
  press,
});

/** Mount once, at the root. */
export const useBackAction = () => useSystemBack(press);
