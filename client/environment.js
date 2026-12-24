import { add } from "./progress.js";
import { tr } from "./text.js";

/**
 * @typedef {{
 *   ready: boolean,
 *   checks: { id: string, level: string, issue?: string, action?: string }[],
 * }} Readiness
 * @typedef {object} Check
 * @property {string} key
 * @property {string} group
 * @property {string} icon
 * @property {string} [agent]
 * @property {boolean} ok
 * @property {string} label
 * @property {string} text
 * @property {"error"} [tone]
 * @property {string} [command] What to run on the daemon's host
 */

export const repository = "https://github.com/troy-mitchell/Aeolus";

/** @param {{ features?: Record<string, string[] | undefined> } | null} [state] */
export function hasChecks(state) {
  return !!state?.features?.environment?.includes("checks");
}

/**
 * The daemon's local requirements.
 * @param {Readiness | null} [report] Null if the request failed, undefined
 *   while it is on its way
 * @returns {{ title: string, issue: boolean, rows: Check[], note?: string }}
 */
export function readiness(report) {
  if (!report)
    return report === null
      ? {
          title: tr("Checks unavailable"),
          issue: true,
          rows: [],
          note: "aeolus doctor",
        }
      : { title: tr("Checking local settings…"), issue: false, rows: [] };
  /** @type {Record<string, string>} */
  const roles = {
    fast: tr("Fast model"),
    architect: tr("Architect"),
    executor: tr("Executor"),
    delegation: tr("Delegation"),
    web: tr("Web UI"),
    pi: "Pi",
    state: tr("State directory"),
  };
  /** @type {Record<string, string>} */
  const issues = {
    disabled: tr("Off"),
    missing: tr("Not installed"),
    sandbox: tr("Sandbox unavailable"),
    profile: tr("Check profile"),
    credential: tr("Credential missing"),
    unconfigured: tr("Not configured"),
    permissions: tr("Check permissions"),
    invalid: tr("Invalid settings"),
    unused: tr("Not assigned"),
    unavailable: tr("Unavailable"),
    outdated: tr("Rebuild needed"),
    damaged: tr("Damaged"),
  };
  /** @type {Record<string,string>} */
  const icons = {
    fast: "pulse",
    architect: "wind",
    executor: "terminal",
    delegation: "workflow",
    web: "globe",
    pi: "terminalSquare",
    state: "database",
    git: "branch",
  };
  return {
    title: report.ready ? tr("Local requirements met") : tr("Setup required"),
    issue: !report.ready,
    rows: report.checks.map(({ id, level, issue, action }) => {
      const [role, alias] = id.split(".");
      return {
        key: id,
        group:
          role === "fast" || role === "architect"
            ? tr("Routing and architects")
            : tr("Workspace"),
        icon: Object.hasOwn(icons, role) ? icons[role] : "settings",
        agent: role === "architect" ? alias : undefined,
        ok: level === "ok" && !issue,
        label: [roles[role] ?? role, alias].filter(Boolean).join(" · "),
        text: issue ? (issues[issue] ?? issue) : tr("Ready"),
        tone: level === "required" ? "error" : undefined,
        command: action && tr(action),
      };
    }),
    note: tr("These checks do not verify sign-in or quota."),
  };
}

/**
 * Which daemon this is. The link leads to its exact source if that was
 * published, and to the repository otherwise.
 * @param {{ version: string, commit?: string, dirty?: boolean }} health
 */
export function version({ version, commit, dirty }) {
  /** @type {import("./progress.js").Line[]} */
  const lines = [];
  add(lines, "version", version, tr("Version"));
  add(
    lines,
    "commit",
    (commit || "—") + (dirty ? "-dirty" : ""),
    tr("Git commit"),
  );
  const exact = !dirty && commit && /^[a-f0-9]{7,40}$/.test(commit);
  return {
    lines,
    source: repository + (exact ? "/tree/" + commit : ""),
  };
}
