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
  closed: Set<string>;
};

function closeTool(child: Child, id: string) {
  if (child.closed.size >= 256)
    child.closed.delete(child.closed.values().next().value!);
  child.closed.add(id);
  return child.open.delete(id);
}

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

function tool(event: any, previous?: Tool): Tool {
  // ACP patches may change kind and input independently. Omitted and
  // null input preserve the existing label. Keep only a safe projection.
  const action =
    event.rawInput == null
      ? previous?.action
      : commandSummary(event.rawInput.command);
  switch (event.kind) {
    case undefined:
    case null:
      return { step: previous?.step ?? "tool", action };
    case "read":
    case "edit":
    case "search":
      return { step: event.kind, action };
    case "execute":
      return { step: "command", action };
    default:
      return { step: "tool", action };
  }
}

// ACP identifies children on their immediate parent's stream. A tool
// reference, a message sender and a session ID alone prove no ownership.
// Keep only the display projection. Never issue a child RPC or fold child
// text, context occupancy, prompts or session messages into the parent.
export function childSessions(agents: NativeAgents, keys: Map<string, string>) {
  const known = new Map<string, Child>();
  const retired = new Set<string>();
  const announced = new Set<string>();
  function expose(id: string, child: Child) {
    const key = crypto.randomUUID();
    if (agents.start(key, undefined, id, child.status ?? "unknown")) {
      keys.set(id, key);
      // Nested announcements cannot be receivers of a root invocation.
      if (!known.has(child.parent)) announced.add(id);
    }
  }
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
        if (known.size >= maxSubagents) return agents.truncate();
        child = { parent: source, open: new Map(), closed: new Set() };
        known.set(id, child);
      }
      if (Object.hasOwn(event, "title"))
        child.title = publicLine(event.title, 80) ?? "";
      if (Object.hasOwn(event, "state")) {
        child.status = state(event.state);
        child.waiting = event.state?.state === "requires_action";
        if (child.status !== "running") {
          for (const call of child.open.keys()) closeTool(child, call);
          delete child.plan;
        }
      }
      // If a batch was seen first, wait for its exact conversation ID.
      // Never match an unaddressed launch by array order or display name.
      if ((!legacy || source !== root) && !keys.has(id)) expose(id, child);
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
        if (!closeTool(child, call)) return;
      } else if (event.sessionUpdate === "tool_call") {
        if (
          child.closed.has(call) ||
          child.open.has(call) ||
          child.open.size >= 64
        )
          return;
        child.open.set(call, tool(event));
      } else {
        const previous = child.open.get(call);
        if (!previous || (event.kind == null && event.rawInput == null)) return;
        child.open.set(call, tool(event, previous));
      }
    }
    publish(source);
  }
  return {
    announced: () => announced.size > 0,
    linked: (id: string) => announced.delete(id),
    release() {
      for (const [id, child] of known) {
        if (keys.has(id)) continue;
        expose(id, child);
        publish(id);
      }
    },
    hasState: (id: string) => known.get(id)?.status !== undefined,
    publish,
    update,
    reset() {
      for (const id of known.keys())
        if (retired.size < maxSubagents) retired.add(id);
      known.clear();
      announced.clear();
    },
  };
}
