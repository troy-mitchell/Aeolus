import { binary, candidates, checkPi } from "../modules/executors/pi/binary.ts";
import { isAbsolute } from "node:path";
import { config } from "../core/config.ts";

export async function piCommand(action: string | undefined, args: string[]) {
  const json = args.at(-1) === "--json";
  if (json) args = args.slice(0, -1);
  if (action === "status" && !args.length) {
    const installed = candidates();
    const configured = Object.entries(config().executors)
      .filter(([, options]) => options.adapter === "pi")
      .map(([alias, options]) => ({ alias, command: binary(options) }));
    if (json) return { installed, configured };
    if (!installed.length)
      console.log(
        "Pi is optional. No Pi on PATH or in the managed installation.",
      );
    for (const { source, path } of installed)
      console.log(source + "  " + JSON.stringify(path));
    for (const { alias, command } of configured)
      console.log(
        alias +
          "  " +
          (command === "pi" ? "daemon PATH" : JSON.stringify(command)),
      );
    if (!configured.length) console.log("No Pi executor configured.");
    return;
  }
  if (action === "check" && args.length === 1 && isAbsolute(args[0])) {
    const result = await checkPi(args[0]);
    if (result.status !== "compatible") process.exitCode = 1;
    if (json) return result;
    console.log(
      ["Pi", result.version, result.status].filter(Boolean).join(" "),
    );
    if (result.missing)
      console.log(
        "Missing options: " + result.missing.map((x) => "--" + x).join(" "),
      );
    return;
  }
  throw Error(
    "usage: aeolus pi status [--json] | pi check /absolute/path/to/pi [--json]",
  );
}
