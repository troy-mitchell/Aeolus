import { createContext, useContext } from "react";
import type { Page } from "./session";

/** What the content of the window shows: a page, or a conversation on "chat". */
export type Place = { page: Page; subject: string };

/**
 * The place that a screen belongs to. The session already names the next one
 * while the screen of the last one leaves, so a screen reads this instead.
 * `leaving` is true from then on.
 */
export const Shown = createContext<Place & { leaving: boolean }>({
  page: "chat",
  subject: "main",
  leaving: false,
});
export const usePlace = () => useContext(Shown);
