import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent as Key,
  type MouseEvent,
} from "react";
import type {
  GestureResponderEvent,
  PressableProps,
  TextProps,
  TextStyle,
  ViewProps,
} from "react-native";

export const nativeDriver = false;

// The page loads both faces. The system's fonts cover other scripts.
export const sans: TextStyle = { fontFamily: "Geist, System" };
export const mono = '"Geist Mono", ui-monospace, Menlo, Consolas, monospace';

// react-native-web passes these to the page. React Native's types omit them.
export const unwrapped = { whiteSpace: "pre" } as TextStyle;
export const flowing = { whiteSpace: "normal" } as TextStyle;
export const growing = { fieldSizing: "content" } as TextStyle;
export const field = { outlineStyle: "none" } as unknown as TextStyle;

export const link = (href: string) =>
  ({
    href,
    hrefAttrs: { target: "_blank", rel: "noopener noreferrer" },
  }) as TextProps;

export const touched = (event: GestureResponderEvent) =>
  !(event.nativeEvent as unknown as Event).type.startsWith("mouse");

export function useTip(text?: string) {
  const node = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (text) node.current!.title = text;
    else node.current!.removeAttribute("title");
  }, [text]);
  return { ref: node };
}

// react-native-web answers the space bar only for a button. The page would
// scroll instead.
const choices = ["checkbox", "radio", "switch", "tab"];
const keys = {
  onKeyDown(event: Key<HTMLElement>) {
    const { currentTarget: node, target } = event;
    if (event.key !== " " || target !== node) return;
    if (!choices.includes(node.getAttribute("role")!)) return;
    event.preventDefault();
    if (!event.repeat) node.click();
  },
} as unknown as PressableProps;
// The browser takes the focus from a button that is disabled, for example
// while it is busy. It gets it back unless something else has it by then.
// React holds its own events back while it changes the page.
let waiting: HTMLElement | undefined;
document.addEventListener("focusout", ({ target }) => {
  if ((target as HTMLButtonElement).disabled) waiting = target as HTMLElement;
});
const unfocused = () =>
  !document.activeElement || document.activeElement === document.body;
function focus(node: HTMLElement) {
  node.focus({ preventScroll: true });
  waiting = document.activeElement === node ? undefined : node;
}
export function usePress(tip?: string, disabled = false) {
  const { ref } = useTip(tip);
  useLayoutEffect(() => {
    if (!disabled && waiting === ref.current && unfocused())
      focus(ref.current!);
  }, [disabled]);
  return { ...keys, ref };
}

export const cut = {
  onMouseEnter({ currentTarget: node }: MouseEvent<HTMLElement>) {
    node.removeAttribute("title");
    const hidden =
      node.scrollWidth > node.clientWidth ||
      node.scrollHeight > node.clientHeight + 1;
    // A control around it says more.
    if (hidden && !node.closest("[title]")) node.title = node.innerText;
  },
} as TextProps;

export const tabKeys = {
  onKeyDown(event: Key<HTMLElement>) {
    const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[
      event.key
    ];
    const all = [
      ...event.currentTarget.querySelectorAll<HTMLElement>(
        "[role=tab], [role=radio]",
      ),
    ];
    const at = all.indexOf(event.target as HTMLElement);
    if (!step || at < 0) return;
    event.preventDefault();
    const next = all[(at + step + all.length) % all.length];
    next.focus();
    // A press on the answer that is chosen would take it back.
    if (next.ariaChecked !== "true") next.click();
  },
} as unknown as ViewProps;

// Escape closes too, so the tab key can pass it by.
export const veil: PressableProps = { tabIndex: -1 };

const focusable = "input, textarea, a[href], [tabindex='0']";
export function useSurface(covered: boolean, above = false) {
  const node = useRef<HTMLElement>(null);
  const last = useRef<HTMLElement>(undefined);
  useLayoutEffect(() => {
    if (covered) return;
    const surface = node.current!;
    const remember = (event: FocusEvent) => {
      last.current = event.target as HTMLElement;
    };
    surface.addEventListener("focusin", remember);
    // Nothing has the focus any more, or only something covered has it.
    if (unfocused() || document.activeElement!.closest("[inert]")) {
      const first = above && surface.querySelector<HTMLElement>(focusable);
      const next = last.current ?? (first || undefined);
      if (next) focus(next);
    }
    return () => surface.removeEventListener("focusin", remember);
  }, [covered]);
  return { ref: node, inert: covered } as unknown as ViewProps;
}

export const dialog = (title: string): ViewProps => ({
  role: "dialog",
  "aria-modal": true,
  "aria-label": title,
});

export function useSystemBack(back: () => boolean) {
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && back())
        event.preventDefault();
    };
    // Fields keep their key events to themselves. Look at them first.
    document.addEventListener("keydown", press, true);
    return () => document.removeEventListener("keydown", press, true);
  }, [back]);
}
