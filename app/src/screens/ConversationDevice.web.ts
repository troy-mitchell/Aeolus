import { useSyncExternalStore } from "react";
import type { ScrollViewInstance, TextInputProps } from "react-native";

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

function adjust(node: HTMLElement) {
  const last = held.get(node);
  if (!last?.child?.isConnected) return;
  const moved = last.end ? below(node) : top(node, last.child) - last.top;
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

export function holdChild(list: ScrollViewInstance, index: number) {
  const node = scroller(list);
  adjust(node);
  remember(node, index);
}

export function holdAlways(list: ScrollViewInstance) {
  const node = scroller(list);
  // The browser would hold a node of its own choice as well.
  node.style.setProperty("overflow-anchor", "none");
  const again = () => remember(node, held.get(node)?.index ?? 0);
  function scrolled() {
    // The browser itself scrolls while the composer measures its text.
    if (held.get(node)?.height !== node.clientHeight) adjust(node);
    again();
  }
  // Runs after layout and before paint.
  const sizes = new ResizeObserver(() => {
    adjust(node);
    again();
  });
  sizes.observe(node);
  sizes.observe(node.firstElementChild!);
  node.addEventListener("scroll", scrolled);
  return () => {
    sizes.disconnect();
    node.removeEventListener("scroll", scrolled);
  };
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
const attentive = () =>
  !document.hidden && document.hasFocus() && getSelection()!.isCollapsed;
export const useForeground = () => useSyncExternalStore(subscribe, attentive);

export const useSendKey = (
  send: () => void,
): Pick<TextInputProps, "onKeyPress"> => ({
  onKeyPress(event) {
    const { key, ctrlKey, metaKey, isComposing } =
      event.nativeEvent as unknown as KeyboardEvent;
    if (key !== "Enter" || !(ctrlKey || metaKey) || isComposing) return;
    event.preventDefault();
    send();
  },
});
