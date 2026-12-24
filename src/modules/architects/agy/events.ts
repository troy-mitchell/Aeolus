import { observations } from "../observations.ts";
import { agyAgents } from "./subagents.ts";
import { plan } from "./child-sessions.ts";

export function output(previous?: (string | null)[]) {
  const work = observations(previous);
  const subagents = agyAgents(work.agents);
  let message = "",
    messageId: unknown,
    start = 0,
    context: number | undefined;
  const usage: Record<string, number> = {};
  let offset = 0;
  function flush(interim = false) {
    if (interim && message) work.note("progress", message);
    if (message) work.statement("finding", messageId, message);
    message = "";
    start = offset;
  }
  return {
    bind: work.bind,
    agentSlots: work.agents.snapshot,
    discard() {
      subagents.reset();
      work.abandon();
      message = "";
      messageId = undefined;
      start = offset;
    },
    offset: () => offset,
    update(event: any, root: string, source: string) {
      if (source !== root || event?.sessionUpdate === "subagent_update") {
        subagents.session(root, source, event);
        return;
      }
      switch (event?.sessionUpdate) {
        case "agent_message_chunk": {
          const chunk = event.content;
          if (chunk?.type !== "text" || typeof chunk.text !== "string") return;
          if (event.messageId && event.messageId !== messageId) flush();
          messageId = event.messageId ?? messageId;
          message += chunk.text;
          offset += chunk.text.length;
          break;
        }
        case "plan":
          if (Array.isArray(event.entries)) {
            work.note("plan", plan(event.entries));
            work.statement(
              "plan",
              "acp",
              event.entries
                .map((entry: any) => entry?.content)
                .filter((v: unknown) => typeof v === "string")
                .join("\n"),
            );
          }
          break;
        case "tool_call":
        case "tool_call_update": {
          // A delayed child launch from the interrupted prompt cannot
          // confirm new public prose or enter the next turn's tool list.
          if (subagents.stale(event.toolCallId)) return;
          const initial = event.sessionUpdate === "tool_call";
          if (initial) flush(true);
          subagents.read(event);
          const outcome =
            event.status === "completed"
              ? "succeeded"
              : event.status === "failed"
                ? "failed"
                : initial
                  ? "started"
                  : undefined;
          if (!outcome) return;
          // Only the command of a shell step can contribute a display summary.
          const tool =
            event.name === "invoke_subagent" ||
            event.name === "manage_subagents"
              ? "subagent"
              : event.kind === "execute"
                ? "bash"
                : event.kind === "search"
                  ? "grep"
                  : event.kind;
          work.tool(event.toolCallId, outcome, "Agy tool", undefined, true, {
            tool,
            command: event.rawInput?.command,
          });
          return "Agy tool " + outcome;
        }
        case "usage_update":
          // Context occupancy is not a rate limit or billable turn count.
          if (Number.isSafeInteger(event.used) && event.used >= 0)
            context = event.used;
      }
    },
    account(counters: any) {
      for (const [native, key] of Object.entries({
        inputTokens: "input_tokens",
        outputTokens: "output_tokens",
        cachedReadTokens: "cached_input_tokens",
        cachedWriteTokens: "cache_write_input_tokens",
        thoughtTokens: "reasoning_output_tokens",
      })) {
        const n = counters?.[native];
        if (Number.isSafeInteger(n) && n >= 0)
          usage[key] = (usage[key] ?? 0) + n;
      }
    },
    final(after: number) {
      const text = message.slice(Math.max(0, after - start));
      return {
        text,
        publish: () => work.statement("finding", messageId, text),
        context,
        usage: Object.keys(usage).length ? usage : undefined,
      };
    },
  };
}
