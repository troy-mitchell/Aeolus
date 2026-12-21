import { readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { config, home, type Config } from "../core/config.ts";
import { readWebToken } from "../core/web-token.ts";
import { join } from "node:path";
import type { Readiness, WebStatus } from "../contracts/environment.ts";
import { snapshot, prepare } from "./setup/plan.ts";
import { apply, describe } from "./setup/index.ts";

export type ActiveWeb = WebStatus | "stopped" | "unknown";

export async function activeWeb(
  get: () => Promise<WebStatus>,
): Promise<ActiveWeb> {
  try {
    const value = await get();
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

function changed(web: Config["web"], active: ActiveWeb) {
  return (
    typeof active === "object" &&
    (!!web?.enabled !== active.enabled ||
      (active.enabled && web?.listen !== active.listen))
  );
}

// Passive Linux check for IPv4 listeners. Do not bind a port or connect
// to another process. The daemon still checks the actual bind at startup.
function conflict(listen: string) {
  const [host, port] = listen.split(":");
  if (
    !host.startsWith("127.") &&
    !Object.values(networkInterfaces())
      .flat()
      .some((i) => i?.address === host)
  )
    return "unavailable";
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
  if (
    !web?.enabled ||
    active === "unknown" ||
    (typeof active === "object" &&
      active.enabled &&
      active.listen === web.listen)
  )
    return;
  const issue = conflict(web.listen);
  if (!issue) return;
  result.checks.push({
    id: "web.listener",
    level: "required",
    issue,
    action: "aeolus setup web",
  });
  result.ready = false;
}

export async function webCommand(
  args: string[],
  get: () => Promise<WebStatus>,
) {
  const [action, option] = args;
  if (
    action === "status" &&
    (args.length === 1 || (args.length === 2 && option === "--json"))
  ) {
    const web = config().web;
    const active = await activeWeb(get);
    const configured = web?.enabled
      ? { enabled: true, listen: web.listen }
      : { enabled: false };
    const restartRequired = changed(web, active);
    if (option) return { configured, active, restartRequired };
    console.log(
      "Configured  " +
        (configured.enabled ? "http://" + configured.listen : "off"),
    );
    console.log(
      "Active      " +
        (typeof active === "string"
          ? active
          : active.enabled
            ? "http://" + active.listen + " (" + active.authentication + ")"
            : "off"),
    );
    if (restartRequired)
      console.log("Restart the daemon when idle to apply this change.");
    if (
      typeof active === "object" &&
      active.enabled &&
      active.authentication === "token"
    )
      console.log("Read web.token in the private Aeolus state directory.");
    return;
  }
  if (action === "enable" && args.length <= 2) {
    const start = snapshot();
    const listen = option ?? "127.0.0.1:8769";
    const { changes } = await prepare(start, {
      web: { enabled: true, listen },
    });
    readWebToken(join(home, "web.token"));
    const checks: Readiness = { ready: true, checks: [] };
    checkWeb(
      checks,
      { ...start.existing, web: { enabled: true, listen } },
      await activeWeb(get),
    );
    if (!checks.ready)
      throw Error(
        "Web listener occupied or unavailable. Choose a local address and free port.",
      );
    console.log(describe(changes));
    apply(changes);
    return;
  }
  if (action === "disable" && args.length === 1) {
    // Allow an operator to close the listener even if a role went missing.
    const { raw, file, changes } = snapshot();
    if (raw.web?.enabled) {
      raw.web.enabled = false;
      changes.set(file, "config.json", JSON.stringify(raw, null, 2) + "\n");
    }
    console.log(describe(changes));
    apply(changes);
    return;
  }
  throw Error(
    "usage: aeolus web status [--json] | web enable [IP:PORT] | web disable",
  );
}
