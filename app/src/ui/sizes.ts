// The browser's phone layout in points. Text grows with the system font
// scale, so give a control a minimum height and never a fixed one.

/** The smallest side of anything a finger has to hit. */
export const touch = 44;
/** Height of the header. */
export const bar = 56;
/** Align the first row of both side panels with the reading pane. */
export const headerHeight = { compact: bar + 10, desktop: 90 };
/** Free space beside the content of a screen. */
export const side = 18;
/** The widest column of a page, a conversation, a floating one and a dialog. */
export const column = { page: 790, reading: 706, float: 640, dialog: 542 };
export type Side = "left" | "right";
/** From these window widths the side panels stay open. */
export const docked = { left: 800, right: 1110 };

export const radius = {
  control: 16,
  code: 14,
  card: 26,
  bubble: 22,
  sheet: 36,
  pane: 32,
  pill: 100,
};

export const type = {
  /** Replies and messages */
  reading: { fontSize: 16, lineHeight: 25, letterSpacing: -0.18 },
  /** Everything else */
  body: { fontSize: 15, lineHeight: 22, letterSpacing: -0.16 },
  small: { fontSize: 12.5, lineHeight: 18 },
  /** A name of a control or a row */
  label: {
    fontSize: 15,
    lineHeight: 21,
    letterSpacing: -0.22,
    fontWeight: "500",
  },
  /** The heading of a section or a card */
  heading: {
    fontSize: 16,
    lineHeight: 22,
    letterSpacing: -0.35,
    fontWeight: "600",
  },
  /** The heading of a screen or a sheet */
  title: {
    fontSize: 22,
    lineHeight: 28,
    letterSpacing: -0.75,
    fontWeight: "600",
  },
  hero: {
    fontSize: 32,
    lineHeight: 39,
    letterSpacing: -1.35,
    fontWeight: "600",
  },
} as const;
