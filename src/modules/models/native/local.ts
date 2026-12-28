import { commands, installed } from "../../../core/commands.ts";
import type { DependencyIssue } from "../../../contracts/environment.ts";
import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export type Client = "claude" | "codex";

// The console uses the default profile. An inspection passes the home of its
// architect.
export function prerequisites(client: Client, home?: string) {
  const binary = commands(client)[0];
  if (!binary) throw Error("Install " + client + " on the daemon PATH");
  const user = homedir();
  const standard = join(user, "." + client);
  const profile = home ?? standard;
  const override =
    client === "claude"
      ? process.env.CLAUDE_CONFIG_DIR
      : process.env.CODEX_HOME;
  if (!home && override && resolve(override) !== standard)
    throw Error("Fast routing requires the default " + client + " profile");
  const stat = lstatSync(profile, { throwIfNoEntry: false });
  if (!stat?.isDirectory() || stat.uid !== process.getuid!())
    throw Error("Sign in with the official " + client + " CLI first");
  return { user, profile, binary: realpathSync(binary) };
}

export function localIssue(client: Client): DependencyIssue | undefined {
  if (!installed(client)) return "missing";
  if (!installed("/usr/bin/bwrap")) return "sandbox";
  try {
    prerequisites(client);
  } catch {
    return "profile";
  }
}
