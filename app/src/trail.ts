/** A phone has no history of its own. */
export { trail } from "../../client/trail.js";

/** Whether something covers the screen, which the way back closes first. */
export const useCover = (_covered: boolean, _close: () => void) => {};
/** What the window is called, which is the title of a page, and its icon. */
export const useWindowTitle = (_window: {
  title: string;
  waits: boolean;
}) => {};
