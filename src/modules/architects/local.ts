import { installed } from "../../core/commands.ts";
import type { DependencyIssue } from "../../contracts/environment.ts";

// Inspect the actual adapter launch plan without starting a client.
// Some clients need Bubblewrap only when overlaying a personal profile.
export function localClient(command: string, launch?: () => { bin: string }) {
  return (): DependencyIssue | undefined => {
    if (!installed(command)) return "missing";
    try {
      if (launch && !installed(launch().bin)) return "sandbox";
    } catch {
      return "profile";
    }
  };
}
