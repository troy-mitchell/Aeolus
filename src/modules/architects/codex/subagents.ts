import {
  counter,
  maxSubagents,
  type Subagent,
} from "../../../contracts/subagents.ts";
import { nativeHandle, nativeRole, type NativeAgents } from "../subagents.ts";
import { publicLine } from "../../../contracts/progress.ts";
import { commandSummary } from "../../../contracts/command-summary.ts";
import { codexNote, planStep } from "./progress.ts";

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

function step(item: any): Subagent["step"] {
  switch (item?.type) {
    case "commandExecution": {
      const actions = item.commandActions;
      if (Array.isArray(actions) && actions.length && actions.length <= 64) {
        if (actions.every((a) => a?.type === "read")) return "read";
        if (actions.every((a) => ["search", "listFiles"].includes(a?.type)))
          return "search";
      }
      return "command";
    }
    case "fileChange":
      return Array.isArray(item.changes) &&
        item.changes.length &&
        item.changes.length <= 64 &&
        item.changes.every((c: any) => c?.kind?.type === "add")
        ? "write"
        : "edit";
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

type Activity = { type: string; step?: Subagent["step"]; command?: string };
type Child = {
  turn?: string;
  generation: number;
  plan?: boolean;
  closed: Set<string>;
  retired: Set<string>;
  open: Map<string, Activity>;
};

function retire(child: Child) {
  if (child.turn) {
    if (child.retired.size >= 64)
      child.retired.delete(child.retired.values().next().value!);
    child.retired.add(child.turn);
    delete child.turn;
  }
  child.open.clear();
  child.closed.clear();
  child.generation++;
  delete child.plan;
}

// The collaboration tool can complete while its receivers are still
// working. Only a child status or matching child turn reports its result.
export function codexAgents(agents: NativeAgents) {
  const children = new Map<string, Child>();
  const receipts = new Set<string>();
  // Each wait observes a generation per receiver. A single wait can
  // outlive the work it observed on just one of several children.
  const waits = new Map<string, Map<string, number>>();
  function show(id: string, child: Child) {
    const active = [...child.open.values()].findLast((v) => v.step);
    agents.update(id, { step: active?.step });
    if (active?.step === "command") agents.note(id, "action", active.command);
  }
  function attach(id: unknown, owner: string, role?: unknown) {
    if (
      !nativeHandle(id) ||
      id === owner ||
      !agents.start(id, nativeRole(role), id)
    )
      return;
    if (!children.has(id))
      children.set(id, {
        generation: 0,
        closed: new Set(),
        retired: new Set(),
        open: new Map(),
      });
  }
  function parentItem(item: any, owner: string, done: boolean) {
    // A late duplicate of a previous wait or resume must not affect a
    // follow-up. A subAgentActivity can appear in both item envelopes.
    function duplicate(event: string) {
      if (!nativeHandle(item?.id)) return false;
      const key = JSON.stringify([event, item.id]);
      if (receipts.has(key)) return true;
      if (receipts.size >= 512)
        receipts.delete(receipts.values().next().value!);
      receipts.add(key);
      return false;
    }
    if (item?.type === "subAgentActivity") {
      const id = item.agentThreadId;
      if (
        !nativeHandle(id) ||
        id === owner ||
        !["started", "interrupted", "completed"].includes(item.kind) ||
        duplicate(item.kind + ":" + id)
      )
        return;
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
    if (done && duplicate("call")) return;
    const receivers = item.receiverThreadIds.slice(0, maxSubagents + 1);
    if (
      item.tool === "spawnAgent" &&
      (item.status === "inProgress" || item.status === "completed")
    ) {
      for (const id of receivers) attach(id, owner);
    }
    const waiting =
      ["wait", "listAgents"].includes(item.tool) && nativeHandle(item.id);
    if (waiting && !done && !waits.has(item.id)) {
      if (waits.size >= maxSubagents) waits.delete(waits.keys().next().value!);
      const current = new Map<string, number>();
      for (const id of receivers) {
        const child = children.get(id);
        if (child) current.set(id, child.generation);
      }
      waits.set(item.id, current);
    }
    const observed = waiting && done ? waits.get(item.id) : undefined;
    if (observed) waits.delete(item.id);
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
      const restored = resume && !children.has(id) && !!agents.previousSlot(id);
      if (restored) attach(id, owner);
      const child = children.get(id);
      if (
        !child ||
        (observed?.has(id) && observed.get(id) !== child.generation)
      )
        continue;
      // sendInput can steer a child without opening a new turn.
      const reopen = resume && agents.get(id)?.status !== "running";
      if (reopen) retire(child);
      agents.update(
        id,
        {
          status,
          ...((reopen || restored) && { resumed: true }),
          ...(reopen && { step: undefined }),
        },
        reopen,
      );
    }
  }
  return {
    reset: () => {
      children.clear();
      receipts.clear();
      waits.clear();
    },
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
        if (
          nativeHandle(next) &&
          child.turn !== next &&
          !child.retired.has(next)
        ) {
          // A follow-up can reuse a finished thread. Its total is cumulative.
          if (child.turn) {
            retire(child);
            agents.update(
              id,
              { status: "running", step: undefined, resumed: true },
              true,
            );
          }
          child.turn = next;
        }
        return;
      }
      const current =
        method === "turn/completed" ? params.turn?.id : params.turnId;
      if (
        !nativeHandle(current) ||
        child.retired.has(current) ||
        (child.turn && child.turn !== current)
      )
        return;
      if (method === "thread/tokenUsage/updated") {
        agents.update(id, { tokens: total(params.tokenUsage?.total) });
      } else if (method === "turn/completed") {
        agents.update(id, { status: state(params.turn.status) });
        child.open.clear();
      } else if (agents.get(id)?.status !== "running") return;
      else if (method === "turn/plan/updated") {
        if (!Array.isArray(params.plan)) return;
        const text = publicLine(planStep(params.plan));
        if (text || child.plan) agents.note(id, "progress", text ?? "");
        child.plan = !!text;
      } else if (method === "item/started") {
        const item = params.item;
        const action = step(item);
        if (
          (!action && item?.type !== "reasoning") ||
          !nativeHandle(item.id) ||
          child.closed.has(item.id) ||
          child.open.has(item.id) ||
          child.open.size >= 64
        )
          return;
        child.open.set(item.id, {
          type: item.type,
          step: action,
          command:
            action === "command" ? commandSummary(item.command) : undefined,
        });
        if (action) show(id, child);
      } else if (method === "item/completed") {
        const item = params.item;
        const active = child.open.get(item?.id);
        if (!active || active.type !== item.type) return;
        child.open.delete(item.id);
        if (child.closed.size >= 256)
          child.closed.delete(child.closed.values().next().value!);
        child.closed.add(item.id);
        const note = codexNote(item);
        if (note) {
          if (note.kind === "progress" && publicLine(note.text))
            delete child.plan;
          agents.note(id, note.kind, note.text);
        }
        if (active.step) show(id, child);
      } else return;
      child.turn ??= current;
    },
  };
}
