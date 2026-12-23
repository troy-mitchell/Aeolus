import { tr } from "./text.js";

/**
 * @typedef {{ value: string, label: string }} Option
 * @typedef {{
 *   cwd: string, title: string, text: string, architect: string,
 *   level: string,
 * }} Values
 */

/**
 * The choices for a new project. With a `notice` the daemon cannot start one.
 * @param {import("./snapshot.js").State} state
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
        {
          value: "",
          label: tr("Default") + (p.effort ? " · " + p.effort : ""),
        },
        ...p.levels.map((level) => ({ value: level, label: level })),
      ],
    })),
    architect: profiles.find((p) => p.preferred)?.adapter,
  };
}

/**
 * What the form shows for values kept from an earlier one. An architect or an
 * effort that is not offered now gives way to the default.
 * @param {ReturnType<typeof projectForm>} form
 * @param {Partial<Values> | null} [kept]
 * @returns {Values}
 */
export function projectValues({ architects, architect }, kept) {
  const { cwd = "", title = "", text = "", level = "" } = kept ?? {};
  const chosen =
    architects.find((a) => a.value === kept?.architect) ??
    architects.find((a) => a.value === architect) ??
    architects[0];
  return {
    cwd,
    title,
    text,
    architect: chosen?.value ?? "",
    level: chosen?.levels.some((l) => l.value === level) ? level : "",
  };
}

/**
 * The request creates the project and sends its first message. The receipt
 * names the conversation in `subjectId`.
 * @param {Values} values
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
