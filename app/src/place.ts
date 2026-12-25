import { createContext, useContext } from "react";
import { home, type Place } from "../../client/trail.js";
import type { View } from "./session";

/**
 * The place that a screen belongs to. The session already names the next one
 * while the screen of the last one leaves, so a screen reads this instead.
 */
export type Shown = Place &
  Pick<View, "entry"> & {
    /** The next place is about to take over. */
    leaving: boolean;
    /** The user came back to it, so it continues where they left it. */
    returned: boolean;
    /** It floats above the console and is never wider than a phone's page. */
    floating?: boolean;
  };
export const Shown = createContext<Shown>({
  ...home,
  leaving: false,
  returned: false,
});
export const usePlace = () => useContext(Shown);
