import {
  counter,
  maxSubagents,
  type Subagent,
} from "../../../contracts/subagents.ts";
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

// A child keeps its task ID across SendMessage, but every restarted run
// has a new tool call and run ID. Never let an older run settle its successor.
type Child = { key: string; call?: string; run?: string; resumed?: boolean };
export function claudeAgents(agents: NativeAgents, resumedSession?: string) {
  const tasks = new Map<string, Child>();
  const calls = new Map<string, string>();
  const messages = new Set<string>();
  const seenMessages = new Set<string>();

  function link(task: unknown, call: unknown, run?: unknown) {
    if (task == null)
      return nativeHandle(call) &&
        agents.get(call) &&
        !agents.get(call)?.resumed &&
        !calls.has(call)
        ? call
        : undefined;
    if (!nativeHandle(task) || (run != null && !nativeHandle(run))) return;
    const child = tasks.get(task);
    if (child) {
      if (call != null && call !== child.call) return;
      if (child.run && run != null && child.run !== run) return;
      // A revival receipt can precede task_started. Until that call
      // binds the new run, an unaddressed run ID may be its predecessor.
      if (child.resumed && !call && (!run || !child.run)) return;
      if (!child.run && nativeHandle(run)) child.run = run;
      return child.key;
    }
    if (
      !nativeHandle(call) ||
      !agents.get(call) ||
      agents.get(call)?.resumed ||
      calls.has(call)
    )
      return;
    calls.set(call, task);
    tasks.set(task, {
      key: call,
      call,
      run: nativeHandle(run) ? run : undefined,
    });
    agents.link(call, task);
    return call;
  }

  function resume(task: unknown, call: unknown, run?: unknown, role?: unknown) {
    if (
      !nativeHandle(task) ||
      !nativeHandle(call) ||
      !messages.has(call) ||
      (run != null && !nativeHandle(run)) ||
      calls.has(call)
    )
      return;
    const prior = tasks.get(task);
    if (prior?.run && prior.run === run) return;
    const key = prior?.key ?? call;
    // SendMessage can also address an ordinary running recipient. Require
    // a native task start or successful revival before opening a row.
    if (!prior && !agents.start(key, nativeRole(role), task)) return;
    messages.delete(call);
    if (prior?.call) calls.delete(prior.call);
    calls.set(call, task);
    tasks.set(task, {
      key,
      call,
      run: nativeHandle(run) ? run : undefined,
      resumed: true,
    });
    agents.update(
      key,
      {
        status: "running",
        role: nativeRole(role),
        resumed: true,
        step: undefined,
      },
      "new-run",
    );
  }

  return (event: any) => {
    if (event.type === "system") {
      if (event.parent_tool_use_id) return;
      const { task_id: task, tool_use_id: call, run_id: run } = event;
      if (
        event.subtype === "task_notification" &&
        event.reason === "unfinished_at_resume"
      ) {
        if (
          !resumedSession ||
          event.session_id !== resumedSession ||
          event.task_type !== "local_agent" ||
          event.status !== "stopped" ||
          !nativeHandle(task) ||
          tasks.has(task)
        )
          return;
        const key = crypto.randomUUID();
        if (agents.start(key, nativeRole(event.subagent_type), task, "unknown"))
          tasks.set(task, { key });
        return;
      }
      if (
        ![
          "task_started",
          "task_progress",
          "task_updated",
          "task_notification",
        ].includes(event.subtype)
      )
        return;
      if (event.task_type != null && event.task_type !== "local_agent") return;
      if (
        event.subtype === "task_started" &&
        event.task_type === "local_agent" &&
        nativeHandle(run) &&
        messages.has(call)
      )
        resume(task, call, run, event.subagent_type);
      const id = link(task, call, run);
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
      // Only task_progress.summary is a live caption. The notification's
      // summary can contain the complete, private result of the child.
      if (event.subtype === "task_started" && event.task_type === "local_agent")
        agents.note(id, "title", event.description);
      if (event.subtype === "task_progress" && nativeHandle(task))
        agents.note(id, "summary", event.summary);
      return;
    }
    const parts = event.message?.content;
    if (!Array.isArray(parts)) return;
    if (event.parent_tool_use_id) {
      const call = event.parent_tool_use_id;
      const linked = tasks.get(calls.get(call) ?? "");
      const id = linked?.key ?? call;
      if (
        event.type !== "assistant" ||
        agents.get(id)?.status !== "running" ||
        (!linked && agents.get(id)?.resumed) ||
        (linked?.run && event.run_id && linked.run !== event.run_id)
      )
        return;
      for (const block of parts) {
        if (block?.type === "tool_use") {
          agents.update(id, { step: step(block.name) });
          if (block.name === "Bash")
            agents.note(id, "action", block.input?.command);
        }
      }
      return;
    }
    for (const part of parts) {
      if (event.type === "assistant" && part?.type === "tool_use") {
        if (part.name === "Agent" || part.name === "Task") {
          if (!agents.get(part.id)) {
            agents.start(part.id, nativeRole(part.input?.subagent_type));
            agents.note(part.id, "title", part.input?.description);
          }
        } else if (
          part.name === "SendMessage" &&
          nativeHandle(part.id) &&
          !seenMessages.has(part.id) &&
          messages.size < maxSubagents
        ) {
          if (seenMessages.size >= 512)
            seenMessages.delete(seenMessages.values().next().value!);
          seenMessages.add(part.id);
          messages.add(part.id);
        }
      } else if (event.type === "user" && part?.type === "tool_result") {
        // The envelope metadata describes just one result. Never distribute
        // it across a group of parallel tool calls.
        const result = parts.length === 1 ? event.tool_use_result : undefined;
        const call = part.tool_use_id;
        if (messages.has(call)) {
          if (
            !part.is_error &&
            result?.success === true &&
            nativeHandle(result.resumedAgentId) &&
            (!result.revivedAgentId ||
              result.revivedAgentId === result.resumedAgentId)
          )
            resume(result.resumedAgentId, call);
          messages.delete(call);
          continue;
        }
        // Delivery of a message only settles the parent's tool call.
        if (tasks.get(calls.get(call) ?? "")?.resumed) continue;
        const id = link(result?.agentId ?? calls.get(call), call);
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
