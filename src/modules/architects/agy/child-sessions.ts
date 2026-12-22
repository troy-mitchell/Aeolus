import { commandSummary } from "../../../contracts/command-summary.ts";
import { publicLine } from "../../../contracts/progress.ts";
import { maxSubagents, type Subagent } from "../../../contracts/subagents.ts";
import { nativeHandle, type NativeAgents } from "../subagents.ts";

type Tool = { step: Subagent["step"]; action?: string };
type Child = {
  parent: string;
  title?: string;
  status?: Subagent["status"];
  waiting?: boolean;
  plan?: string;
  open: Map<string, Tool>;
};

function state(value: any): Subagent["status"] {
  if (value?.state === "running" || value?.state === "requires_action")
    return "running";
  if (value?.state === "idle") {
    switch (value.stopReason) {
      case "end_turn":
        return "completed";
      case "error":
        return "failed";
      case "cancelled":
        return "stopped";
    }
  }
  return "unknown";
}

export function plan(entries: unknown) {
  if (Array.isArray(entries))
    return entries.find((entry) => entry?.status === "in_progress")?.content;
}

function tool(event: any): Tool {
  switch (event.kind) {
    case "read":
      return { step: "read" };
    case "edit":
      return { step: "edit" };
    case "search":
      return { step: "search" };
    case "execute":
      return {
        step: "command",
        action: commandSummary(event.rawInput?.command),
      };
    default:
      return { step: "tool" };
  }
}

// ACP identifies children on their immediate parent's stream. A tool
// reference, a message sender and a session ID alone prove no ownership.
// Keep only the display projection. Never issue a child RPC or fold child
// text, context occupancy, prompts or session messages into the parent.
export function childSessions(agents: NativeAgents, keys: Map<string, string>) {
  const known = new Map<string, Child>();
  const retired = new Set<string>();
  function publish(id: string) {
    const key = keys.get(id),
      child = known.get(id);
    if (!child || !key) return;
    const previous = agents.get(key);
    if (!previous) return;
    const status = child.status ?? previous.status;
    const restart = status === "running" && previous.status !== "running";
    const active = [...child.open.values()].at(-1);
    agents.update(
      key,
      {
        status,
        step: child.waiting ? "wait" : active?.step,
        ...(restart && previous.status !== "unknown" && { resumed: true }),
      },
      status !== previous.status,
    );
    if (status !== "running") return;
    if (child.title !== undefined) agents.note(key, "title", child.title, true);
    if (child.plan !== undefined) agents.note(key, "progress", child.plan);
    if (!child.waiting && active?.step === "command")
      agents.note(key, "action", active.action);
  }
  function update(root: string, source: string, event: any, legacy: boolean) {
    if (!nativeHandle(source) || (source !== root && !known.has(source)))
      return;
    if (event?.sessionUpdate === "subagent_update") {
      const id = event.sessionId;
      if (!nativeHandle(id) || id === root || id === source || retired.has(id))
        return;
      let child = known.get(id);
      if (child && child.parent !== source) return;
      if (!child) {
        if (known.size >= maxSubagents) return;
        child = { parent: source, open: new Map() };
        known.set(id, child);
      }
      if (Object.hasOwn(event, "title"))
        child.title = publicLine(event.title, 80) ?? "";
      if (Object.hasOwn(event, "state")) {
        child.status = state(event.state);
        child.waiting = event.state?.state === "requires_action";
        if (child.status !== "running") {
          child.open.clear();
          delete child.plan;
        }
      }
      // If a batch was seen first, wait for its exact conversation ID.
      // Never match an unaddressed launch by array order or display name.
      if (!legacy && !keys.has(id)) {
        const key = crypto.randomUUID();
        if (agents.start(key, undefined, id, child.status ?? "unknown"))
          keys.set(id, key);
      }
      publish(id);
      return;
    }
    const child = known.get(source);
    if (
      !child ||
      (child.status ?? agents.get(keys.get(source))?.status) !== "running"
    )
      return;
    if (event?.sessionUpdate === "plan" && Array.isArray(event.entries)) {
      child.plan = publicLine(plan(event.entries)) ?? "";
    } else {
      const call = event?.toolCallId;
      if (
        !nativeHandle(call) ||
        !["tool_call", "tool_call_update"].includes(event.sessionUpdate)
      )
        return;
      if (["completed", "failed"].includes(event.status)) {
        if (!child.open.delete(call)) return;
      } else if (event.sessionUpdate === "tool_call") {
        if (child.open.has(call) || child.open.size >= 64) return;
        child.open.set(call, tool(event));
      } else if (child.open.has(call) && event.kind != null)
        child.open.set(call, tool(event));
      else return;
    }
    publish(source);
  }
  return {
    active: () => known.size > 0,
    hasState: (id: string) => known.get(id)?.status !== undefined,
    publish,
    update,
    reset() {
      for (const id of known.keys())
        if (retired.size < maxSubagents) retired.add(id);
      known.clear();
    },
  };
}
