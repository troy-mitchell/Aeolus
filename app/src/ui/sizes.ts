// The browser's phone layout in points. Text grows with the system font
// scale, so give a control a minimum height and never a fixed one.

/** The smallest side of anything a finger has to hit. */
export const touch = 44;
/** Height of the header. */
export const bar = 56;
/** Free space beside the content of a screen. */
export const side = 18;
/** The widest column of a page, a conversation, a floating one and a dialog. */
export const column = { page: 790, reading: 756, float: 640, dialog: 542 };
export type Side = "left" | "right";
/** From these window widths the side panels stay open. */
export const docked = { left: 800, right: 1110 };

export const radius = {
  control: 8,
  code: 10,
  card: 13,
  bubble: 16,
  sheet: 20,
};

export const type = {
  /** Replies and messages */
  reading: { fontSize: 16, lineHeight: 26 },
  /** Everything else */
  body: { fontSize: 14.5, lineHeight: 21 },
  small: { fontSize: 12.5, lineHeight: 18 },
  /** A name of a control or a row */
  label: { fontSize: 14.5, lineHeight: 21, fontWeight: "500" },
  /** The heading of a section or a card */
  heading: { fontSize: 16, lineHeight: 22, fontWeight: "600" },
  /** The heading of a screen or a sheet */
  title: { fontSize: 17.5, lineHeight: 24, fontWeight: "600" },
  hero: { fontSize: 24, lineHeight: 31, fontWeight: "600" },
} as const;
