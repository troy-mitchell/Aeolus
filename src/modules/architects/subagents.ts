import type { Update } from "../../contracts/architect.ts";
import {
  counter,
  maxSubagents,
  type Subagent,
  type SubagentUpdate,
} from "../../contracts/subagents.ts";

type Change = Partial<Omit<Subagent, "slot">>;

export function nativeHandle(id: unknown): id is string {
  return typeof id === "string" && /^[\w.:-]{1,160}$/.test(id);
}

// Adapters whitelist native roles, never custom agent names or task titles.
export function nativeRole(value: unknown): Subagent["role"] {
  switch (typeof value === "string" ? value.toLowerCase() : "") {
    case "explore":
    case "explorer":
      return "explore";
    case "plan":
    case "planner":
      return "plan";
    case "review":
    case "reviewer":
    case "code-reviewer":
      return "review";
    case "worker":
      return "worker";
    case "general-purpose":
    case "default":
      return "general";
  }
}

// One tracker per invocation, independent of the Aeolus delegation switch.
// Publish absolute samples, never deltas. A notification and a tool result
// can describe the same child, including when one of them omits usage.
export function nativeAgents(emit: (event: Update) => void) {
  const rows = new Map<string, Subagent>();
  let truncated = false;
  const publish = (subagent: SubagentUpdate) =>
    emit({ type: "activity", event: { kind: "subagent.update", subagent } });
  const get = (id: unknown) => (nativeHandle(id) ? rows.get(id) : undefined);

  function update(id: unknown, change: Change, restart = false) {
    const before = get(id);
    if (!before || !nativeHandle(id)) return;
    const status =
      before.status === "running" || restart
        ? (change.status ?? before.status)
        : before.status;
    const after: Subagent = {
      slot: before.slot,
      status,
      role: change.role ?? before.role,
      step:
        status === "running"
          ? "step" in change
            ? change.step
            : before.step
          : undefined,
    };
    for (const key of ["tokens", "tools"] as const) {
      const value = counter(change[key]);
      const old = before[key];
      if (value !== undefined || old !== undefined)
        after[key] = Math.max(value ?? 0, old ?? 0);
    }
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    rows.set(id, after);
    publish(after);
  }
  function start(id: unknown, role?: Subagent["role"]) {
    if (!nativeHandle(id)) return;
    if (rows.has(id)) {
      if (role) update(id, { role });
      return get(id);
    }
    if (rows.size >= maxSubagents) {
      if (!truncated) publish({ truncated: true });
      truncated = true;
      return;
    }
    const row: Subagent = { slot: rows.size + 1, status: "running", role };
    rows.set(id, row);
    publish(row);
    return row;
  }
  function abandon() {
    for (const [id, row] of rows)
      if (row.status === "running") update(id, { status: "unknown" });
  }
  return { get, start, update, abandon };
}

export type NativeAgents = ReturnType<typeof nativeAgents>;
