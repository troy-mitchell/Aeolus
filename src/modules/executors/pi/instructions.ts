// Pi loads this file through its native extension mechanism.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { revisions } from "../../profiles/revisions.ts";

type Tool = { toolName: string; input: { path?: string }; isError?: boolean };
type Extension = {
  registerFlag(
    name: string,
    options: { type: "string"; description: string },
  ): void;
  getFlag(name: string): unknown;
  on(
    name: string,
    callback: (event: Tool, ctx: { cwd: string }) => unknown,
  ): void;
};
export function projectFiles(dir: string) {
  return [
    existsSync(join(dir, "AGENTS.override.md"))
      ? "AGENTS.override.md"
      : "AGENTS.md",
    "CLAUDE.md",
  ];
}

export default function projectInstructions(pi: Extension) {
  pi.registerFlag("aeolus-root", {
    type: "string",
    description: "Root of the current Aeolus project",
  });
  const loaded = new Set<string>();
  pi.on("session_compact", () => loaded.clear());
  pi.on("tool_result", (event, { cwd }) => {
    const file = event.input?.path;
    if (event.isError || event.toolName !== "read" || !file) return;
    const key = revisions(
      String(pi.getFlag("aeolus-root")),
      cwd,
      file,
      projectFiles,
    ).get(resolve(cwd, file));
    if (key) loaded.add(key);
  });
  pi.on("tool_call", (event, { cwd }) => {
    const file = event.input?.path;
    if (!file || !["write", "edit"].includes(event.toolName)) return;
    const missing = [
      ...revisions(String(pi.getFlag("aeolus-root")), cwd, file, projectFiles),
    ]
      .filter(([, revision]) => !loaded.has(revision))
      .map(([path]) => path)
      .reverse();
    if (missing.length)
      return {
        block: true,
        reason:
          "Read the applicable project instructions before changing this file: " +
          JSON.stringify(missing),
      };
  });
}
