import { counter, type Subagent } from "../../../contracts/subagents.ts";
import { nativeHandle, nativeRole, type NativeAgents } from "../subagents.ts";

function step(name: unknown): Subagent["step"] {
  switch (name) {
    case "Read":
      return "read";
    case "Glob":
    case "Grep":
    case "WebSearch":
      return "search";
    case "Bash":
      return "command";
    case "Edit":
    case "NotebookEdit":
      return "edit";
    case "Write":
      return "write";
    default:
      return typeof name === "string" && name ? "tool" : undefined;
  }
}

function state(status: unknown): Subagent["status"] | undefined {
  switch (status) {
    case "completed":
    case "failed":
    case "stopped":
      return status;
    case "cancelled":
      return "stopped";
  }
}

// Agent tool calls use a different ID from background task notifications.
// A shell task has the same notification shape. Only link a task to an
// Agent/Task call that this invocation actually observed.
export function claudeAgents(agents: NativeAgents) {
  const tasks = new Map<string, string>();
  const calls = new Map<string, string>();
  function link(task: unknown, call: unknown) {
    if (!nativeHandle(call) || !agents.get(call)) return;
    if (task == null) return call;
    if (
      !nativeHandle(task) ||
      (tasks.has(task) && tasks.get(task) !== call) ||
      (calls.has(call) && calls.get(call) !== task)
    )
      return;
    tasks.set(task, call);
    calls.set(call, task);
    return call;
  }
  return (event: any) => {
    if (event.type === "system") {
      if (
        ![
          "task_started",
          "task_progress",
          "task_updated",
          "task_notification",
        ].includes(event.subtype)
      )
        return;
      const id = link(
        event.task_id,
        event.tool_use_id ?? tasks.get(event.task_id),
      );
      if (!id) return;
      const info = event.subtype === "task_updated" ? event.patch : event;
      if (!info) return;
      const tool = step(info.last_tool_name);
      agents.update(id, {
        status: state(info.status),
        role: nativeRole(info.subagent_type),
        ...(tool && { step: tool }),
        tools: counter(info.usage?.tool_uses),
        tokens: counter(info.usage?.total_tokens),
      });
      return;
    }
    const parts = event.message?.content;
    if (!Array.isArray(parts)) return;
    if (event.parent_tool_use_id) {
      if (event.type !== "assistant" || !agents.get(event.parent_tool_use_id))
        return;
      for (const block of parts) {
        if (block?.type === "tool_use")
          agents.update(event.parent_tool_use_id, { step: step(block.name) });
      }
      return;
    }
    for (const part of parts) {
      if (
        event.type === "assistant" &&
        part?.type === "tool_use" &&
        (part.name === "Agent" || part.name === "Task")
      ) {
        agents.start(part.id, nativeRole(part.input?.subagent_type));
      } else if (event.type === "user" && part?.type === "tool_result") {
        // The envelope metadata describes just one result. Never distribute
        // it across a group of parallel tool calls.
        const result = parts.length === 1 ? event.tool_use_result : undefined;
        const id = link(result?.agentId, part.tool_use_id);
        if (!id) continue;
        agents.update(id, {
          status: part.is_error === true ? "failed" : state(result?.status),
          role: nativeRole(result?.agentType),
          tokens: counter(result?.totalTokens),
          tools: counter(result?.totalToolUseCount),
        });
      }
    }
  };
}
