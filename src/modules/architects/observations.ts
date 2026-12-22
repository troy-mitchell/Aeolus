import { createHash } from "node:crypto";
import { activityLimits, displayTool } from "../../contracts/activity.ts";
import { displayNote } from "../../contracts/progress.ts";
import { commandSummary } from "../../contracts/command-summary.ts";
import { excerpt, type Observation } from "../../contracts/work.ts";
import type { Update } from "../../contracts/architect.ts";
import { nativeAgents } from "./subagents.ts";

// Never copy an entire native frame, command, reasoning block or tool result.
export function observations(previous?: (string | null)[]) {
  // Results can omit names. Pair by a bounded, opaque handle so even a
  // native ID containing user data never reaches the activity file.
  const open = new Map<string, string>();
  let notify: ((event: Update) => void) | undefined;
  const agents = nativeAgents((update) => notify?.(update), previous);
  function send(event: Observation) {
    notify?.({ type: "observation", event });
  }
  return {
    agents,
    bind(emit: (event: Update) => void) {
      notify = emit;
    },
    active: () => open.size > 0,
    abandon(keepChildren = false) {
      if (!keepChildren) agents.abandon();
      for (const [operation, tool] of open)
        notify?.({
          type: "activity",
          event: { kind: "tool.unconfirmed", operation, tool },
        });
      open.clear();
    },
    note(kind: "progress" | "plan" | "summary", text: unknown) {
      const note = displayNote(kind, text);
      if (note)
        notify?.({ type: "activity", event: { kind: "architect.note", note } });
    },
    statement(kind: "plan" | "finding", id: unknown, value: unknown) {
      if (typeof value !== "string" || !value.trim()) return;
      const hash = createHash("sha256")
        .update(String(id))
        .update(value)
        .digest("hex");
      send({ kind, source: kind + ":" + hash, text: value });
    },
    tool(
      id: unknown,
      outcome: NonNullable<Observation["outcome"]>,
      name: string,
      path?: unknown,
      mayWrite?: boolean,
      step?: { tool: string; command?: unknown },
    ) {
      if (
        typeof id !== "string" ||
        !/^[\w.:-]{1,160}$/.test(id) ||
        excerpt(id) !== id
      ) {
        send({
          kind: "gap",
          source: "missing-tool-id",
          text: "Cannot correlate a tool operation. Verify its outcome.",
        });
        return;
      }
      const operation = createHash("sha256").update(id).digest("hex");
      if (outcome === "started") {
        const tool = displayTool(step?.tool);
        if (!open.has(operation)) {
          if (open.size === activityLimits.open)
            open.delete(open.keys().next().value!);
          open.set(operation, tool);
          notify?.({
            type: "activity",
            event: {
              kind: "tool.started",
              operation,
              tool,
              label:
                tool === "bash"
                  ? (commandSummary(step?.command) ?? "Bash")
                  : undefined,
            },
          });
        }
      } else {
        const tool = open.get(operation) ?? displayTool(step?.tool);
        open.delete(operation);
        notify?.({
          type: "activity",
          event:
            outcome === "unknown"
              ? { kind: "tool.unconfirmed", operation, tool }
              : { kind: "tool.ended", operation, tool, outcome },
        });
      }
      const text =
        name.slice(0, 128) +
        (typeof path === "string" ? " " + path.slice(0, 512) : "");
      send({
        kind: "tool",
        operation: id,
        mayWrite,
        outcome,
        source: "tool:" + id + (outcome === "started" ? ":start" : ":result"),
        text,
      });
    },
  };
}
