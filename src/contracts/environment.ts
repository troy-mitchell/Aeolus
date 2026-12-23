// Local observations only. No paths, raw errors, URLs, auth data or prompts.
export type DependencyIssue = "missing" | "sandbox" | "profile" | "credential";
export type Issue =
  | DependencyIssue
  | "disabled"
  | "unconfigured"
  | "invalid"
  | "permissions"
  | "unused"
  | "unavailable"
  | "occupied"
  | "outdated"
  | "damaged"
  | "restart";
export type Check = {
  id: string;
  level: "ok" | "warning" | "required";
  issue?: Issue;
  action?: string;
};
export type Readiness = { ready: boolean; checks: Check[] };
// Local administration only. Browser diagnostics contain no addresses.
export type WebStatus =
  | { enabled: false }
  | { enabled: true; listen: string; authentication: "token" | "trusted" };
/** The listener of this daemon and what was wrong with its files at startup. */
export type WebListener = { status: WebStatus; client?: Issue };
