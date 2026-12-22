import { tr } from "./text.js";

/** @type {Map<unknown, string>} */
const agents = new Map([
  ["claude", "Claude"],
  ["codex", "Codex"],
  ["agy", "AGY"],
]);

/**
 * The product name of an architect adapter. Other names stay as they are.
 * @template T
 * @param {T} id
 * @returns {T | string}
 */
export function agentName(id) {
  return agents.get(id) ?? id;
}

/**
 * @param {{ subjects?: { id: string, title?: string }[] }} state
 * @param {string} id A subject, or "main" for the console
 * @returns {string}
 */
export function title(state, id) {
  return id === "main"
    ? tr("Console")
    : (state.subjects?.find((s) => s.id === id)?.title ?? tr("Subject"));
}

/** @param {string} [cwd] */
export function folder(cwd) {
  return cwd?.split("/").filter(Boolean).at(-1);
}
