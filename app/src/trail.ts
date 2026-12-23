/** A phone has no history of its own. */
export { trail } from "../../client/trail.js";

/** Whether something covers the screen, which the way back closes first. */
export const useCover = (_covered: boolean, _close: () => void) => {};
/** The name of the window, which is the title of a page. */
export const useWindowTitle = (_title: string) => {};
