import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as Key,
} from "react";
import {
  useWindowDimensions,
  type PressableProps,
  type ScrollViewInstance,
  type TextInputInstance,
  type TextInputProps,
  type ViewProps,
} from "react-native";
import { asked } from "../../../client/keys.js";
import { docked } from "../ui/sizes";
import { useColors } from "../ui/theme";
import type { Keys } from "./ConversationDevice";
import type { Cursor } from "./ConversationVisits";

// react-native-web ignores maintainVisibleContentPosition. Do the same here:
// remember where the held child was in the content and scroll by the
// difference before the browser paints. A list that shows its end keeps it,
// also when the list itself becomes lower above a growing composer.
type Held = {
  index: number;
  child?: Element;
  top: number;
  end: boolean;
  height: number;
};
const held = new WeakMap<HTMLElement, Held>();
const observers = new WeakMap<HTMLElement, ResizeObserver>();

const scroller = (list: ScrollViewInstance) =>
  list.getScrollableNode() as unknown as HTMLElement;
export const offset = (list: ScrollViewInstance): number | undefined =>
  scroller(list).scrollTop;
const top = (node: HTMLElement, child: Element) =>
  child.getBoundingClientRect().top -
  node.firstElementChild!.getBoundingClientRect().top;
/** How far the last child reaches below the list. */
const below = (node: HTMLElement) =>
  node.firstElementChild!.lastElementChild!.getBoundingClientRect().bottom -
  node.getBoundingClientRect().bottom;

function adjust(node: HTMLElement, end = true) {
  const last = held.get(node);
  if (!last?.child?.isConnected) return;
  const moved =
    end && last.end ? below(node) : top(node, last.child) - last.top;
  if (Math.abs(moved) >= 0.5) node.scrollTop += moved;
}
function remember(node: HTMLElement, index: number) {
  const child = node.firstElementChild!.children[index];
  held.set(node, {
    index,
    child,
    top: child ? top(node, child) : 0,
    end: !!child && !child.nextElementSibling && Math.abs(below(node)) <= 1,
    height: node.clientHeight,
  });
}
/**
 * The content keeps its height for a while when a row becomes lower, so its
 * own size does not tell. Watch every child as well.
 */
function observe(node: HTMLElement) {
  for (const child of node.firstElementChild!.children)
    observers.get(node)?.observe(child);
}

export function holdChild(
  list: ScrollViewInstance,
  index: number,
  follows: boolean,
) {
  const node = scroller(list);
  // A render can beat the scroll event too. Once the reader leaves the
  // end, compensate for rows added above, without pulling them back down.
  adjust(node, follows);
  remember(node, index);
  observe(node);
}

// A wheel, the scroll bar and the keys that scroll. A finger drags.
const HANDS = ["wheel", "pointerdown", "keydown"];
const KEYS = /^(Arrow(Up|Down)|Page(Up|Down)|Home|End| )$/;

export function holdAlways(
  list: ScrollViewInstance,
  taken: () => boolean,
  changed: (index: number, height: number) => void,
) {
  const node = scroller(list);
  // The browser would hold a node of its own choice as well.
  node.style.setProperty("overflow-anchor", "none");
  const index = () => held.get(node)?.index ?? 0;
  function scrolled() {
    // The browser itself scrolls while the composer measures its text. Else
    // the reader may have left the end, and letters may have arrived since.
    adjust(node, held.get(node)?.height !== node.clientHeight);
    remember(node, index());
  }
  // Runs after layout and before paint.
  const sizes = new ResizeObserver(() => changed(index(), node.offsetHeight));
  observers.set(node, sizes);
  sizes.observe(node);
  sizes.observe(node.firstElementChild!);
  observe(node);
  node.addEventListener("scroll", scrolled);
  function moves(event: Event) {
    if (event instanceof KeyboardEvent && !KEYS.test(event.key)) return;
    // A press beside all content can only be on the scroll bar.
    if (event.type === "pointerdown" && event.target !== node) return;
    // The browser would finish a smooth scroll in spite of the wheel.
    if (taken()) node.scrollTo({ top: node.scrollTop, behavior: "instant" });
  }
  for (const name of HANDS)
    node.addEventListener(name, moves, { passive: true });
  return () => {
    sizes.disconnect();
    node.removeEventListener("scroll", scrolled);
    for (const name of HANDS) node.removeEventListener(name, moves);
  };
}

// A selection and the search of the browser reach only what is mounted. These
// are the first pages of a conversation. A longer one mounts what is near.
export const complete = 144;
export const selecting = () => !getSelection()!.isCollapsed;

// The text of a button cannot be selected. The arrow above the turn is the
// button for the keyboard and for a screen reader.
export const folded = (_label: string): PressableProps => ({ tabIndex: -1 });

/** A tab that is hidden can be closed without another event. */
export function useAway(leaves: () => void) {
  const latest = useRef(leaves);
  latest.current = leaves;
  useEffect(() => {
    const hidden = () => document.hidden && latest.current();
    const gone = () => latest.current();
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", gone);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", gone);
    };
  }, []);
}

function subscribe(change: () => void) {
  const page = ["visibilitychange", "selectionchange"];
  const frame = ["focus", "blur"];
  for (const name of page) document.addEventListener(name, change);
  for (const name of frame) window.addEventListener(name, change);
  return () => {
    for (const name of page) document.removeEventListener(name, change);
    for (const name of frame) window.removeEventListener(name, change);
  };
}
const attentive = () => !document.hidden && document.hasFocus() && !selecting();
export const useForeground = () => useSyncExternalStore(subscribe, attentive);

// On a touch screen Enter makes a new line, as in the app.
const typing = () => matchMedia("(pointer: coarse)").matches;
export const useKeys = ({
  send,
  shortcut,
}: Keys): Pick<TextInputProps, "onKeyPress"> => ({
  onKeyPress(event) {
    const press = event.nativeEvent as unknown as KeyboardEvent;
    const { key, ctrlKey, metaKey, shiftKey, altKey, isComposing } = press;
    if (isComposing) return;
    if (key === "Enter") {
      if (shiftKey || altKey || (typing() && !ctrlKey && !metaKey)) return;
      event.preventDefault();
      send();
      return;
    }
    const name = asked(press, { typing: true, single: false });
    if (name === "queue" || name === "interrupt") {
      // With a selection these are the browser's own, as all other keys are.
      const field = event.target as unknown as HTMLTextAreaElement;
      if (field.selectionStart !== field.selectionEnd) return;
      if (shortcut(name === "queue" ? "e" : "x")) event.preventDefault();
    }
  },
});
const focus = (field: TextInputInstance | null) =>
  (field as unknown as HTMLElement | null)?.focus({ preventScroll: true });
/** On a touch screen this would open a keyboard that the user has closed. */
export function resume(field: TextInputInstance | null) {
  if (!typing()) focus(field);
}
export function carry(
  field: TextInputInstance | null,
  { focused, selection }: Cursor,
) {
  const node = field as unknown as HTMLTextAreaElement | null;
  if (selection) node?.setSelectionRange(selection.start, selection.end);
  // The other one goes in the same moment and gives the focus back first.
  if (focused) queueMicrotask(() => focus(field));
}

export function useRoom(floating?: boolean) {
  const { width, height } = useWindowDimensions();
  if (floating || width < docked.left) return { above: 16, below: 12 };
  return { above: Math.max(16, Math.min(44, height * 0.052)), below: 28 };
}
export function useFrame() {
  const colors = useColors();
  return { borderColor: colors.ink + "40" };
}

// A finger leaves nothing behind that could rest on a row, and a narrow
// window has no room for more beside the names.
const resting = matchMedia(`(hover: hover) and (min-width: ${docked.left}px)`);
function watch(change: () => void) {
  resting.addEventListener("change", change);
  return () => resting.removeEventListener("change", change);
}
export function useNear() {
  const rests = useSyncExternalStore(watch, () => resting.matches);
  const [near, setNear] = useState(false);
  const [events] = useState(() => {
    const set = (near: boolean) => () => setNear(near);
    return {
      onMouseEnter: set(true),
      onMouseLeave: set(false),
      onFocus: set(true),
      onBlur: set(false),
    } as ViewProps;
  });
  return { near: rests ? near : undefined, events };
}

export function useFirst() {
  const node = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    node.current!.querySelector<HTMLElement>("[tabindex='0']")?.focus();
  }, []);
  return {
    ref: node,
    onKeyDownCapture(event: Key) {
      if (!event.repeat) return;
      event.preventDefault();
      event.stopPropagation();
    },
  } as unknown as ViewProps;
}
