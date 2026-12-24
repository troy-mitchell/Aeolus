// The daemon stores only names. A peer can send a name this build has
// never seen. Never pass it on as a drawing instruction or color.
import { tr } from "./text.js";

/**
 * @typedef {Pick<import("./snapshot.js").Subject, "id" | "titleIcon" | "appearance">} Subject
 * @typedef {import("./snapshot.js").State} State
 * @typedef {keyof typeof icons} Mark
 * @typedef {keyof typeof colors} Tint
 * @typedef {{ icon: Mark, color: Tint }} Identity
 * @typedef {{ icon?: Mark | null, color?: Tint | null }} Changes
 */

// Keep these names in sync with the wire choices. Keep the first 16 marks
// and 8 colors in order so old conversations keep their automatic choices.
const icons = {
  mountain: "Mountain",
  radio: "Radio",
  panels: "Panels",
  notebook: "Notebook",
  plane: "Paper plane",
  orbit: "Orbit",
  terminal: "Terminal",
  layers: "Layers",
  compass: "Compass",
  chip: "Chip",
  flask: "Flask",
  book: "Book",
  database: "Database",
  globe: "Globe",
  cloud: "Cloud",
  code: "Code",
};
const colors = {
  azure: "Azure",
  grape: "Grape",
  orange: "Orange",
  mint: "Mint",
  rose: "Rose",
  slate: "Slate",
  teal: "Teal",
  amber: "Amber",
};
export const marks = /** @type {Mark[]} */ (Object.keys(icons));
export const tints = /** @type {Tint[]} */ (Object.keys(colors));

/** @param {string} id */
function fallback(id) {
  let n = 2166136261;
  for (let i = 0; i < id.length; i++)
    n = Math.imul(n ^ id.charCodeAt(i), 16777619);
  return { icon: marks[(n >>> 8) % 16], color: tints[(n >>> 16) % 8] };
}

/** @param {Subject} subject @param {Changes} [edit] */
function chosen(subject, edit = {}) {
  const raw = { ...subject.appearance, ...edit };
  return {
    icon: marks.find((k) => k === raw.icon),
    color: tints.find((k) => k === raw.color),
  };
}

/** @param {Subject} subject @param {Changes} [edit] @returns {Identity} */
export function identity(subject, edit) {
  const auto = fallback(subject.id);
  const manual = chosen(subject, edit);
  return {
    icon:
      manual.icon ?? marks.find((k) => k === subject.titleIcon) ?? auto.icon,
    color: manual.color ?? auto.color,
  };
}

/** Only offer writes if the connected daemon advertises them.
 * @param {State} state @param {string} id
 */
export function editable(state, id) {
  if (state.features?.subjects?.includes("appearance"))
    return state.subjects.find((s) => s.id === id);
}

/** @param {Subject} subject @param {Changes} edit */
export function choices(subject, edit) {
  const { icon, color } = chosen(subject, edit);
  return {
    preview: identity(subject, edit),
    icons: [
      { key: null, label: tr("Automatic"), selected: !icon },
      ...marks.map((key) => ({
        key,
        label: tr(icons[key]),
        selected: icon === key,
      })),
    ],
    colors: [
      { key: null, label: tr("Automatic"), selected: !color },
      ...tints.map((key) => ({
        key,
        label: tr(colors[key]),
        selected: color === key,
      })),
    ],
  };
}

/** Save only fields the person edited. A simultaneous change to the
 * other field from another device should survive.
 * @param {Subject} subject @param {Changes} edit
 */
export function appearanceRequest(subject, edit) {
  const before = chosen(subject);
  const after = chosen(subject, edit);
  /** @type {Changes} */
  const appearance = {};
  if (before.icon !== after.icon) appearance.icon = after.icon ?? null;
  if (before.color !== after.color) appearance.color = after.color ?? null;
  if (Object.keys(appearance).length)
    return {
      path: "subjects/" + subject.id + "/configure",
      body: { appearance },
    };
}
