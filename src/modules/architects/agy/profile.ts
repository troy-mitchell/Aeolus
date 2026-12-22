import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Spec } from "../../../contracts/architect.ts";
import type { WorkProfile } from "../../../contracts/profile.ts";
import { stdio } from "../../delegation/bridge.ts";
import { servers } from "../../profiles/index.ts";
import { digest } from "../history.ts";
import { rules } from "../protocol.ts";

export const nativeRoot = () => join(homedir(), ".gemini", "antigravity-cli");
export const profile = () => digest(nativeRoot());

export function instructions(
  input?: string,
  delegation?: boolean,
  work?: WorkProfile,
  waitAttempt?: string,
  others?: number,
) {
  const guidance = rules(input, delegation, work, waitAttempt, others);
  return work?.skills
    ? guidance +
        "\nWhen a work skill is relevant, read its SKILL.md under " +
        JSON.stringify(work.skills) +
        "."
    : guidance;
}

// ACP takes server definitions on the private control stream for both
// creation and resume. Never put a server command or secret in argv.
export function sessionParams(spec: Spec) {
  const mcpServers = [];
  if (spec.tool)
    mcpServers.push({ name: "aeolus", ...stdio(spec.tool), env: [] });
  if (spec.work?.mcp) {
    for (const [name, entry] of Object.entries(servers(spec.work.mcp))) {
      if (!("command" in entry))
        throw Error("Agy requires stdio work MCP servers");
      mcpServers.push({
        name,
        command: entry.command,
        args: entry.args ?? [],
        env: Object.entries(entry.env ?? {}).map(([name, value]) => ({
          name,
          value,
        })),
      });
    }
  }
  return {
    cwd: process.cwd(),
    sessionId: spec.resume ? spec.session : undefined,
    mcpServers,
    _meta: {
      antigravity: {
        systemPrompt: {
          append: instructions(
            spec.instructions,
            spec.delegation,
            spec.work,
            spec.tool?.waitAttempt,
            spec.tool?.workspace?.others,
          ),
        },
      },
    },
  };
}

function directory(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return false;
  if (!info.isDirectory())
    throw Error("Unsupported personal Agy profile entry");
  return true;
}

// Even "agy usage" can start servers from ~/.gemini/config. Hide the
// whole customization tree and expose only the existing CLI data directory.
// A control query gets a private overlay. Project sessions must persist.
export function launch(args: string[], probe = false) {
  const user = homedir();
  const root = join(user, ".gemini");
  const native = nativeRoot();
  const agents = join(user, ".agents");
  const mounts: string[] = [];
  if (directory(root)) {
    mounts.push("--tmpfs", root);
    if (directory(native)) {
      if (probe) mounts.push("--overlay-src", native, "--tmp-overlay", native);
      else mounts.push("--bind", native, native);
    }
    if (probe) mounts.push("--chdir", root);
  }
  if (directory(agents)) mounts.push("--tmpfs", agents);
  if (!mounts.length) return { bin: "agy", args };
  return {
    bin: "/usr/bin/bwrap",
    args: [
      "--die-with-parent",
      "--dev-bind",
      "/",
      "/",
      ...mounts,
      "--",
      "agy",
      ...args,
    ],
  };
}
