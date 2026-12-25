import { useEffect, useLayoutEffect } from "react";
import {
  address,
  home,
  place,
  same,
  type Place,
  type Trail,
} from "../../client/trail.js";

// The browser's own history. Its buttons and gestures work as on any page,
// and an address opens the same place again. Each place is one step, `depth`
// steps after the first one. What covers the screen adds a step to the depth
// of its place. So the way back closes a sheet or a drawer first and does not
// leave the page below it.
type Step = { depth: number; cover?: boolean };
const step = (): Step => history.state ?? { depth: 0 };

let show: ((place: Place) => boolean) | undefined;
/** The depth of the place on the screen. */
let at = step().depth;
/** Whether the page was on the step of something that covers it. */
let above = !!step().cover;
let covered = false;
let close = () => {};
// The page takes back a step that it added. history.back() ends with an event,
// and until then the step is not known.
let returning = false;
/** The address that it started from, which the step below has as well. */
let from = "";
let later: (() => void) | undefined;

function write(how: "pushState" | "replaceState", to: Place, depth: number) {
  at = depth;
  above = false;
  const { pathname, search } = location;
  history[how]({ depth }, "", pathname + search + address(to));
}
/**
 * The place in the address. The usage has none of its own any more. It opens
 * above a place, and nothing may return to its former address.
 */
function read() {
  const to = place(location.hash);
  if (to.usage) write("replaceState", home, at);
  return to;
}
// Before a form to sign in covers it, which adds a step with this address.
let first: Place | undefined = read();
function soon(change: () => void) {
  if (returning) later = change;
  else change();
}
function settle() {
  if (returning || covered === !!step().cover) return;
  if (covered) {
    above = true;
    return history.pushState({ ...step(), cover: true }, "");
  }
  returning = true;
  from = location.hash;
  history.back();
}
window.addEventListener("popstate", () => {
  const { depth, cover } = step();
  // The user can press back while the page takes back its own step. Another
  // place than the one below that step is where such a press led.
  const own = returning;
  // A step without a state is the first one or an address that somebody has
  // typed. The page can also come back to it from its own step.
  const elsewhere =
    depth !== at || (!history.state && !(own && location.hash === from));
  const left = above && !cover;
  returning = false;
  above = !!cover;
  if (elsewhere) at = depth;
  if (own && later) {
    later();
    later = undefined;
  } else if (elsewhere) show?.(read());
  else if (own) {
    // Nothing on the screen changes.
  } else if (covered && !cover) close();
  // Something was closed, and the press came before the page took back its
  // step. So the user means the place before this one.
  else if (left) history.back();
  // The step of something that was closed before leads nowhere, and what was
  // closed now may have covered something else.
  setTimeout(settle);
});

export function trail(draw: (place: Place) => boolean): Trail {
  show = (to) => {
    if (draw(to)) return true;
    // The project is gone.
    write("replaceState", home, at);
    return draw(home);
  };
  return {
    start() {
      const to = first?.usage ? first : read();
      first = undefined;
      return same(to, home) && !to.usage ? undefined : to;
    },
    enter: (_now, next) =>
      soon(() =>
        // A sheet closes as it opens a place, which takes over its step.
        write(step().cover ? "replaceState" : "pushState", next, at + 1),
      ),
    back() {
      if (!at) return false;
      // Something in the page can still be open, such as a form.
      soon(() => history.go(step().cover ? -2 : -1));
      return true;
    },
    returns: () => false,
    clear: () => soon(() => write("replaceState", home, 0)),
    // The browser keeps its steps. `show` replaces one that leads nowhere.
    prune: () => {},
  };
}

export function useCover(over: boolean, dismiss: () => void) {
  useLayoutEffect(() => {
    close = dismiss;
  }, [dismiss]);
  useEffect(() => {
    covered = over;
    // The way back has to close it from its first moment on.
    if (over) return settle();
    // One surface can take the place of another within the same moment.
    const timer = setTimeout(settle);
    return () => clearTimeout(timer);
  }, [over]);
}

/** The listener's policy refuses an icon that is no file. */
function setIcon(waits: boolean) {
  const link = document.querySelector('link[rel="icon"]');
  const file = waits ? "/mark-waiting.svg" : "/mark.svg";
  // The same address again would load it again.
  if (link?.getAttribute("href") !== file) link?.setAttribute("href", file);
}
export function useWindowTitle({
  title,
  waits,
}: {
  title: string;
  waits: boolean;
}) {
  useLayoutEffect(() => {
    document.title = title;
  }, [title]);
  useLayoutEffect(() => setIcon(waits), [waits]);
  // Whoever signs out leaves neither a name nor a number in the tab.
  useLayoutEffect(
    () => () => {
      document.title = "Aeolus";
      setIcon(false);
    },
    [],
  );
}
