import { agentName, folder } from "./model.js";
import { recent } from "./search.js";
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
 *   architects: (Option & { detail: string, levels: Option[] })[],
 *   architect?: string,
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
      label: agentName(p.adapter),
      detail: p.model || tr("Default model"),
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
 * The directories of the projects, the one used last first.
 * @param {import("./snapshot.js").State} state
 */
export function directories(state) {
  return [...new Set(recent(state).flatMap((s) => s.cwd || []))];
}

/**
 * At most five of the `known` directories for a field that holds `typed`.
 * After one of them was chosen the others stay, so that nothing moves and
 * another one can be chosen.
 * @param {string[]} known
 * @param {string} typed
 * @returns {{ cwd: string, label: string, chosen: boolean }[]}
 */
export function suggestions(known, typed) {
  const text = typed.trim();
  const first = known.slice(0, 5);
  // The daemon knows the home directory, a client does not.
  const wanted = text.replace(/^~/, "").toLowerCase();
  const offered = first.includes(text)
    ? first
    : known
        .filter((cwd) => (cwd + "/").toLowerCase().includes(wanted))
        .slice(0, 5);
  /** @param {string} cwd */
  const name = (cwd) => folder(cwd) ?? cwd;
  return offered.map((cwd) => {
    const same = offered.filter((other) => name(other) === name(cwd));
    const label =
      same.length > 1 ? cwd.split("/").slice(-2).join("/") : name(cwd);
    return { cwd, label, chosen: cwd === text };
  });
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
 * What the form says about a refusal, below its directory if that is the
 * reason. The daemon passes on what its system says about a path.
 * @param {string} note
 * @returns {{ cwd?: string, form?: string }}
 */
export function refusedProject(note) {
  if (/\b(ENOENT|ENOTDIR)\b|^(Error: )?Invalid working directory$/.test(note))
    return { cwd: tr("This directory does not exist") };
  if (/\b(EACCES|EPERM)\b/.test(note))
    return { cwd: tr("The daemon cannot open this directory") };
  if (/Specify an absolute working directory$/.test(note))
    return { cwd: tr("Start with / or ~/") };
  if (/Cannot run in an application data directory$/.test(note))
    return { cwd: tr("Aeolus keeps its own data in this directory") };
  return { form: note };
}

/**
 * The request creates the project and sends its first message. The receipt
 * names the conversation in `subjectId`. `missing` tells for each field what
 * to enter first.
 * @param {Values} values
 * @returns {{ missing: { cwd?: string, text?: string } } | { missing?: undefined, request: import("./run.js").Request }}
 */
export function createProject({ cwd, title, text, architect, level }) {
  if (!cwd.trim() || !text.trim())
    return {
      missing: {
        ...(!cwd.trim() && { cwd: tr("Enter a directory") }),
        ...(!text.trim() && { text: tr("Enter a message") }),
      },
    };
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
