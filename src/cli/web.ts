import { config } from "../core/config.ts";
import { activeWeb, changed } from "./listener.ts";
import { snapshot, prepare } from "./setup/plan.ts";
import { apply, describe } from "./setup/index.ts";

export async function webCommand(args: string[]) {
  const [action, option] = args;
  if (
    action === "status" &&
    (args.length === 1 || (args.length === 2 && option === "--json"))
  ) {
    const web = config().web;
    const active = await activeWeb();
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
