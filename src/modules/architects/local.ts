import { installed } from "../../core/commands.ts";
import type { DependencyIssue } from "../../contracts/environment.ts";
import type { Config } from "../../core/config.ts";

// Inspect the actual adapter launch plan without starting a client.
// Some clients need Bubblewrap only when overlaying a personal profile.
export function localClient(
  command: string,
  launch?: (cfg?: Config) => { bin: string },
) {
  return (cfg?: Config): DependencyIssue | undefined => {
    if (!installed(command)) return "missing";
    try {
      if (launch && !installed(launch(cfg).bin)) return "sandbox";
    } catch {
      return "profile";
    }
  };
}
