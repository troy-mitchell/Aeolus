import { tr } from "./text.js";

/**
 * @typedef {{
 *   adapter: string, model?: string | null, preferred?: boolean,
 *   effort?: string, levels: string[],
 * }} Profile
 * @typedef {{ value: string, label: string }} Option
 */

/**
 * The choices for a new project. With a `notice` the daemon cannot start one.
 * @param {{
 *   mainstage?: boolean, profiles?: Profile[],
 *   features?: Record<string, string[] | undefined>,
 * }} state
 * @returns {{
 *   title: string, notice?: string,
 *   architects: (Option & { levels: Option[] })[], architect?: string,
 * }}
 */
export function projectForm(state) {
  if (
    state.mainstage === false &&
    state.features?.environment?.includes("requiresConsole")
  )
    return {
      title: tr("Setup required"),
      notice: tr("Console disabled · Run aeolus setup console"),
      architects: [],
    };
  const profiles = state.profiles ?? [];
  return {
    title: tr("New project"),
    architects: profiles.map((p) => ({
      value: p.adapter,
      label: p.adapter + " · " + (p.model || tr("Default model")),
      levels: [
        { value: "", label: p.effort || tr("Default") },
        ...p.levels.map((level) => ({ value: level, label: level })),
      ],
    })),
    architect: profiles.find((p) => p.preferred)?.adapter,
  };
}

/**
 * The request creates the project and sends its first message. The receipt
 * names the conversation in `subjectId`.
 * @param {{
 *   cwd: string, title: string, text: string, architect: string,
 *   level: string,
 * }} values
 * @returns {{ error: string } | { error?: undefined, request: import("./run.js").Request }}
 */
export function createProject({ cwd, title, text, architect, level }) {
  if (!cwd.trim() || !text.trim())
    return { error: tr("Enter a directory and a message") };
  return {
    request: {
      path: "projects/create",
      body: {
        cwd: cwd.trim(),
        text,
        title,
        profile: architect,
        level: level || undefined,
      },
    },
  };
}
