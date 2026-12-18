// Pi loads this file through its native extension mechanism.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { revisions } from "../../profiles/revisions.ts";

type Tool = { toolName: string; input: { path?: string }; isError?: boolean };
type Extension = {
  registerTool(tool: {
    name: string;
    label: string;
    description: string;
    parameters: object;
    execute(
      id: string,
      input: { paths: string[] },
      signal: unknown,
      update: unknown,
      ctx: { cwd: string },
    ): Promise<{ content: { type: "text"; text: string }[]; details: object }>;
  }): void;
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
  function required(cwd: string, file: string) {
    return [
      ...revisions(String(pi.getFlag("aeolus-root")), cwd, file, projectFiles),
    ]
      .filter(([, revision]) => !loaded.has(revision))
      .map(([path]) => path)
      .reverse();
  }
  pi.registerTool({
    name: "aeolus_instructions",
    label: "Find project instructions",
    description:
      "List unread nested rules for planned file paths, including new files. Use native read on each result before composing changes. Discovery does not count as reading.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["paths"],
      properties: {
        paths: {
          type: "array",
          minItems: 1,
          maxItems: 32,
          items: { type: "string", minLength: 1, maxLength: 4096 },
        },
      },
    },
    async execute(_id, { paths }, _signal, _update, { cwd }) {
      const files = new Set(paths.flatMap((path) => required(cwd, path)));
      return {
        content: [{ type: "text", text: JSON.stringify([...files]) }],
        details: {},
      };
    },
  });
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
    const missing = required(cwd, file);
    if (missing.length)
      return {
        block: true,
        reason:
          "Use the native read tool on each file below. Bash (cat/head) does not register a read. Wait for the results and reconsider the change before retrying: " +
          JSON.stringify(missing),
      };
  });
}
