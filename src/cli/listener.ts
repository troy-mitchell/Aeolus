import { readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { home, type Config } from "../core/config.ts";
import { readWebToken } from "../core/web-token.ts";
import { join } from "node:path";
import type { Readiness, WebStatus } from "../contracts/environment.ts";
import { call } from "./client.ts";

export type ActiveWeb = WebStatus | "stopped" | "unknown";

export async function activeWeb(state = home): Promise<ActiveWeb> {
  try {
    const value = await call(
      "web/status",
      undefined,
      join(state, "aeolusd.sock"),
    );
    if (value?.enabled === false) return { enabled: false };
    if (
      value?.enabled === true &&
      typeof value.listen === "string" &&
      ["token", "trusted"].includes(value.authentication)
    )
      return {
        enabled: true,
        listen: value.listen,
        authentication: value.authentication,
      };
  } catch (err) {
    if (
      ["ENOENT", "ECONNREFUSED"].includes(
        (err as NodeJS.ErrnoException).code ?? "",
      )
    )
      return "stopped";
  }
  return "unknown";
}

export function changed(web: Config["web"], active: ActiveWeb) {
  return (
    typeof active === "object" &&
    (!!web?.enabled !== active.enabled ||
      (active.enabled && web?.listen !== active.listen))
  );
}

/** Whether this machine has the address now. */
export function localAddress(listen: string) {
  const [host] = listen.split(":");
  return (
    host.startsWith("127.") ||
    Object.values(networkInterfaces())
      .flat()
      .some((i) => i?.address === host)
  );
}

// Passive Linux check for IPv4 listeners. Do not bind a port or connect
// to another process. The daemon still checks the actual bind at startup.
function conflict(listen: string) {
  const [host, port] = listen.split(":");
  const target = host
    .split(".")
    .reverse()
    .map((v) => Number(v).toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
  const suffix = ":" + Number(port).toString(16).padStart(4, "0").toUpperCase();
  try {
    for (const line of readFileSync("/proc/net/tcp", "utf8").split("\n")) {
      const [, local, , state] = line.trim().split(/\s+/, 4);
      if (
        state === "0A" &&
        (local === target + suffix || local === "00000000" + suffix)
      )
        return "occupied";
    }
  } catch {
    /* Availability is unknown without procfs. */
  }
}

export function checkWeb(result: Readiness, cfg: Config, active: ActiveWeb) {
  const web = cfg.web;
  if (changed(web, active))
    result.checks.push({
      id: "web.daemon",
      level: "warning",
      issue: "restart",
      action: "Restart the daemon when idle",
    });
  if (!web?.enabled) return;
  // The running daemon keeps its port, but nobody can bind a lost address.
  const kept =
    active === "unknown" ||
    (typeof active === "object" &&
      active.enabled &&
      active.listen === web.listen);
  const issue = !localAddress(web.listen)
    ? "unavailable"
    : kept
      ? undefined
      : conflict(web.listen);
  if (!issue) return;
  result.checks.push({
    id: "web.listener",
    level: "required",
    issue,
    action: "aeolus setup web",
  });
  result.ready = false;
}

// A wizard, unattended plan, web enable and a restart must reject the same
// unusable settings, while allowing the active daemon to keep its port.
export async function validateListener(cfg: Config, state: string) {
  readWebToken(join(state, "web.token"));
  const checks: Readiness = { ready: true, checks: [] };
  checkWeb(checks, cfg, await activeWeb(state));
  if (!checks.ready)
    throw Error(
      "Web listener occupied or unavailable. Choose a local address and free port.",
    );
}
