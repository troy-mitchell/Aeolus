import type { ComponentType } from "react";
import type { Group, Link, Session } from "../../../client/navigation.js";
import type { Place } from "../../../client/trail.js";

// The keys of the list of projects in a browser. The app has none of them.

/** A group with the rows that show. A folded one has none. */
export type Section = Pick<Group, "key" | "counts"> & { data: Session[] };
/**
 * Moves the focus through the rows, from the console to the settings, while it
 * is on one of them. Mount where the `links` and the `sections` are drawn.
 */
export const useListKeys = (_links: Link[], _sections: Section[]) => {};
/**
 * Carries out the press on a row that leads to a place. If a key has pressed it
 * and the place is open then, the focus leaves the row, so that the next key is
 * for what has opened.
 */
export const useOpening = () => (_to: Place, open: () => void) => open();
/** Draws a cell of that list. */
export const ListCell: ComponentType<any> | undefined = undefined;
