import {
  counter,
  maxSubagents,
  type Subagent,
} from "../../../contracts/subagents.ts";
import { nativeHandle, nativeRole, type NativeAgents } from "../subagents.ts";

function status(value: unknown): Subagent["status"] | undefined {
  switch (value) {
    case "completed":
    case "failed":
    case "stopped":
    case "running":
      return value;
    case "cancelled":
      return "stopped";
  }
}

// A single invoke_subagent call can launch several children. Its result
// acknowledges the launch, not the end of the children. ACP usage_update
// describes the entire context and cannot supply a per-child count.
export function agyAgents(agents: NativeAgents) {
  const calls = new Map<string, string[]>();
  const children = new Map<string, string>();
  const linked = new Set<string>();
  const queries = new Set<string>();
  let serial = 0;
  function read(event: any) {
    const call = event.toolCallId;
    if (!nativeHandle(call)) return;
    const initial = event.sessionUpdate === "tool_call";
    if (
      initial &&
      event.name === "manage_subagents" &&
      queries.size < maxSubagents
    )
      queries.add(call);
    let group = calls.get(call);
    if (!group && initial && event.name === "invoke_subagent") {
      const requests = (event.rawInput ?? event.args)?.Subagents;
      if (
        event.status === "failed" ||
        !Array.isArray(requests) ||
        requests.length === 0 ||
        serial >= maxSubagents + 1
      )
        return;
      const batch = requests.slice(0, maxSubagents + 1 - serial);
      if (!batch.every((r: any) => nativeHandle(r?.TypeName))) return;
      group = [];
      for (const request of batch) {
        const key = "acp." + ++serial;
        if (!agents.start(key, nativeRole(request.TypeName))) break;
        group.push(key);
      }
      calls.set(call, group);
    }
    if (!group && !queries.has(call)) return;
    if (event.status === "failed") {
      for (const key of group ?? []) agents.update(key, { status: "failed" });
      queries.delete(call);
      return;
    }
    if (event.status === "completed") queries.delete(call);
    const receipts = event.rawOutput?.subagents;
    // A text result may contain arbitrary model output. Only structured,
    // addressed results can advance a row. A management query may reorder
    // the children and must never create new ones.
    if (!Array.isArray(receipts) || receipts.length > maxSubagents) return;
    if (group && !linked.has(call) && receipts.length === group.length) {
      const ids = receipts.map((r) => r?.conversationId);
      if (!ids.every(nativeHandle) || new Set(ids).size !== ids.length) return;
      if (ids.some((id) => children.has(id))) return;
      for (const [i, id] of ids.entries()) children.set(id, group[i]);
      linked.add(call);
    }
    for (const receipt of receipts) {
      const key = children.get(receipt?.conversationId);
      if (!key || (group && !group.includes(key))) continue;
      agents.update(key, {
        status: status(receipt.status),
        tokens: counter(receipt.usage?.totalTokens),
        tools: counter(receipt.usage?.toolUses),
      });
    }
  }
  return {
    read,
    reset() {
      calls.clear();
      children.clear();
      linked.clear();
      queries.clear();
    },
  };
}
