import { config } from "../core/config.ts";
import { displayVersion } from "../core/version.ts";
import { changed } from "./listener.ts";
import { inspectWeb } from "./served.ts";
import { snapshot, prepare } from "./setup/plan.ts";
import { apply, describe } from "./setup/index.ts";

export async function webCommand(args: string[]) {
  const [action, option] = args;
  if (
    action === "status" &&
    (args.length === 1 || (args.length === 2 && option === "--json"))
  ) {
    const cfg = config();
    const { web } = cfg;
    const { active, ...actual } = await inspectWeb(cfg);
    const configured = web?.enabled
      ? { enabled: true, listen: web.listen }
      : { enabled: false };
    const restartRequired = changed(web, active);
    if (option) return { configured, active, restartRequired, ...actual };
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
    const { daemon, client } = actual;
    console.log(
      "Daemon      " +
        (daemon.state === "running" ? displayVersion(daemon) : daemon.state),
    );
    console.log(
      "Client      " +
        [client.state, client.build?.slice(0, 12)].filter(Boolean).join(" · "),
    );
    if (client.reason) console.log("            " + client.reason);
    if (client.action) console.log("            Run " + client.action + ".");
    if (restartRequired)
      console.log("Restart the daemon when idle to apply this change.");
    if (
      typeof active === "object" &&
      active.enabled &&
      active.authentication === "token" &&
      client.state !== "foreign"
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
