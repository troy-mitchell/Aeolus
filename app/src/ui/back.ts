import { useEffect, useRef } from "react";
import { useSystemBack } from "./platform";

const stack: { current: () => void }[] = [];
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
    return () => void stack.splice(stack.indexOf(latest), 1);
  }, [active]);
}

/** Mount once, at the root. */
export const useBackAction = () => useSystemBack(press);
