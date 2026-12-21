import {
  counter,
  maxSubagents,
  type Subagent,
} from "../../../contracts/subagents.ts";
import { nativeHandle, nativeRole, type NativeAgents } from "../subagents.ts";

function state(value: unknown): Subagent["status"] | undefined {
  switch (value) {
    case "completed":
      return "completed";
    case "errored":
    case "failed":
      return "failed";
    case "interrupted":
    case "shutdown":
      return "stopped";
    case "notFound":
      return "unknown";
    case "pendingInit":
    case "running":
      return "running";
  }
}

function step(type: unknown): Subagent["step"] {
  switch (type) {
    case "commandExecution":
      return "command";
    case "fileChange":
      return "edit";
    case "webSearch":
      return "search";
    case "agentMessage":
      return "reply";
    case "mcpToolCall":
    case "dynamicToolCall":
      return "tool";
  }
}

function total(usage: any) {
  const direct = counter(usage?.totalTokens);
  if (direct !== undefined) return direct;
  const input = counter(usage?.inputTokens);
  const output = counter(usage?.outputTokens);
  if (input !== undefined && output !== undefined)
    return counter(input + output);
}

// The collaboration tool can complete while its receivers are still
// working. Only a child status or matching child turn reports its result.
export function codexAgents(agents: NativeAgents) {
  const children = new Map<string, { turn?: string; item?: string }>();
  function attach(id: unknown, owner: string, role?: unknown) {
    if (
      !nativeHandle(id) ||
      id === owner ||
      !agents.start(id, nativeRole(role), id)
    )
      return;
    if (!children.has(id)) children.set(id, {});
  }
  function parentItem(item: any, owner: string, done: boolean) {
    if (item?.type === "subAgentActivity") {
      const id = item.agentThreadId;
      if (item.kind === "started") {
        // Use only a recognized role. A custom path may contain task text.
        const leaf =
          typeof item.agentPath === "string"
            ? item.agentPath.split("/").at(-1)
            : undefined;
        attach(id, owner, leaf);
      }
      if (children.has(id) && ["interrupted", "completed"].includes(item.kind))
        agents.update(id, { status: state(item.kind) });
      return;
    }
    if (
      item?.type !== "collabAgentToolCall" ||
      item.senderThreadId !== owner ||
      !Array.isArray(item.receiverThreadIds)
    )
      return;
    const receivers = item.receiverThreadIds.slice(0, maxSubagents + 1);
    if (
      item.tool === "spawnAgent" &&
      (item.status === "inProgress" || item.status === "completed")
    ) {
      for (const id of receivers) attach(id, owner);
    }
    if (!done || !item.agentsStates || typeof item.agentsStates !== "object")
      return;
    for (const id of receivers) {
      if (
        !nativeHandle(id) ||
        id === owner ||
        !Object.hasOwn(item.agentsStates, id)
      )
        continue;
      const status = state(item.agentsStates[id]?.status);
      if (!status) continue;
      const resume =
        status === "running" &&
        item.status === "completed" &&
        ["resumeAgent", "followupTask", "sendInput"].includes(item.tool);
      if (resume && !children.has(id) && agents.previousSlot(id))
        attach(id, owner);
      if (!children.has(id)) continue;
      if (resume) children.set(id, {});
      agents.update(id, { status, ...(resume && { resumed: true }) }, resume);
    }
  }
  return {
    reset: () => children.clear(),
    read(method: string, params: any, owner: string, turn: string) {
      if (method === "thread/started") {
        const thread = params?.thread;
        const source = thread?.source?.subAgent?.thread_spawn;
        if (
          source?.parent_thread_id === owner &&
          (thread.parentThreadId == null || thread.parentThreadId === owner)
        )
          attach(thread.id, owner, thread.agentRole ?? source.agent_role);
        return;
      }
      const id = params?.threadId;
      if (id === owner) {
        if (
          params.turnId === turn &&
          (method === "item/started" || method === "item/completed")
        )
          parentItem(params.item, owner, method === "item/completed");
        return;
      }
      const child = children.get(id);
      if (!child) return;
      if (method === "turn/started") {
        const next = params.turn?.id;
        if (nativeHandle(next) && child.turn !== next) {
          // A follow-up can reuse a finished thread. Its total is cumulative.
          if (child.turn)
            agents.update(id, { status: "running", step: undefined }, true);
          delete child.item;
          child.turn = next;
        }
        return;
      }
      const current =
        method === "turn/completed" ? params.turn?.id : params.turnId;
      if (!nativeHandle(current) || (child.turn && child.turn !== current))
        return;
      if (method === "thread/tokenUsage/updated") {
        agents.update(id, { tokens: total(params.tokenUsage?.total) });
      } else if (method === "turn/completed") {
        agents.update(id, { status: state(params.turn.status) });
      } else if (method === "item/started") {
        const action = step(params.item?.type);
        if (action && nativeHandle(params.item.id)) {
          child.item = params.item.id;
          agents.update(id, { step: action });
        }
      } else if (
        method === "item/completed" &&
        child.item &&
        params.item?.id === child.item
      ) {
        delete child.item;
        agents.update(id, { step: undefined });
      } else return;
      child.turn ??= current;
    },
  };
}
