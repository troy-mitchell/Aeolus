import { config } from "../core/config.ts";
import { installed } from "../core/commands.ts";
import { packaged } from "../core/runtime.ts";
import { versionInfo } from "../core/version.ts";
import type { Readiness, WebStatus } from "../contracts/environment.ts";
import { activeWeb, checkWeb } from "./web.ts";
import {
  invalidConfiguration,
  readiness,
} from "../modules/environment/index.ts";

export async function doctor(
  args: string[],
  health: () => Promise<ReturnType<typeof versionInfo>>,
  web: () => Promise<WebStatus>,
) {
  if (args.length > 1 || (args.length && args[0] !== "--json"))
    throw Error("usage: aeolus doctor [--json]");
  let result: Readiness;
  try {
    const cfg = config();
    result = readiness(cfg);
    checkWeb(result, cfg, await activeWeb(web));
  } catch {
    result = invalidConfiguration();
  }
  const build = versionInfo();
  const daemon = await health().then(
    (info) =>
      info.version === build.version && info.commit === build.commit
        ? "running"
        : "different-build",
    (error) =>
      ["ENOENT", "ECONNREFUSED"].includes(error.code)
        ? "stopped"
        : "unreachable",
  );
  if (!packaged && !installed("cargo"))
    result.checks.push({
      id: "terminal",
      level: "warning",
      issue: "missing",
      action: "Install Cargo or use a packaged release",
    });
  if (!result.ready) process.exitCode = 1;
  if (args[0] === "--json")
    return {
      ...result,
      build,
      daemon,
      authentication: "unchecked",
      inference: "unchecked",
    };
  console.log("Aeolus " + build.version + " · daemon " + daemon);
  for (const check of result.checks)
    console.log(
      [check.level.toUpperCase(), check.id, check.issue, check.action]
        .filter(Boolean)
        .join("  "),
    );
  console.log(
    result.ready
      ? "Local prerequisites met."
      : "Setup required. Run aeolus setup.",
  );
  console.log("No login, quota or live inference checks were performed.");
}
