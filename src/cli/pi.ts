import { binary, candidates, checkPi } from "../modules/executors/pi/binary.ts";
import { isAbsolute } from "node:path";
import { config, home } from "../core/config.ts";
import { authenticate, privateAlias } from "../modules/executors/pi/auth.ts";
import { readOwned } from "./setup/files.ts";

export async function piCommand(action: string | undefined, args: string[]) {
  const json = args.at(-1) === "--json";
  if (json) args = args.slice(0, -1);
  const [alias, flag] = args;
  if (
    (action === "auth" && args.length === 1) ||
    (action === "login" &&
      !json &&
      (args.length === 1 ||
        (args.length === 2 &&
          (flag === "--no-browser" || flag === "--api-key"))))
  ) {
    const { executors } = config();
    if (!Object.hasOwn(executors, alias) || executors[alias].adapter !== "pi")
      throw Error("Select a configured Pi executor alias.");
    if (action === "login" && (!process.stdin.isTTY || !process.stdout.isTTY))
      throw Error("Pi login needs an interactive terminal.");
    const file = privateAlias(home, alias);
    let provider;
    try {
      provider = JSON.parse(readOwned(file) ?? "").defaultProvider;
    } catch {
      throw Error("Configure private Pi settings for this alias.");
    }
    const login =
      action === "login"
        ? flag === "--no-browser" || flag === "--api-key"
          ? flag
          : "default"
        : undefined;
    const result = await authenticate(executors[alias], file, provider, login);
    if (!result) return;
    process.exitCode = result.code;
    if (json) return { alias, status: result.status };
    console.log(alias + "  " + result.status);
    return;
  }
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
    "usage: aeolus pi status [--json] | pi check /absolute/path/to/pi [--json] | pi login ALIAS [--no-browser|--api-key] | pi auth ALIAS [--json]",
  );
}
