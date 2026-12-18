// Keep Pi's private session intact. Only shorten the copy going to a
// provider. A log handle can never address a path or another session.
import { createHash } from "node:crypto";

type Block = { type: string; text?: string };
type Message = {
  role: string;
  toolName?: string;
  content?: Block[];
  isError?: boolean;
};
export type LogHost = {
  on(name: string, cb: (event: any, ctx: any) => unknown): void;
  registerTool?(tool: {
    name: string;
    label: string;
    description: string;
    parameters: object;
    reachesTools?(): "all";
    execute(
      id: string,
      input: any,
      signal: AbortSignal | undefined,
      update: unknown,
      ctx: any,
    ): Promise<any>;
  }): void;
};

export function logWindow(text: string, handle: string) {
  const lines = text.split("\n");
  const index = lines.findIndex((line) =>
    /\b(error|failed|fatal|panic|exception|traceback|assertionerror)\b/i.test(
      line,
    ),
  );
  const marker =
    index < 0
      ? ""
      : "\nDiagnostic near line " +
        (index + 1) +
        "\n" +
        lines
          .slice(Math.max(0, index - 2), index + 5)
          .join("\n")
          .slice(0, 1500);
  return (
    "Partial command output (" +
    lines.length +
    " lines). Use aeolus_log with handle " +
    handle +
    " and offset in characters for more.\n" +
    text.slice(0, 500) +
    marker +
    "\n… tail …\n" +
    text.slice(-1800)
  );
}

export function logs(pi: LogHost) {
  if (!pi.registerTool) return;
  const saved = new Map<string, string>();
  const background = new Map<string, string>();
  pi.on("context", ({ messages }: { messages: Message[] }) => {
    const next = new Map<string, string>();
    const projected = messages.map((m) => {
      if (
        m.role !== "toolResult" ||
        !["bash", "aeolus_check"].includes(m.toolName ?? "") ||
        !Array.isArray(m.content) ||
        m.content.length !== 1 ||
        m.content[0].type !== "text"
      )
        return m;
      const text = m.content[0].text;
      if (!text || text.length <= 6000 || text.length > 131072) return m;
      const handle = createHash("sha256")
        .update(text)
        .digest("hex")
        .slice(0, 20);
      next.delete(handle);
      next.set(handle, text);
      if (next.size > 16) next.delete(next.keys().next().value!);
      return {
        ...m,
        structuredContent: undefined,
        details: undefined,
        content: [{ type: "text", text: logWindow(text, handle) }],
      };
    });
    saved.clear();
    for (const [key, value] of next) saved.set(key, value);
    return { messages: projected };
  });
  pi.registerTool({
    name: "aeolus_log",
    label: "Inspect command output",
    description:
      "Read a bounded slice of one of the last 16 large command results. Offsets start at zero. For older output use the original log.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["handle", "offset"],
      properties: {
        handle: { type: "string", pattern: "^[0-9a-f]{20}$" },
        offset: { type: "integer", minimum: 0, maximum: 131072 },
      },
    },
    async execute(_id, { handle, offset }) {
      const text = saved.get(handle) ?? background.get(handle);
      if (
        !text ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset >= text.length
      )
        throw Error("Unknown log or offset");
      const end = Math.min(text.length, offset + 4096);
      return {
        content: [
          {
            type: "text",
            text:
              "Range " +
              offset +
              ".." +
              end +
              " of " +
              text.length +
              "\n" +
              text.slice(offset, end),
          },
        ],
        details: {},
      };
    },
  });
  return (text: string) => {
    const key = createHash("sha256").update(text).digest("hex").slice(0, 20);
    if (background.size >= 16)
      background.delete(background.keys().next().value!);
    background.set(key, text.slice(0, 131072));
    return key;
  };
}
