import {
  createElement,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { View, type ViewProps } from "react-native";
import { heirs, neighbor, type Listed } from "../../../client/keys.js";
import type { Link } from "../../../client/navigation.js";
import { same, type Place } from "../../../client/trail.js";
import { seek, useShortcuts, useSought } from "../keys";
import { useActions, useSession } from "../session";
import { useBackHandler, useCovered } from "../ui";
import { useHeirs } from "../ui/platform";
import { returnFocus } from "./ConversationKeys";
import type { Section } from "./NavigatorKeys";

/** Frames to wait for a row that is not drawn yet. */
const PATIENCE = 60;

/**
 * Whether the focus came with a frame. A mouse leaves it on the row that it
 * has pressed, where nobody sees it. The keys belong to what the press has
 * opened then. A browser can draw the frame at the next key, so ask before.
 */
let seen = false;
document.addEventListener("focusin", ({ target }) => {
  seen = (target as Element).matches(":focus-visible");
});

const panel = () => document.getElementById("panel-left");
const find = (id: string) =>
  panel()?.querySelector<HTMLElement>(`[data-testid="${CSS.escape(id)}"]`);

/** The row that has the focus where it can be seen. */
function held() {
  const { activeElement } = document;
  if (!seen || !panel()?.contains(activeElement)) return;
  return activeElement as HTMLElement;
}

/** Focus a row and scroll no further than it needs. */
function take(row: HTMLElement) {
  // It can have the focus of a mouse already, which has no frame.
  if (!seen && row === document.activeElement) row.blur();
  // A drawer is still on its way in. The page must not scroll to it.
  row.focus({ preventScroll: true, focusVisible: true });
  reveal(row);
}
function reveal(row: Element) {
  const list = row.closest('[data-testid="project-list"]');
  if (!list) return;
  const [at, room] = [row, list].map((node) => node.getBoundingClientRect());
  if (at.top < room.top) list.scrollTop += at.top - room.top;
  else if (at.bottom > room.bottom) list.scrollTop += at.bottom - room.bottom;
}

/**
 * The list keeps the row that has the focus, however far the reader scrolls. It
 * asks for the capture phase, which react-native-web leaves out.
 */
export const ListCell = ({
  onFocusCapture,
  ...props
}: ViewProps & { onFocusCapture?: ViewProps["onFocus"] }) =>
  createElement(View, { ...props, onFocus: onFocusCapture });

function mover(
  rows: RefObject<Listed[]>,
  /** The row of the open place, which a deleted one does not have. */
  open: RefObject<string | undefined>,
) {
  /** Where the keys lead, until the list has drawn it. */
  let goal: string | undefined;
  let tries = 0;
  /** How many rows are left to the goal. */
  let far = Infinity;
  /** Since the last step nothing was painted yet. */
  let moving = false;

  function here() {
    const id = held()?.dataset.testid;
    return rows.current.find((row) => row.id === id)?.id;
  }
  /**
   * The list draws only what is near. Show the row that is the nearest to the
   * goal, and the list draws the next ones.
   */
  function approach() {
    const at = new Map(rows.current.map(({ id }, i) => [id, i]));
    const to = at.get(goal!) ?? NaN;
    const [near] = [
      ...panel()!.querySelectorAll<HTMLElement>(
        '[data-testid="project-list"] button',
      ),
    ]
      .map((node) => ({
        node,
        left: Math.abs((at.get(node.dataset.testid!) ?? NaN) - to),
      }))
      .filter(({ left }) => left >= 0)
      .sort((a, b) => a.left - b.left);
    if (!near) return;
    reveal(near.node);
    if (near.left < far) tries = 0;
    far = Math.min(far, near.left);
  }
  function reach() {
    const row = here() && goal !== undefined ? find(goal) : undefined;
    if (!row && here() && tries++ < PATIENCE) {
      approach();
      requestAnimationFrame(reach);
      return;
    }
    goal = undefined;
    if (row) take(row);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => (moving = goal !== undefined)),
    );
  }
  function go(to: string) {
    const waits = goal !== undefined;
    goal = to;
    tries = 0;
    far = Infinity;
    moving = true;
    if (!waits) reach();
    return true;
  }
  function step(forward: boolean, repeat: boolean) {
    if (repeat && moving) return true;
    const to = neighbor(rows.current, goal ?? here(), forward);
    return !!to && go(to);
  }
  /** Go to the open place, and stand on the first row until it is drawn. */
  function claim() {
    const id = open.current;
    const row = (id && find(id)) || find("main-link");
    if (row) take(row);
    if (!row || document.activeElement !== row) return false;
    return !id || row.dataset.testid === id || go(id);
  }
  return {
    here,
    claim,
    next: (repeat: boolean) => step(true, repeat),
    previous: (repeat: boolean) => step(false, repeat),
  };
}

export function useOpening() {
  const { place } = useActions();
  const single = useSession((s) => s.preferences.keys);
  return (to: Place, open: () => void) => {
    const from = place();
    const row = held();
    open();
    // A project can float above the place, and it can be gone. Without the
    // single keys the tab key is the way on, and it goes on from the row.
    if (!single || !row || !same(place(), to)) return;
    if (same(from, to)) returnFocus();
    // The page still shows the messages of the place before.
    else row.blur();
  };
}

export function useListKeys(links: Link[], sections: Section[]) {
  const { drawer } = useActions();
  const covers = useSession((s) => s.drawer === "left");
  const page = useSession((s) => s.page);
  const chat = page === "chat";
  const { waits } = useBackHandler();
  const rows = useMemo<Listed[]>(() => {
    const [main, ...others] = links.map(({ key }) => ({ id: key + "-link" }));
    const projects = sections.flatMap(({ key, counts, data }) => [
      // The other headings are no buttons.
      ...(["inbox", "archived"].includes(key) ? [{ id: "group-" + key }] : []),
      ...(counts ?? []).map(({ key }) => ({ id: "summary-" + key })),
      ...data.flatMap(({ key, open, shortcut }) => {
        const row = { id: key, project: open.id };
        return shortcut ? [row, { id: shortcut.key, project: open.id }] : [row];
      }),
    ]);
    // Console stays the first keyboard stop, even when its button is
    // in the dock. The other dock actions have their own Tab stops.
    return [main, ...projects, ...others];
  }, [links, sections]);
  const link = links.find(({ current }) => current);
  const open = link
    ? link.key + "-link"
    : page === "inbox"
      ? "group-inbox"
      : sections.flatMap(({ data }) => data).find(({ current }) => current)
          ?.key;
  const at = useRef(open);
  const drawn = useRef(rows);
  useHeirs((id) => heirs(drawn.current, rows, id));
  useLayoutEffect(() => {
    drawn.current = rows;
    at.current = open;
  });
  const [{ here, claim, ...moves }] = useState(() => mover(drawn, at));
  useShortcuts(
    {
      ...moves,
      // Beside the list the composer answers itself.
      write() {
        if (!covers || !chat || !here()) return false;
        seek("draft");
        drawer(undefined);
        return true;
      },
      // Whatever closes with this key comes first, as a drawer does.
      leave: () => !waits && chat && returnFocus(),
    },
    true,
    () => !!here(),
  );
  useSought("projects", useCovered(), claim);
}
