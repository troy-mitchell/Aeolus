import {
  counter,
  maxSubagents,
  type Subagent,
} from "../../../contracts/subagents.ts";
import { nativeHandle, nativeRole, type NativeAgents } from "../subagents.ts";
import { childSessions } from "./child-sessions.ts";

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

type Launch = {
  roles: Subagent["role"][];
  rows?: string[];
  settled?: true;
};

// A launch receipt names the children. It does not settle their work.
// Context occupancy cannot supply per-child token counts.
export function agyAgents(agents: NativeAgents) {
  const calls = new Map<string, Launch>();
  const children = new Map<string, string>();
  const sessions = childSessions(agents, children);
  const pending = new Set<string>();
  const retired = new Set<string>();
  const queries = new Set<string>();

  function resolve(call: string, launch: Launch) {
    launch.settled = true;
    pending.delete(call);
    if (!pending.size) sessions.release();
  }

  function begin(call: string, event: any) {
    const requests = (event.rawInput ?? event.args)?.Subagents;
    if (
      event.status === "failed" ||
      !Array.isArray(requests) ||
      !requests.length
    )
      return;
    if (calls.size >= maxSubagents) return agents.truncate();
    const batch = requests.slice(0, maxSubagents);
    if (!batch.every((r: any) => nativeHandle(r?.TypeName))) return;
    if (batch.length < requests.length) agents.truncate();
    const launch: Launch = {
      roles: batch.map((r: any) => nativeRole(r.TypeName)),
    };
    // A batch can be announced by ACP before we see the tool call. Wait
    // for exact IDs in this case to avoid inventing a second set of rows.
    if (!sessions.announced()) {
      launch.rows = [];
      for (const role of launch.roles) {
        const key = crypto.randomUUID();
        if (!agents.start(key, role)) break;
        launch.rows.push(key);
      }
      if (launch.rows.length) pending.add(call);
    }
    calls.set(call, launch);
  }

  function identify(call: string, launch: Launch, receipts: any[]) {
    const ids = receipts.map((r) => r?.conversationId);
    if (
      ids.length !== launch.roles.length ||
      !ids.every(nativeHandle) ||
      new Set(ids).size !== ids.length
    )
      return;
    const rows = launch.rows;
    if (
      rows &&
      (rows.length !== ids.length || ids.some((id) => children.has(id)))
    )
      return;
    const bound: string[] = [];
    for (const [i, id] of ids.entries()) {
      let key = rows?.[i] ?? children.get(id);
      if (!key) {
        // An earlier ACP announcement can also be unrelated to this call.
        key = crypto.randomUUID();
        if (!agents.start(key, launch.roles[i], id)) continue;
      }
      bound.push(key);
      children.set(id, key);
      agents.link(key, id);
      sessions.linked(id);
      sessions.publish(id);
    }
    launch.rows = bound;
    resolve(call, launch);
  }

  function read(event: any) {
    const call = event.toolCallId;
    if (!nativeHandle(call)) return;
    if (
      event.sessionUpdate === "tool_call" &&
      !calls.has(call) &&
      !queries.has(call)
    ) {
      if (event.name === "manage_subagents" && queries.size < maxSubagents)
        queries.add(call);
      else if (event.name === "invoke_subagent") begin(call, event);
    }
    const launch = calls.get(call);
    if (!launch && !queries.has(call)) return;
    if (event.status === "failed") {
      if (launch && !launch.settled) {
        for (const key of launch.rows ?? [])
          agents.update(key, { status: "failed" });
        launch.rows = [];
        resolve(call, launch);
      }
      queries.delete(call);
      return;
    }
    if (event.status === "completed") queries.delete(call);
    const receipts = event.rawOutput?.subagents;
    // Text results and management queries cannot introduce new identities.
    if (!Array.isArray(receipts) || receipts.length > maxSubagents) return;
    if (launch && !launch.settled) identify(call, launch, receipts);
    for (const receipt of receipts) {
      const id = receipt?.conversationId;
      if (!nativeHandle(id)) continue;
      if (
        !launch &&
        !children.has(id) &&
        event.status === "completed" &&
        agents.previousSlot(id) &&
        status(receipt.status)
      ) {
        const resumed = crypto.randomUUID();
        const row = agents.start(
          resumed,
          undefined,
          id,
          status(receipt.status),
        );
        if (!row) continue;
        children.set(id, resumed);
        if (receipt.status === "running")
          agents.update(resumed, { resumed: true });
      }
      const key = children.get(id);
      if (!key || (launch && !launch.rows?.includes(key))) continue;
      agents.update(key, {
        status: sessions.hasState(id) ? undefined : status(receipt.status),
        tokens: counter(receipt.usage?.totalTokens),
        tools: counter(receipt.usage?.toolUses),
      });
    }
  }
  return {
    read,
    stale: (call: unknown) => nativeHandle(call) && retired.has(call),
    session: (root: string, source: string, event: any) =>
      sessions.update(root, source, event, pending.size > 0),
    reset() {
      sessions.reset();
      for (const call of [...calls.keys(), ...queries.keys()]) {
        if (retired.size >= 2 * maxSubagents)
          retired.delete(retired.values().next().value!);
        retired.add(call);
      }
      calls.clear();
      children.clear();
      pending.clear();
      queries.clear();
    },
  };
}
